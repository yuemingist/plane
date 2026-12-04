# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import json
import re
from contextlib import contextmanager

from django.core.cache import cache
from django.db.models import Q
from django.http import Http404
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.utils.crypto import salted_hmac
from django.utils.html import format_html
from rest_framework import serializers
from rest_framework.response import Response
from rest_framework.throttling import UserRateThrottle

from plane.app.permissions.base import has_project_roles
from plane.app.views.base import BaseAPIView
from plane.app.views.issue.base import create_app_issue
from plane.app.views.page.collaboration import SelectionInput, result, slice_cursor
from plane.app.views.page.protocol import no_store, project_access, uid
from plane.db.models import LinkCreationRequest, Project, WorkspaceMember
from plane.utils.page_access_fence import PageFenceError, page_write_guard, workspace_fence
from plane.utils.page_policy import accessible_pages, active_page_project_members
from plane.utils.page_references import (
    REF_TTL,
    active_refs,
    copy_scope_proven,
    explicit_links,
    issue_cards,
    read_ref_targets,
    readable_issues,
    refs_for_page,
    register_ref,
    relation_sources,
    visible_bridge,
    work_item,
)
from plane.utils.page_selection import resolve_page_selections
from plane.utils.project_issue_lock import shared_project_issue_scope


class ReferenceThrottle(UserRateThrottle):
    scope = "page_reference"
    rate = "120/min"
    cache = cache


class SelectionThrottle(ReferenceThrottle):
    scope = "page_selection_issue"
    rate = "20/min"


@contextmanager
def reference_scope(request, slug, page_id=None, *, edit=False, selection=False):
    fence = workspace_fence(slug)
    user = request.user
    if not fence or not fence.protocol_enabled or not user.is_active or user.is_bot:
        raise Http404
    member = WorkspaceMember.objects.filter(workspace_id=fence.workspace_id, member=user, is_active=True)
    if not member.exists():
        raise Http404
    with page_write_guard(fence.workspace_id):
        fence.refresh_from_db()
        if not fence.protocol_enabled or not member.exists():
            raise Http404
        if page_id is None:
            yield fence, None
        else:
            deferred = ["description_json", "description_html", "description_stripped"]
            if not selection:
                deferred.append("description_binary")
            pages = accessible_pages(user, workspace_id=fence.workspace_id).defer(*deferred)
            if edit:
                pages = pages.select_for_update(of=("self",))
            page = get_object_or_404(pages, pk=page_id)
            if edit:
                if project_access(request.user, page)[1] != "editor":
                    raise PageFenceError(403, "page_action_forbidden")
            yield fence, page


class PageWorkItemLinks(BaseAPIView):
    throttle_classes = [ReferenceThrottle]

    def get(self, request, slug, page_id):
        with reference_scope(request, slug, page_id) as (fence, page):
            links = explicit_links(fence.workspace_id).filter(page=page)
            embeds = active_refs(fence.workspace_id).filter(source_page=page)
            issues = readable_issues(request.user, fence.workspace_id).filter(
                Q(pk__in=links.values("issue_id")) | Q(pk__in=embeds.values("target_issue_id"))
            )
            rows, cursor = slice_cursor(request, fence, issue_cards(issues))
            ids = [row.pk for row in rows]
            sources = relation_sources(
                links.filter(issue_id__in=ids).values_list("issue_id", "source"),
                embeds.filter(target_issue_id__in=ids).values_list("target_issue_id", flat=True),
            )
            results = []
            for row in rows:
                entry = work_item(row)
                entry["issue_id"] = entry.pop("id")
                if kinds := sources.get(row.pk):
                    results.append({**entry, "sources": kinds})
            return result(results, cursor)

    def post(self, request, slug, page_id):
        with reference_scope(request, slug, page_id, edit=True) as (fence, page):
            issue = get_object_or_404(
                readable_issues(request.user, fence.workspace_id).only("id"), pk=uid(request.data.get("issue_id"))
            )
            row, _ = explicit_links(fence.workspace_id).get_or_create(
                page=page,
                issue=issue,
                source="manual",
                defaults={"workspace_id": fence.workspace_id, "created_by_id": request.user.pk},
            )
            return no_store(Response({"page_id": page.pk, "issue_id": row.issue_id}, status=201))

    def delete(self, request, slug, page_id, issue_id):
        with reference_scope(request, slug, page_id, edit=True) as (fence, page):
            if not readable_issues(request.user, fence.workspace_id).filter(pk=issue_id).exists():
                raise Http404
            explicit_links(fence.workspace_id).filter(page=page, issue_id=issue_id).delete()
            return no_store(Response(status=204))


class WorkItemPageLinks(BaseAPIView):
    throttle_classes = [ReferenceThrottle]

    def get(self, request, slug, project_id, issue_id):
        with reference_scope(request, slug) as (fence, _):
            if (
                not readable_issues(request.user, fence.workspace_id)
                .filter(pk=issue_id, project_id=project_id)
                .exists()
            ):
                raise Http404
            links = explicit_links(fence.workspace_id).filter(issue_id=issue_id)
            embeds = active_refs(fence.workspace_id).filter(target_issue_id=issue_id)
            pages = (
                accessible_pages(request.user, workspace_id=fence.workspace_id)
                .filter(Q(pk__in=links.values("page_id")) | Q(pk__in=embeds.values("source_page_id")))
                .annotate(project_id=visible_bridge(request.user, fence.workspace_id))
                .only("name")
            )
            rows, cursor = slice_cursor(request, fence, pages)
            ids = [row.pk for row in rows]
            sources = relation_sources(
                links.filter(page_id__in=ids).values_list("page_id", "source"),
                embeds.filter(source_page_id__in=ids).values_list("source_page_id", flat=True),
            )
            return result(
                [
                    {"id": row.pk, "name": row.name, "project_id": row.project_id, "sources": sources[row.pk]}
                    for row in rows
                    if row.pk in sources and row.project_id
                ],
                cursor,
            )


class PageEmbedRegistration(BaseAPIView):
    throttle_classes = [ReferenceThrottle]

    def post(self, request, slug, page_id):
        kind = serializers.ChoiceField(choices=("issue", "page")).run_validation(request.data.get("kind"))
        target = uid(request.data.get("target_id"))
        with reference_scope(request, slug, page_id, edit=True) as (fence, page):
            if not fence.schema_v2_write_enabled:
                raise PageFenceError(409, "page_schema_write_disabled")
            ref = register_ref(page, request.user, kind, target)
            return no_store(Response({"ref_id": ref.pk, "kind": ref.kind}, status=201))


class PageEmbedResolution(BaseAPIView):
    throttle_classes = [ReferenceThrottle]

    def post(self, request, slug, page_id):
        ids = serializers.ListField(child=serializers.UUIDField(), max_length=50).run_validation(
            request.data.get("ref_ids")
        )
        with reference_scope(request, slug, page_id) as (fence, page):
            refs = refs_for_page(page, request.user, ids)
            issues, pages = read_ref_targets(refs.values(), request.user, fence.workspace_id)
            items = []
            for ref_id in ids:
                ref = refs.get(ref_id)
                target = None
                if ref and ref.kind == "issue" and (issue := issues.get(ref.target_issue_id)):
                    target = {
                        **work_item(issue),
                        "kind": "issue",
                        "href": f"/{slug}/projects/{issue.project_id}/issues/{issue.pk}",
                    }
                elif (
                    ref
                    and ref.kind == "page"
                    and (target_page := pages.get(ref.target_page_id))
                    and target_page.project_id
                ):
                    target = {
                        "id": target_page.pk,
                        "kind": "page",
                        "title": target_page.name,
                        "project_id": target_page.project_id,
                        "href": f"/{slug}/wiki/{target_page.pk}",
                    }
                items.append(
                    {"ref_id": ref_id, "status": "ok", "target": target}
                    if target
                    else {"ref_id": ref_id, "status": "unavailable"}
                )
            return no_store(Response({"results": items}))


class WorkItemFromSelectionInput(serializers.Serializer):
    target_project_id = serializers.UUIDField()
    selection = SelectionInput()
    title = serializers.CharField(max_length=255, required=False)
    copy_selected_text = serializers.BooleanField(required=False)


def target_project(request, slug, workspace_id, project_id):
    project = get_object_or_404(
        Project.objects.select_related("workspace"),
        pk=project_id,
        workspace_id=workspace_id,
        archived_at__isnull=True,
    )
    if not active_page_project_members(request.user, project_id=project.pk).exists() or not has_project_roles(
        request.user, slug, project.pk, (15, 20)
    ):
        raise Http404
    return project


def selection_result(receipt, issue):
    data = {"work_item": work_item(issue), "link": {"page_id": receipt.page_id, "issue_id": issue.pk}}
    if receipt.ref_id:
        data["embed_ref_id"] = receipt.ref_id
    return no_store(Response(data, status=201))


class WorkItemFromSelection(BaseAPIView):
    throttle_classes = [SelectionThrottle]

    def post(self, request, slug, page_id):
        key = request.headers.get("Idempotency-Key", "")
        if not re.fullmatch(r"[!-~]{1,128}", key):
            raise PageFenceError(400, "selection_idempotency_required")
        serializer = WorkItemFromSelectionInput(data=request.data)
        serializer.is_valid(raise_exception=True)
        args = serializer.validated_data
        fingerprint = salted_hmac(
            "page-selection-create", json.dumps(args, sort_keys=True, default=str), algorithm="sha256"
        ).hexdigest()
        selection = args["selection"]
        receipts = LinkCreationRequest.objects.filter(page_id=page_id, actor=request.user, key=key)

        # Phase 1: preauthorize the snapshot before the potentially slow internal selection check.
        with reference_scope(request, slug, page_id, edit=True, selection=True) as (fence, page):
            project = target_project(request, slug, fence.workspace_id, args["target_project_id"])
            if prior := receipts.first():
                return self.replay(prior, fingerprint, request.user, page, project)
            if selection["revision"] != str(page.content_revision):
                raise PageFenceError(409, "anchor_stale")
        if not resolve_page_selections(page, [selection], strict=True)[0]:
            raise PageFenceError(409, "anchor_stale")

        # Phase 2: lock and recheck, following the regular issue write path's project-scope guard.
        with (
            shared_project_issue_scope(args["target_project_id"]),
            reference_scope(request, slug, page_id, edit=True) as (fence, page),
        ):
            project = target_project(request, slug, fence.workspace_id, args["target_project_id"])
            if prior := receipts.first():
                return self.replay(prior, fingerprint, request.user, page, project)
            if selection["revision"] != str(page.content_revision):
                raise PageFenceError(409, "anchor_stale")
            allowed = copy_scope_proven(page, project)
            copy = args.get("copy_selected_text", allowed)
            if copy and not allowed:
                raise PageFenceError(409, "selection_scope_mismatch")
            title = args.get("title") or (" ".join(selection["quote"].split())[:255] if copy else "")
            if not title:
                raise PageFenceError(400, "selection_title_required")
            payload = {"name": title}
            if copy:
                payload["description_html"] = str(format_html("<p>{}</p>", selection["quote"]))
            issue, _ = create_app_issue(request, project, payload, {})
            if not readable_issues(request.user, fence.workspace_id).filter(pk=issue.pk).exists():
                raise Http404
            explicit_links(fence.workspace_id).create(
                workspace_id=fence.workspace_id,
                page=page,
                issue=issue,
                source="selection",
                created_by_id=request.user.pk,
            )
            ref = register_ref(page, request.user, "issue", issue.pk) if fence.schema_v2_write_enabled else None
            receipt = LinkCreationRequest.objects.create(
                page=page, actor=request.user, key=key, issue=issue, ref=ref, fingerprint=fingerprint
            )
            return selection_result(receipt, issue)

    def replay(self, receipt, fingerprint, actor, page, project):
        if receipt.fingerprint != fingerprint:
            raise PageFenceError(409, "selection_idempotency_conflict")
        issue = get_object_or_404(
            issue_cards(readable_issues(actor, page.workspace_id)), pk=receipt.issue_id, project=project
        )
        if receipt.ref and receipt.ref.first_revision is None:
            # Renew the original pending registration only after both ends have been reauthorized.
            receipt.ref.expires_at = timezone.now() + REF_TTL
            receipt.ref.save(update_fields=["expires_at"], disable_auto_set_user=True)
        return selection_result(receipt, issue)
