# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import base64
import hashlib
import hmac
import re
import secrets
import time
from contextlib import contextmanager
from datetime import timedelta
from uuid import uuid4

from bs4 import BeautifulSoup
from django.conf import settings
from django.contrib.auth import get_user
from django.core.cache import cache
from django.db import transaction
from django.http import Http404
from django.utils import timezone
from rest_framework import serializers
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from plane.app.serializers import PageBinaryUpdateSerializer
from plane.app.views.base import BaseAPIView
from plane.app.views.template.sanitization import sanitize_template_html
from plane.db.models import (
    FileAsset,
    LiveNodeRegistration,
    Page,
    PageAccessAck,
    PageAccessChange,
    PageAccessFence,
    PageContentCommit,
    PageLiveSession,
    PageLiveTicket,
    PageTemplateSeed,
    Session,
)
from plane.utils.content_validator import MAX_SIZE, validate_html_content
from plane.utils.page_access_fence import (
    PageFenceError,
    finalize_change,
    live_publish,
    page_fence,
    page_write_guard,
    registry_lock,
    workspace_fence,
)
from plane.utils.page_asset_access import ensure_rich_assets
from plane.utils.page_document_schema import (
    inspect_page_document,
    mask_legacy_references,
    require_client_schema,
    schema_version,
)
from plane.utils.page_policy import accessible_page_links
from plane.utils.page_references import project_refs, validate_ref_projection
from plane.utils.page_notifications import EDITED, page_event
from plane.utils.page_versions import changed_block_ids, record_checkpoint
from plane.utils.search_projection import (
    is_page_v2_projection_safe,
    is_persisted_html_projection_safe,
    sync_search_projection,
)

REVISION = re.compile(r"0|[1-9][0-9]{0,18}\Z")
SESSION_TTL = timedelta(minutes=2)


def uid(value):
    return serializers.UUIDField().run_validation(value)


def revision(value):
    if not isinstance(value, str) or not REVISION.fullmatch(value) or int(value) > 2**63 - 1:
        raise serializers.ValidationError({"code": "invalid_revision"})
    return int(value)


def no_store(response):
    response["Cache-Control"] = "private, no-store"
    return response


def room_for(workspace_id, page_id, epoch):
    return f"{workspace_id}:{page_id}:{epoch}"


def project_access(user, page, project_id=None):
    if not user.is_active or user.is_bot:
        raise Http404
    scope = {"workspace_id": page.workspace_id, "project_id": project_id}
    readable = accessible_page_links(user, **scope).filter(page_id=page.pk)
    if not page.is_locked and not page.archived_at:
        editor = accessible_page_links(user, intent="edit", **scope).filter(page_id=page.pk)
        if project := editor.order_by("project_id").values_list("project_id", flat=True).first():
            return project, "editor"
    if project := readable.order_by("project_id").values_list("project_id", flat=True).first():
        return project, "viewer"
    raise Http404


def ensure_page_images(page, html):
    sources = BeautifulSoup(html, "html.parser").find_all(["image-component", "img"])
    ids = set()
    for node in sources:
        source = node.get("src")
        if not source:
            continue
        # New protocol references must be asset IDs or existing authenticated asset routes.
        if not isinstance(source, str) or ("/" in source and not source.startswith("/api/assets/v2/workspaces/")):
            raise serializers.ValidationError({"code": "invalid_page_asset"})
        ids.add(uid(source.rstrip("/").rsplit("/", 1)[-1]))
    if ids and FileAsset.objects.filter(
        pk__in=ids,
        page_id=page.pk,
        workspace_id=page.workspace_id,
        entity_type=FileAsset.EntityTypeContext.PAGE_DESCRIPTION,
        is_uploaded=True,
        is_deleted=False,
    ).count() != len(ids):
        raise serializers.ValidationError({"code": "invalid_page_asset"})


def live_session(node, handle, page_id=None):
    qs = PageLiveSession.objects.select_related("page", "actor").filter(
        pk=handle,
        node=node,
        expires_at__gt=timezone.now(),
        session__expire_date__gt=timezone.now(),
        page__deleted_at__isnull=True,
        actor__is_active=True,
    )
    if page_id is not None:
        qs = qs.filter(page_id=page_id)
    session = qs.first()
    if not session:
        raise Http404
    return session


def legacy_seed_html(page):
    # Mask before nh3 removes unknown tags, which would otherwise preserve their legacy target text.
    html = mask_legacy_references(page.description_html or "", include_opaque=True)
    valid, _, cleaned = validate_html_content(html)
    if not valid:
        raise PageFenceError(409, "page_document_not_validated")
    return cleaned if cleaned is not None else html


def schema_v2_deployment_ready():
    nodes = LiveNodeRegistration.objects.filter(deployment=settings.PAGE_LIVE_DEPLOYMENT, retired_at__isnull=True)
    return nodes.filter(schema_version=2).exists() and not nodes.exclude(schema_version=2).exists()


@contextmanager
def commit_guard(workspace_id, version):
    with transaction.atomic():
        if version == 2:
            registry_lock(shared=True)
        with page_write_guard(workspace_id):
            yield


class PageLiveTokenEndpoint(BaseAPIView):
    def post(self, request, slug, page_id):
        fence = workspace_fence(slug)
        if not fence or not fence.protocol_enabled or not settings.PAGE_LIVE_INTERNAL_SECRET:
            raise Http404
        if fence.pending_operation:
            # Do not use the supplied page ID on this path.
            if not fence.workspace.workspace_member.filter(member=request.user, is_active=True).exists():
                raise Http404
            raise PageFenceError(503, "page_acl_pending")
        with page_write_guard(fence.workspace_id):
            fence.refresh_from_db()
            page = Page.objects.filter(pk=page_id, workspace_id=fence.workspace_id).first()
            if not page:
                raise Http404
            _, mode = project_access(request.user, page)
            capable = schema_version(request.data.get("schema_version", 1))
            require_client_schema(page.content_schema_version, capable)
            can_write_schema_v2 = (
                capable == 2 and mode == "editor" and fence.schema_v2_write_enabled and schema_v2_deployment_ready()
            )
            if page.content_schema_version == 2 and not can_write_schema_v2:
                mode = "viewer"
            key = request.session.session_key
            if (
                not key
                or not Session.objects.filter(
                    pk=key, user_id=str(request.user.pk), expire_date__gt=timezone.now()
                ).exists()
            ):
                raise Http404
            now = timezone.now()
            if PageLiveTicket.objects.filter(session_id=key, expires_at__gt=now).count() >= 24:
                raise PageFenceError(429, "page_rate_limited")
            PageLiveTicket.objects.filter(session_id=key, expires_at__lte=now).delete()
            token = secrets.token_urlsafe(32)
            expiry = now + timedelta(seconds=30)
            PageLiveTicket.objects.create(
                digest=hashlib.sha256(token.encode()).hexdigest(),
                page=page,
                session_id=key,
                actor=request.user,
                epoch=fence.epoch,
                schema_version=capable,
                expires_at=expiry,
            )
            return no_store(
                Response(
                    {
                        "token": token,
                        "expires_at": expiry,
                        "mode": mode,
                        "room": room_for(page.workspace_id, page.pk, fence.epoch),
                        "epoch": str(fence.epoch),
                        "content_revision": str(page.content_revision),
                        "protocol": 2,
                        "can_write_schema_v2": can_write_schema_v2,
                    },
                    status=201,
                )
            )


class PageAccessChangeEndpoint(BaseAPIView):
    def get(self, request, slug, operation_id):
        operation = PageAccessChange.objects.filter(
            pk=operation_id, workspace__slug=slug, initiated_by=request.user
        ).first()
        if not operation:
            raise Http404
        if not operation.applied_at:
            finalize_change(operation.pk)
            operation.refresh_from_db(fields=["applied_at"])
        return no_store(
            Response({"operation_id": str(operation.pk), "status": "applied" if operation.applied_at else "pending"})
        )


class InternalPageLiveEndpoint(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    # Mutually authenticated service pulses cannot share a browser/IP throttle bucket.
    throttle_classes = []

    def post(self, request, action, page_id=None, operation_id=None):
        # Cookie is signed on redemption, and only that action may use one. HMAC callers are never browser identities.
        secret = settings.PAGE_LIVE_INTERNAL_SECRET
        timestamp = request.headers.get("X-Live-Time", "")
        nonce = request.headers.get("X-Live-Nonce", "")
        signature = request.headers.get("X-Live-Signature", "")
        boot = request.headers.get("X-Live-Boot", "")
        if not secret or not timestamp.isdecimal() or len(timestamp) != 10 or abs(time.time() - int(timestamp)) > 15:
            raise Http404
        if not re.fullmatch(r"[a-f0-9]{32}", nonce) or not re.fullmatch(r"[a-f0-9]{64}", signature):
            raise Http404
        cookie = request.headers.get("Cookie", "")
        if cookie and action != "redeem":
            raise Http404
        signed = "\n".join(
            (
                "POST",
                request.path,
                timestamp,
                nonce,
                boot,
                hashlib.sha256(cookie.encode()).hexdigest(),
                hashlib.sha256(request.body).hexdigest(),
            )
        )
        if not hmac.compare_digest(signature, hmac.digest(secret.encode(), signed.encode(), "sha256").hex()):
            raise Http404
        if not cache.add(f"page-live-nonce:{settings.PAGE_LIVE_DEPLOYMENT}:{nonce}", True, 32):
            raise Http404
        boot_id = uid(boot)
        data = request.data
        if not isinstance(data, dict):
            raise serializers.ValidationError({"code": "invalid_request"})
        if action == "register":
            return self.register(boot_id, data)
        if action == "retire":
            return self.retire(boot_id)
        node = LiveNodeRegistration.objects.filter(
            pk=boot_id, deployment=settings.PAGE_LIVE_DEPLOYMENT, retired_at__isnull=True
        ).first()
        if not node:
            raise Http404
        if action == "check":
            return self.check(node, data)
        if action == "ack":
            return self.ack(node, operation_id, data)
        if action == "redeem":
            return self.redeem(request, node, data)
        if action == "snapshot":
            return self.snapshot(node, page_id, data)
        if action == "commit":
            return self.commit(node, page_id, data)
        raise Http404

    def register(self, boot_id, data):
        if data.get("protocol") != 2 or uid(data.get("boot_id")) != boot_id:
            raise serializers.ValidationError({"code": "invalid_registration"})
        capable = schema_version(data.get("schema_version", 1))
        with transaction.atomic():
            registry_lock()
            if capable == 1 and (
                PageAccessFence.objects.filter(schema_v2_write_enabled=True).exists()
                or Page.objects.filter(content_schema_version=2).exists()
            ):
                raise PageFenceError(409, "page_schema_live_upgrade_required")
            node, _ = LiveNodeRegistration.objects.get_or_create(
                boot_id=boot_id, defaults={"deployment": settings.PAGE_LIVE_DEPLOYMENT, "schema_version": capable}
            )
            if node.retired_at or node.deployment != settings.PAGE_LIVE_DEPLOYMENT or node.schema_version != capable:
                raise Http404
        return Response(status=204)

    def retire(self, boot_id):
        now = timezone.now()
        with transaction.atomic():
            registry_lock()
            node, _ = LiveNodeRegistration.objects.get_or_create(
                boot_id=boot_id,
                defaults={
                    "deployment": settings.PAGE_LIVE_DEPLOYMENT,
                    "schema_version": 1,
                    "retired_at": now,
                },
            )
            if node.deployment != settings.PAGE_LIVE_DEPLOYMENT:
                raise Http404
            if not node.retired_at:
                node.retired_at = now
                node.save(update_fields=["retired_at"])
        return Response(status=204)

    def check(self, node, data):
        workspaces = serializers.ListField(child=serializers.UUIDField(), max_length=100).run_validation(
            data.get("workspaces", [])
        )
        handles = serializers.ListField(child=serializers.UUIDField(), max_length=100).run_validation(
            data.get("session_handles", [])
        )
        barrier = {
            fence.workspace_id: fence
            for fence in PageAccessFence.objects.filter(
                workspace_id__in=workspaces, protocol_enabled=True, workspace__deleted_at__isnull=True
            )
        }
        allowed = {}
        schema_recheck = []
        session_qs = PageLiveSession.objects.select_related("page", "actor").filter(
            pk__in=handles,
            node=node,
            session__expire_date__gt=timezone.now(),
            expires_at__gt=timezone.now(),
            actor__is_active=True,
            page__deleted_at__isnull=True,
        )
        # Cache an identical actor/bridge/page decision across tabs in one pulse, never across pulses.
        decisions = {}
        for session in session_qs:
            fence = barrier.get(session.page.workspace_id)
            if not fence or fence.pending_operation or fence.epoch != session.epoch:
                continue
            key = (session.actor_id, session.page_id, session.project_id)
            if key not in decisions:
                try:
                    decisions[key] = project_access(session.actor, session.page, session.project_id)[1]
                except Http404:
                    decisions[key] = None
            mode = decisions[key]
            if mode and session.page.content_schema_version == 2:
                if min(session.schema_version, node.schema_version) < 2 or (
                    session.mode == "editor" and not fence.schema_v2_write_enabled
                ):
                    schema_recheck.append(str(session.pk))
                    continue
                if not fence.schema_v2_write_enabled:
                    mode = "viewer"
            if mode == session.mode:
                allowed[str(session.pk)] = str(session.page.content_revision)
        PageLiveSession.objects.filter(pk__in=allowed.keys()).update(expires_at=timezone.now() + SESSION_TTL)
        pending = PageAccessChange.objects.filter(applied_at__isnull=True, expected_boot_ids__contains=[str(node.pk)])
        return no_store(
            Response(
                {
                    "pending": [
                        {
                            "workspace_id": str(op.workspace_id),
                            "epoch": str(op.epoch),
                            "state": "pending",
                            "operation_id": op.pk,
                        }
                        for op in pending
                    ],
                    "fences": [
                        {
                            "workspace_id": str(f.workspace_id),
                            "epoch": str(f.epoch),
                            "state": "pending" if f.pending_operation else "open",
                            "operation_id": f.pending_operation,
                        }
                        for f in barrier.values()
                    ],
                    "sessions": allowed,
                    "schema_recheck": schema_recheck,
                }
            )
        )

    def ack(self, node, operation_id, data):
        if uid(data.get("boot_id")) != node.pk or data.get("status") != "fenced":
            raise serializers.ValidationError({"code": "invalid_ack"})
        count = serializers.IntegerField(min_value=0, max_value=1_000_000).run_validation(data.get("closed_count"))
        operation = PageAccessChange.objects.filter(pk=operation_id, epoch=revision(data.get("epoch"))).first()
        if not operation or str(node.pk) not in operation.expected_boot_ids:
            raise Http404
        PageAccessAck.objects.get_or_create(operation=operation, node=node, defaults={"closed_count": count})
        finalize_change(operation.pk)
        return Response(status=204)

    def redeem(self, request, node, data):
        token = data.get("token")
        if not isinstance(token, str) or not re.fullmatch(r"[A-Za-z0-9_-]{43}", token):
            raise Http404
        digest = hashlib.sha256(token.encode()).hexdigest()
        key = request.session.session_key
        if not key:
            raise Http404
        qs = PageLiveTicket.objects.select_related("page", "actor").filter(
            digest=digest,
            session_id=key,
            expires_at__gt=timezone.now(),
            session__expire_date__gt=timezone.now(),
            page__deleted_at__isnull=True,
        )
        ticket = qs.first()
        if not ticket or get_user(request._request).pk != ticket.actor_id:
            raise Http404
        with page_write_guard(ticket.page.workspace_id):
            fence = page_fence(ticket.page.workspace_id)
            if (
                not fence
                or not fence.protocol_enabled
                or fence.epoch != ticket.epoch
                or data.get("room") != room_for(ticket.page.workspace_id, ticket.page_id, ticket.epoch)
            ):
                raise Http404
            page = Page.objects.get(pk=ticket.page_id)
            project_id, mode = project_access(ticket.actor, page)
            capable = min(ticket.schema_version, node.schema_version)
            require_client_schema(page.content_schema_version, capable)
            if page.content_schema_version == 2 and not fence.schema_v2_write_enabled:
                mode = "viewer"
            if not qs.delete()[0]:
                raise Http404
            now = timezone.now()
            PageLiveSession.objects.filter(node=node, expires_at__lte=now).delete()
            session = PageLiveSession.objects.create(
                page=ticket.page,
                actor=ticket.actor,
                session_id=key,
                node=node,
                project_id=project_id,
                epoch=fence.epoch,
                mode=mode,
                schema_version=capable,
                expires_at=now + SESSION_TTL,
            )
        return no_store(
            Response(
                {
                    "workspace_id": str(ticket.page.workspace_id),
                    "page_id": str(ticket.page_id),
                    "project_id": str(project_id),
                    "user_id": str(ticket.actor_id),
                    "actor": {
                        "id": str(ticket.actor_id),
                        "name": (ticket.actor.display_name or "")[:128],
                        "avatar_url": (
                            f"/api/assets/v2/static/{ticket.actor.avatar_asset_id}/"
                            if ticket.actor.avatar_asset_id
                            else None
                        ),
                    },
                    "session_handle": str(session.pk),
                    "epoch": str(fence.epoch),
                    "mode": mode,
                    "schema_version": capable,
                }
            )
        )

    def snapshot(self, node, page_id, data):
        session = live_session(node, uid(data.get("session_handle")), page_id)
        with page_write_guard(session.page.workspace_id):
            fence = page_fence(session.page.workspace_id)
            if not fence or not fence.protocol_enabled or fence.epoch != session.epoch:
                raise Http404
            page = Page.objects.get(pk=page_id)
            _, mode = project_access(session.actor, page, session.project_id)
            require_client_schema(page.content_schema_version, min(session.schema_version, node.schema_version))
            binary = base64.b64encode(page.description_binary).decode() if page.description_binary else None
            if page.content_schema_version == 2 and not binary:
                raise PageFenceError(409, "page_document_not_validated")
            description_html = None
            seed_id = None
            if not binary:
                seed = None
                if (
                    session.mode == "editor"
                    and mode == "editor"
                    and page.content_schema_version is None
                    and page.description_html in ("", "<p></p>")
                    and not PageContentCommit.objects.filter(page=page).exists()
                ):
                    seed = PageTemplateSeed.objects.filter(
                        page=page,
                        workspace_id=page.workspace_id,
                        consumed_at__isnull=True,
                        expected_revision=page.content_revision,
                    ).first()
                if seed is not None:
                    description_html = sanitize_template_html(seed.description_html, allow_empty=True)
                    seed_id = str(seed.pk)
                else:
                    description_html = legacy_seed_html(page)
            return no_store(
                Response(
                    {
                        "description_binary": binary,
                        "description_html": description_html,
                        "seed_id": seed_id,
                        "title": page.name,
                        "content_revision": str(page.content_revision),
                        "schema_version": page.content_schema_version or 1,
                    }
                )
            )

    def commit(self, node, page_id, data):
        session = live_session(node, uid(data.get("session_handle")), page_id)
        update_id = uid(data.get("update_id"))
        epoch = revision(data.get("epoch"))
        base_revision = revision(data.get("base_revision"))
        if session.mode != "editor" or epoch != session.epoch:
            raise Http404
        raw_commit_kind = data.get("commit_kind")
        raw_seed_id = data.get("seed_id")
        if raw_commit_kind is not None and raw_commit_kind not in ("edit", "seed_init"):
            raise serializers.ValidationError({"code": "invalid_commit_kind"})
        parsed_seed_id = uid(raw_seed_id) if raw_seed_id is not None else None
        commit_kind = raw_commit_kind or "edit"
        if commit_kind == "seed_init" and parsed_seed_id is None:
            raise serializers.ValidationError({"code": "invalid_seed_commit"})
        if commit_kind != "seed_init" and parsed_seed_id is not None:
            raise serializers.ValidationError({"code": "invalid_seed_commit"})

        binary = data.get("description_binary")
        title = data.get("title")
        html = data.get("description_html")
        body = data.get("description_json")
        version = schema_version(data.get("schema_version"))
        if (
            not isinstance(binary, str)
            or not binary
            or not isinstance(title, str)
            or not isinstance(html, str)
            or not isinstance(body, dict)
            or len(title) > 1000
            or len(html.encode()) > MAX_SIZE
            or len(binary) > (MAX_SIZE * 4 // 3 + 4)
        ):
            raise serializers.ValidationError({"code": "invalid_document"})
        # Only use the legacy serializer's binary limit/decoder. The signed PM projections need the
        # version-specific HTML policy below, not the legacy serializer's HTML sanitizer.
        serializer = PageBinaryUpdateSerializer(data={"description_binary": binary})
        serializer.is_valid(raise_exception=True)
        projection, refs, assets = inspect_page_document(body, html, version)
        with commit_guard(session.page.workspace_id, version):
            fence = page_fence(session.page.workspace_id)
            if not fence or not fence.protocol_enabled or fence.epoch != epoch:
                raise Http404
            page = Page.objects.select_for_update().get(pk=page_id)
            if (
                not LiveNodeRegistration.objects.filter(pk=node.pk, retired_at__isnull=True).exists()
                or not live_session(node, session.pk, page_id)
                or project_access(session.actor, page, session.project_id)[1] != "editor"
            ):
                raise Http404
            capable = min(session.schema_version, node.schema_version)
            require_client_schema(max(version, page.content_schema_version or 1), capable)
            if version < (page.content_schema_version or 1):
                raise PageFenceError(409, "page_schema_downgrade")
            if version == 2:
                if not fence.schema_v2_write_enabled:
                    raise PageFenceError(409, "page_schema_write_disabled")
                if not schema_v2_deployment_ready():
                    raise PageFenceError(503, "page_schema_live_upgrade_required")
            commit = _commit_page_document(
                page=page,
                actor=session.actor,
                epoch=epoch,
                base_revision=base_revision,
                update_id=update_id,
                version=version,
                binary_bytes=serializer.validated_data["description_binary"],
                body=body,
                projection=projection,
                refs=refs,
                assets=assets,
                html=html,
                title=title,
                commit_kind=commit_kind,
                seed_id=parsed_seed_id,
            )
            return Response({"content_revision": str(commit.revision), "committed_at": commit.committed_at})


def _commit_page_document(
    *,
    page,
    actor,
    epoch,
    base_revision,
    update_id,
    version,
    binary_bytes,
    body,
    projection,
    refs,
    assets,
    html,
    title,
    commit_kind="edit",
    seed_id=None,
):
    if commit_kind not in ("edit", "seed_init"):
        raise serializers.ValidationError({"code": "invalid_commit_kind"})
    if commit_kind == "seed_init" and seed_id is None:
        raise serializers.ValidationError({"code": "invalid_seed_commit"})
    if commit_kind == "edit" and seed_id is not None:
        raise serializers.ValidationError({"code": "invalid_seed_commit"})

    fingerprint = hashlib.sha256(binary_bytes).hexdigest()
    prior = PageContentCommit.objects.filter(page=page, actor=actor, update_id=update_id).first()
    if prior:
        if prior.fingerprint != fingerprint:
            raise PageFenceError(409, "page_update_id_conflict")
        return prior
    if page.content_revision != base_revision:
        raise PageFenceError(409, "page_revision_conflict")

    seed = None
    if commit_kind == "seed_init":
        seed = PageTemplateSeed.objects.select_for_update().filter(
            pk=seed_id,
            page=page,
            workspace_id=page.workspace_id,
        ).first()
        if seed is None:
            raise PageFenceError(404, "page_template_seed_not_found")
        if (
            seed.consumed_at is not None
            or page.description_binary is not None
            or PageContentCommit.objects.filter(page=page).exists()
        ):
            raise PageFenceError(409, "page_template_seed_already_consumed")
        if seed.expected_revision != base_revision:
            raise PageFenceError(409, "page_revision_conflict")

    ensure_page_images(page, html)
    ensure_rich_assets(page, actor, assets)
    validate_ref_projection(page, actor, refs)
    changed = changed_block_ids(page.description_json, body)
    title_changed = page.name != title
    edited = title_changed or page.description_html != projection
    if changed is not None and title_changed:
        changed.append("@title")
    page.name = title
    page.description_binary = binary_bytes
    page.description_json = body
    page.description_html = projection
    page.content_revision += 1
    page.content_schema_version = version
    page.updated_by = actor
    page.save(
        disable_auto_set_user=True,
        update_fields=[
            "name",
            "description_binary",
            "description_json",
            "description_html",
            "description_stripped",
            "content_revision",
            "content_schema_version",
            "updated_by",
            "updated_at",
        ],
    )
    trusted_projection = is_persisted_html_projection_safe(html, page.description_html) and (
        version != 2 or is_page_v2_projection_safe(page.description_json, page.description_html)
    )
    sync_search_projection(
        page,
        trusted=trusted_projection,
    )
    project_refs(page, refs)
    commit = PageContentCommit.objects.create(
        page=page,
        actor=actor,
        epoch=epoch,
        revision=page.content_revision,
        update_id=update_id,
        fingerprint=fingerprint,
        changed_blocks=changed,
    )
    if commit_kind == "seed_init":
        updated = PageTemplateSeed.objects.filter(
            pk=seed.pk,
            page=page,
            workspace_id=page.workspace_id,
            consumed_at__isnull=True,
            expected_revision=base_revision,
        ).update(consumed_at=commit.committed_at, consumed_by=actor)
        if updated != 1:
            raise PageFenceError(409, "page_template_seed_already_consumed")
    record_checkpoint(page, actor, commit.committed_at)
    if edited:
        page_event(page, EDITED, actor.id, commit.revision, now=commit.committed_at)
    room = room_for(page.workspace_id, page.pk, epoch)
    event = {
        "v": 1,
        "epoch": str(epoch),
        "page_id": str(page.pk),
        "revision": str(commit.revision),
        "update_id": str(update_id),
    }
    transaction.on_commit(lambda: live_publish(f"page-content:v1:{room}", event), robust=True)
    return commit


def commit_page_template_seed(
    *,
    page,
    actor,
    node,
    seed_id,
    epoch,
    version,
    binary_b64,
    description_json,
    description_html,
    title,
):
    version = schema_version(version)
    if (
        not isinstance(binary_b64, str)
        or not binary_b64
        or not isinstance(title, str)
        or not isinstance(description_html, str)
        or not isinstance(description_json, dict)
        or len(title) > 1000
        or len(description_html.encode()) > MAX_SIZE
        or len(binary_b64) > (MAX_SIZE * 4 // 3 + 4)
    ):
        raise serializers.ValidationError({"code": "invalid_document"})
    serializer = PageBinaryUpdateSerializer(data={"description_binary": binary_b64})
    serializer.is_valid(raise_exception=True)
    projection, refs, assets = inspect_page_document(description_json, description_html, version)
    with commit_guard(page.workspace_id, version):
        fence = page_fence(page.workspace_id)
        if not fence or not fence.protocol_enabled or fence.epoch != epoch:
            raise PageFenceError(503, "page_access_unavailable")
        if not LiveNodeRegistration.objects.filter(
            pk=node.pk,
            deployment=settings.PAGE_LIVE_DEPLOYMENT,
            retired_at__isnull=True,
        ).exists():
            raise PageFenceError(503, "page_access_unavailable")
        if version == 2:
            if not fence.schema_v2_write_enabled:
                raise PageFenceError(409, "page_schema_write_disabled")
            if not schema_v2_deployment_ready():
                raise PageFenceError(503, "page_schema_live_upgrade_required")
        locked_page = Page.objects.select_for_update().get(pk=page.pk)
        return _commit_page_document(
            page=locked_page,
            actor=actor,
            epoch=epoch,
            base_revision=0,
            update_id=uuid4(),
            version=version,
            binary_bytes=serializer.validated_data["description_binary"],
            body=description_json,
            projection=projection,
            refs=refs,
            assets=assets,
            html=description_html,
            title=title,
            commit_kind="seed_init",
            seed_id=seed_id,
        )
