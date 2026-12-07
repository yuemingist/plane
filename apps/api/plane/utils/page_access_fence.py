# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import json
import logging
from contextlib import contextmanager

from django.conf import settings
from django.db import connection, transaction
from django.utils import timezone
from redis import Redis
from rest_framework.exceptions import APIException
from rest_framework.response import Response

from plane.db.models import (
    LiveNodeRegistration,
    Page,
    PageAccessAck,
    PageAccessChange,
    PageAccessFence,
    PageCollectionMember,
    PageShareMember,
    Project,
    ProjectMember,
    Workspace,
    WorkspaceMember,
)

LOG = logging.getLogger(__name__)


class PageFenceError(APIException):
    def __init__(self, status, code, *, wait=None, **details):
        self.status_code = status
        self.wait = wait
        super().__init__({"code": code})
        self.detail.update(details)


def page_fence(workspace_id):
    return PageAccessFence.objects.using("default").filter(workspace_id=workspace_id).first()


def workspace_fence(slug):
    return (
        PageAccessFence.objects.using("default")
        .filter(workspace__slug=slug, workspace__deleted_at__isnull=True)
        .first()
    )


@contextmanager
def page_write_guard(workspace_id):
    """Take a shared workspace lock before any project/page locks; ACL transitions take it exclusively."""
    with transaction.atomic():
        with connection.cursor() as cursor:
            cursor.execute(
                f"SELECT pending_operation FROM {PageAccessFence._meta.db_table} WHERE workspace_id = %s FOR SHARE",
                [workspace_id],
            )
            row = cursor.fetchone()
        if row and row[0]:
            raise PageFenceError(503, "page_acl_pending")
        yield


def lock_transition(slug):
    """Serialize control-plane changes before their resource-specific authorization/row locks."""
    fence = workspace_fence(slug)
    if fence and fence.protocol_enabled:
        registry_lock()
        fence = PageAccessFence.objects.select_for_update().get(pk=fence.pk)
        if fence.pending_operation:
            raise PageFenceError(503, "page_acl_pending")
        return fence
    return None


def registry_lock(*, shared=False):
    lock = "pg_advisory_xact_lock_shared" if shared else "pg_advisory_xact_lock"
    with connection.cursor() as cursor:
        cursor.execute(f"SELECT {lock}(hashtextextended(%s, 0))", [f"page-live:{settings.PAGE_LIVE_DEPLOYMENT}"])


def live_publish(channel, payload):
    """Best effort wakeup only: both nodes and pending operations recover through the primary DB."""
    try:
        with Redis.from_url(settings.REDIS_URL, socket_connect_timeout=0.15, socket_timeout=0.15) as client:
            client.publish(
                f"plane:{settings.PAGE_LIVE_DEPLOYMENT}:{channel}", json.dumps(payload, separators=(",", ":"))
            )
    except Exception:
        LOG.warning("Page Live Redis notification was not delivered", exc_info=False)


def notify_change(operation, phase):
    live_publish(
        "page-acl:v1",
        {
            "v": 1,
            "type": f"page_acl.{phase}",
            "operation_id": str(operation.pk),
            "workspace_id": str(operation.workspace_id),
            "epoch": str(operation.epoch),
            "sent_at": timezone.now().isoformat(),
        },
    )


def begin_access_change(workspace_id, actor_id, kind, intent):
    """Persist the operation before notifying. Call only after validating the actor and intent."""
    with transaction.atomic():
        registry_lock()
        fence = PageAccessFence.objects.select_for_update().filter(workspace_id=workspace_id).first()
        if not fence or not fence.protocol_enabled:
            return None
        if fence.pending_operation:
            pending = PageAccessChange.objects.get(pk=fence.pending_operation)
            if (pending.kind, pending.intent, pending.initiated_by_id) == (kind, intent, actor_id):
                return pending
            raise PageFenceError(409, "page_acl_change_in_progress")
        nodes = list(
            LiveNodeRegistration.objects.filter(
                deployment=settings.PAGE_LIVE_DEPLOYMENT, retired_at__isnull=True
            ).values_list("boot_id", flat=True)
        )
        # Never interpret an unconfigured cluster as a certified zero-connection deployment.
        if not nodes or not settings.PAGE_LIVE_INTERNAL_SECRET:
            raise PageFenceError(503, "page_access_unavailable")
        operation = PageAccessChange.objects.create(
            workspace_id=workspace_id,
            initiated_by_id=actor_id,
            epoch=fence.epoch + 1,
            kind=kind,
            intent=intent,
            expected_boot_ids=sorted(map(str, nodes)),
        )
        fence.epoch = operation.epoch
        fence.pending_operation = operation.pk
        fence.save(update_fields=["epoch", "pending_operation"])
        transaction.on_commit(lambda: notify_change(operation, "prepare"), robust=True)
        return operation


def response_for_change(operation):
    response = Response({"operation_id": str(operation.pk), "status": "pending"}, status=202)
    response["Retry-After"] = "1"
    response["Cache-Control"] = "no-store"
    return response


def revoke_project_grants(members):
    PageCollectionMember.objects.filter(project_member_id__in=members).delete()
    PageShareMember.objects.filter(project_member_id__in=members).delete()


def apply_intent(operation):
    now = timezone.now()
    scope = {"workspace_id": operation.workspace_id}
    args = operation.intent
    actor_id = operation.initiated_by_id
    if operation.kind == "page_flags":
        if args.get("archive_legacy"):
            from plane.app.views.page.base import unarchive_archive_page_and_descendants

            page = Page.objects.filter(pk=args["page_id"], **scope).first()
            if page:
                unarchive_archive_page_and_descendants(page, args["project_id"], args["changes"]["archived_at"])
        else:
            Page.objects.filter(pk=args["page_id"], **scope).update(
                **args["changes"], updated_at=now, updated_by_id=actor_id
            )
    elif operation.kind == "page_delete":
        Page.objects.filter(
            parent_id=args["page_id"],
            collection_id__isnull=True,
            project_pages__project_id=args["project_id"],
            project_pages__deleted_at__isnull=True,
            **scope,
        ).update(parent=None)
        page = Page.objects.filter(pk=args["page_id"], **scope)
        page.update(deleted_at=now, updated_at=now, updated_by_id=actor_id)
    elif operation.kind == "project_member":
        member = ProjectMember.objects.filter(pk=args["member_id"], **scope)
        if args["changes"].get("is_active") is False:
            revoke_project_grants(member.values("pk"))
        member.update(**args["changes"], updated_at=now, updated_by_id=actor_id)
    elif operation.kind == "workspace_member":
        member = WorkspaceMember.objects.get(pk=args["member_id"], **scope)
        projects = ProjectMember.objects.filter(member_id=member.member_id, **scope)
        if args["changes"].get("is_active") is False:
            revoke_project_grants(projects.values("pk"))
            projects.update(is_active=False, updated_at=now)
        elif args["changes"].get("role") == 5:
            projects.update(role=5, updated_at=now)
        WorkspaceMember.objects.filter(pk=member.pk).update(**args["changes"], updated_at=now, updated_by_id=actor_id)
    elif operation.kind == "workspace_delete":
        from plane.db.models import Profile

        Profile.objects.filter(last_workspace_id=operation.workspace_id).update(last_workspace_id=None)
        Workspace.objects.filter(pk=operation.workspace_id).update(
            deleted_at=now, updated_by_id=actor_id, updated_at=now
        )
    elif operation.kind == "project_flags":
        from plane.db.models import DeployBoard, UserFavorite

        values = args["changes"].copy()
        if values.pop("remove", False):
            values["deleted_at"] = now
        Project.objects.filter(pk=args["project_id"], **scope).update(**values, updated_at=now, updated_by_id=actor_id)
        if "deleted_at" in values:
            DeployBoard.objects.filter(project_id=args["project_id"], **scope).delete()
        if "deleted_at" in values or "archived_at" in values:
            UserFavorite.objects.filter(project_id=args["project_id"], **scope).delete()
    elif operation.kind == "version_restore":
        from hashlib import sha256

        from plane.db.models import PageContentCommit, PageVersion
        from plane.utils.page_document_schema import inspect_body
        from plane.utils.page_references import project_refs
        from plane.utils.page_notifications import EDITED, page_event
        from plane.utils.page_versions import changed_block_ids, record_checkpoint
        from plane.utils.search_projection import is_page_v2_projection_safe, sync_search_projection

        page = Page.objects.select_for_update().get(pk=args["page_id"], **scope)
        version = PageVersion.objects.get(pk=args["version_id"], page=page)
        changed = changed_block_ids(page.description_json, version.description_json)
        next_title = version.title if version.title is not None else page.name
        title_changed = page.name != next_title
        edited = title_changed or page.description_html != version.description_html
        if changed is not None and title_changed:
            changed.append("@title")
        page.name = next_title
        page.description_binary = version.description_binary
        page.description_html = version.description_html
        page.description_json = version.description_json
        page.content_revision += 1
        page.content_schema_version = max(page.content_schema_version or 1, version.schema_version)
        page.updated_by_id = actor_id
        page.save(
            disable_auto_set_user=True,
            update_fields=[
                "name",
                "description_binary",
                "description_html",
                "description_json",
                "description_stripped",
                "content_revision",
                "content_schema_version",
                "updated_by",
                "updated_at",
            ],
        )
        trusted_restore = (
            version.schema_version == 2
            and is_page_v2_projection_safe(page.description_json, page.description_html)
        )
        sync_search_projection(page, trusted=trusted_restore)
        refs = inspect_body(version.description_json)[1] if version.schema_version == 2 else {}
        project_refs(page, refs)
        receipt = PageContentCommit.objects.create(
            page=page,
            actor_id=actor_id,
            epoch=operation.epoch,
            revision=page.content_revision,
            update_id=operation.pk,
            fingerprint=sha256(bytes(version.description_binary)).hexdigest(),
            changed_blocks=changed,
        )
        record_checkpoint(page, operation.initiated_by, receipt.committed_at, immediate=True)
        if edited:
            page_event(page, EDITED, actor_id, receipt.revision, now=receipt.committed_at)
    elif operation.kind == "wiki_move":
        from uuid import UUID

        from plane.db.models import PageCollection
        from plane.utils.wiki_tree import move_tree_subtree

        page = Page.objects.get(pk=args["page_id"], **scope)
        collection = PageCollection.objects.get(pk=args["target_id"], **scope)
        move_tree_subtree(
            page=page,
            target_collection=collection,
            target_parent_id=UUID(args["parent_id"]) if args["parent_id"] else None,
            before_id=UUID(args["before_id"]) if args["before_id"] else None,
            move_ids=[page.pk],
            actor=operation.initiated_by,
        )
    elif operation.kind in ("collection_grant", "page_grant"):
        field = "collection_id" if operation.kind == "collection_grant" else "page_id"
        model = PageCollectionMember if field == "collection_id" else PageShareMember
        grant = model.objects.filter(**{field: args["target_id"]}, project_member_id=args["member_id"])
        if args["role"] is None:
            grant.delete()
        else:
            grant.update(role=args["role"], updated_at=now, updated_by_id=actor_id)
    elif operation.kind == "page_share_enable":
        page = Page.objects.filter(pk=args["page_id"], **scope)
        page.update(sharing_mode="members", updated_at=now, updated_by_id=actor_id)
        PageShareMember.objects.bulk_create(
            [
                PageShareMember(
                    page_id=args["page_id"],
                    project_member_id=member["id"],
                    role=member["role"],
                    created_by_id=actor_id,
                    updated_by_id=actor_id,
                )
                for member in args["members"]
            ]
        )
    else:
        raise RuntimeError("Unknown Page ACL operation")


def finalize_change(operation_id):
    # Serialize on the workspace first, consistently with T1. Missing ACK never expires into success.
    operation = PageAccessChange.objects.filter(pk=operation_id, applied_at__isnull=True).first()
    if not operation:
        return
    with transaction.atomic():
        fence = PageAccessFence.objects.select_for_update().get(workspace_id=operation.workspace_id)
        if fence.pending_operation != operation.pk or fence.epoch != operation.epoch:
            return
        acked = set(map(str, PageAccessAck.objects.filter(operation=operation).values_list("node_id", flat=True)))
        retired = LiveNodeRegistration.objects.filter(
            boot_id__in=operation.expected_boot_ids, retired_at__isnull=False
        ).values_list("boot_id", flat=True)
        if set(operation.expected_boot_ids) - acked - set(map(str, retired)):
            return
        apply_intent(operation)
        operation.applied_at = timezone.now()
        operation.save(update_fields=["applied_at"])
        fence.pending_operation = None
        fence.save(update_fields=["pending_operation"])
        from plane.utils.page_notifications import acl_events

        acl_events(operation)
        transaction.on_commit(lambda: notify_change(operation, "applied"), robust=True)
