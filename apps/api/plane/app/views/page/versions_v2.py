# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from time import monotonic

from bs4 import BeautifulSoup

from django.db import transaction
from django.http import Http404
from django.shortcuts import get_object_or_404
from rest_framework.response import Response

from plane.app.views.base import BaseAPIView
from plane.app.views.page.collaboration import capabilities, page_actor, page_context, project_for, result, slice_cursor
from plane.app.views.page.protocol import ensure_page_images, no_store, schema_v2_deployment_ready, uid
from plane.db.models import PageContentCommit, PageVersion, User
from plane.utils.content_validator import validate_html_content
from plane.utils.page_asset_access import ensure_rich_assets
from plane.utils.page_document_schema import inspect_page_document, mask_legacy_references, mask_reference_json
from plane.utils.page_references import validate_ref_projection
from plane.utils.page_access_fence import PageFenceError, begin_access_change, response_for_change
from plane.utils.page_versions import MAX_BYTES, diff_changes, interval_contributors


def legacy_view(html):
    valid, _, cleaned = validate_html_content(mask_legacy_references(html))
    html = (cleaned if cleaned is not None else html) if valid else "<p></p>"
    soup = BeautifulSoup(html, "html.parser")
    items = soup.find_all(["p", "h1", "h2", "h3", "h4", "h5", "h6", "pre", "li"], limit=2001)
    return {
        "type": "doc",
        "content": [
            {"type": "paragraph", "content": [{"type": "text", "text": node.get_text()}]}
            for node in (items or [soup])
            if node.get_text()
        ],
    }, html


def safely_read(version):
    if version.schema_version:
        return mask_reference_json(version.description_json), mask_legacy_references(version.description_html)
    return legacy_view(version.description_html)


def actor_list(ids, users):
    return [page_actor(users[actor]) for actor in sorted(set(ids)) if actor in users]


def snapshot_for(page, version=None):
    if version is None:
        commit = (
            PageContentCommit.objects.filter(page=page, revision=page.content_revision).select_related("actor").first()
        )
        author = page_actor(commit.actor) if commit and commit.actor else None
        tracked = bool(commit and page.content_schema_version)
        if tracked:
            body, html = mask_reference_json(page.description_json), mask_legacy_references(page.description_html)
        else:
            body, html = legacy_view(page.description_html)
        return {
            "id": None,
            "revision": str(page.content_revision) if tracked else None,
            "title": page.name,
            "description_json": body,
            "description_html": html,
            "saved_at": commit.committed_at if commit else page.updated_at,
            "saved_by": author,
            "updated_by": author,
            "contributors": [author] if author else [],
            "attribution_state": "recorded" if tracked else "legacy_unknown",
        }
    author = version_recorder(version)
    body, html = safely_read(version)
    return {
        "id": version.pk,
        "revision": str(version.source_revision) if version.source_revision is not None else None,
        "title": version.title,
        "description_json": body,
        "description_html": html,
        "saved_at": version.last_saved_at,
        "saved_by": author,
        "updated_by": author if version.attribution_state == "recorded" else None,
        "contributors": [],
        "attribution_state": version.attribution_state,
    }


def version_recorder(version):
    return (
        None
        if version.source_revision is not None and version.attribution_state == "legacy_unknown"
        else page_actor(version.owned_by)
    )


def version_summary(page, version):
    revision = version.source_revision
    prior = (
        PageVersion.objects.filter(page=page, source_revision__lt=revision)
        .order_by("-source_revision")
        .values_list("source_revision", flat=True)
        .first()
        if revision is not None
        else None
    )
    commits = interval_contributors(
        page.pk, prior if prior is not None else 0 if revision is not None else None, revision
    )
    ids = set().union(*commits.values()) if commits else set()
    return {
        "id": version.pk,
        "page": page.pk,
        "workspace": page.workspace_id,
        "owned_by": version.owned_by_id,
        "last_saved_at": version.last_saved_at,
        "saved_at": version.last_saved_at,
        "created_at": version.created_at,
        "updated_at": version.updated_at,
        "source_revision": str(revision) if revision is not None else None,
        "saved_by": version_recorder(version),
        "contributors": actor_list(ids, User.objects.in_bulk(ids)),
        "attribution_state": version.attribution_state,
        "title": version.title,
    }


class PageVersionsV2(BaseAPIView):
    def get(self, request, slug, page_id, version_id=None):
        fence, page = page_context(request, slug, page_id)
        versions = PageVersion.objects.filter(page=page).select_related("owned_by", "owned_by__avatar_asset")
        if version_id:
            version = get_object_or_404(versions, pk=version_id)
            summary = version_summary(page, version)
            return no_store(
                Response({**summary, **snapshot_for(page, version), "contributors": summary["contributors"]})
            )
        rows, after = slice_cursor(
            request,
            fence,
            versions.defer(
                "description_html", "description_binary", "description_json", "description_stripped", "sub_pages_data"
            ),
            field="last_saved_at",
            descending=True,
        )
        return result([version_summary(page, version) for version in rows], after)


class PageVersionDiffV2(BaseAPIView):
    def get(self, request, slug, page_id):
        deadline = monotonic() + 0.5
        _, page = page_context(request, slug, page_id)
        versions = PageVersion.objects.filter(page=page).select_related("owned_by", "owned_by__avatar_asset")
        before = get_object_or_404(versions, pk=uid(request.query_params.get("base")))
        target = request.query_params.get("head")
        after = None if target == "current" else get_object_or_404(versions, pk=uid(target))
        if len(before.description_html.encode()) + len((after or page).description_html.encode()) > MAX_BYTES:
            raise PageFenceError(413, "version_diff_too_large")
        base = snapshot_for(page, before)
        head = snapshot_for(page, after)
        changes, limited = diff_changes(base, head, deadline=deadline)
        revisions = [int(s["revision"]) if s["revision"] is not None else None for s in (base, head)]
        authors = interval_contributors(page.pk, *revisions)
        ids = set().union(*authors.values()) if authors else set()
        users = User.objects.select_related("avatar_asset").in_bulk(ids)
        for entry in changes:
            ids_for_block = authors.get(entry["block_id"], ()) if entry.pop("_stable") else ()
            entry["contributors"] = actor_list(ids_for_block, users)
            entry["attribution_state"] = "recorded" if entry["contributors"] else "legacy_unknown"
        for snapshot in (base, head):
            snapshot["description_json"] = mask_reference_json(snapshot["description_json"], include_opaque=True)
            snapshot["description_html"] = mask_legacy_references(snapshot["description_html"], include_opaque=True)
        if monotonic() >= deadline:
            raise PageFenceError(413, "version_diff_too_large")
        return no_store(
            Response(
                {
                    "base": base,
                    "head": head,
                    "changes": changes,
                    "truncated": limited,
                    "mode": "block_only" if limited else "structured",
                }
            )
        )


class PageVersionRestoreV2(BaseAPIView):
    @transaction.atomic
    def post(self, request, slug, page_id, version_id, project_id=None):
        fence, page = page_context(request, slug, page_id, write=True)
        authorized_project = project_for(request.user, page, project_id=project_id)
        if not authorized_project:
            raise Http404
        if not capabilities(request.user, page, authorized_project)["can_edit"]:
            raise PageFenceError(403, "page_action_forbidden")
        version = get_object_or_404(PageVersion.objects.filter(page=page), pk=version_id)
        if not version.description_binary or not version.schema_version or version.attribution_state != "recorded":
            raise PageFenceError(409, "page_version_restore_unavailable")
        if mask_legacy_references(version.description_html) != version.description_html:
            raise PageFenceError(409, "page_version_restore_unavailable")
        if 2 in (page.content_schema_version, version.schema_version):
            if not fence.schema_v2_write_enabled:
                raise PageFenceError(409, "page_schema_write_disabled")
            if not schema_v2_deployment_ready():
                raise PageFenceError(503, "page_schema_live_upgrade_required")
            _, refs, assets = inspect_page_document(
                version.description_json, version.description_html, version.schema_version
            )
            validate_ref_projection(page, request.user, refs, historical=True)
            ensure_rich_assets(page, request.user, assets)
        ensure_page_images(page, version.description_html)
        return response_for_change(
            begin_access_change(
                fence.workspace_id,
                request.user.pk,
                "version_restore",
                {
                    "page_id": str(page.pk),
                    "version_id": str(version.pk),
                },
            )
        )
