# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from collections import defaultdict
from datetime import timedelta

from django.db.models import Exists, F, OuterRef, Q
from django.http import Http404
from django.utils import timezone

from plane.db.models import DeployBoard, Issue, Page, PageCollection, PageEmbedRef, PageWorkItemLink
from plane.utils.page_access_fence import PageFenceError
from plane.utils.page_policy import accessible_page_links, accessible_pages, active_page_project_members, page_links

REF_TTL = timedelta(minutes=5)
SOURCE_ORDER = ("manual", "selection", "embed")


def readable_issues(actor, workspace_id):
    # Match issue detail (rather than the list manager, which removes archived/draft/triage issues).
    members = active_page_project_members(actor).filter(project_id=OuterRef("project_id"), workspace_id=workspace_id)
    return (
        Issue.objects.using("default")
        .filter(workspace_id=workspace_id, project__workspace_id=workspace_id)
        .filter(Exists(members))
        .filter(~Exists(members.filter(role=5, project__guest_view_all_features=False)) | Q(created_by_id=actor.pk))
    )


def issue_cards(queryset):
    return queryset.select_related("project").only("name", "sequence_id", "project__identifier")


def work_item(issue):
    return {
        "id": issue.pk,
        "project_id": issue.project_id,
        "title": issue.name,
        "identifier": f"{issue.project.identifier}-{issue.sequence_id}",
    }


def copy_scope_proven(page, project):
    if (
        page.access != Page.PUBLIC_ACCESS
        or page.sharing_mode != "inherit"
        or page.is_global
        or (page.collection_id and page.collection.visibility != PageCollection.PROJECT)
        # Public deployments are another work item audience not represented by Page policy.
        or DeployBoard.objects.filter(workspace_id=page.workspace_id)
        .filter(Q(project_id=project.pk) | Q(entity_identifier=project.pk, entity_name="project"))
        .exists()
    ):
        return False
    bridges = page_links(workspace_id=page.workspace_id).filter(page_id=page.pk)
    return bridges.filter(project_id=project.pk).exists() and not bridges.exclude(project_id=project.pk).exists()


def register_ref(page, actor, kind, target_id):
    if kind == "issue":
        visible = readable_issues(actor, page.workspace_id).filter(pk=target_id)
    else:
        if page.pk == target_id:
            raise PageFenceError(400, "invalid_embed_target")
        visible = accessible_pages(actor, workspace_id=page.workspace_id).filter(pk=target_id)
    if not visible.exists():
        raise Http404
    return PageEmbedRef.objects.create(
        workspace_id=page.workspace_id,
        source_page=page,
        kind=kind,
        created_by_id=actor.pk,
        expires_at=timezone.now() + REF_TTL,
        **{f"target_{kind}_id": target_id},
    )


def active_refs(workspace_id):
    return PageEmbedRef.objects.filter(
        workspace_id=workspace_id, kind="issue", active_revision=F("source_page__content_revision")
    )


def refs_for_page(page, actor, ids):
    return (
        PageEmbedRef.objects.filter(source_page=page, workspace_id=page.workspace_id, pk__in=ids)
        .filter(Q(first_revision__isnull=False) | Q(created_by=actor, expires_at__gt=timezone.now()))
        .in_bulk()
    )


def read_ref_targets(refs, actor, workspace_id):
    issues = issue_cards(readable_issues(actor, workspace_id)).in_bulk(
        {ref.target_issue_id for ref in refs if ref.kind == "issue"}
    )
    pages = (
        accessible_pages(actor, workspace_id=workspace_id)
        .filter(pk__in={ref.target_page_id for ref in refs if ref.kind == "page"})
        .only("name")
        .annotate(project_id=visible_bridge(actor, workspace_id))
        .in_bulk()
    )
    return issues, pages


def visible_bridge(actor, workspace_id):
    from django.db.models import Subquery

    return Subquery(
        accessible_page_links(actor, workspace_id=workspace_id)
        .filter(page_id=OuterRef("pk"))
        .order_by("project_id")
        .values("project_id")[:1]
    )


def relation_sources(rows, embed_ids):
    sources = defaultdict(set)
    for pk, kind in rows:
        sources[pk].add(kind)
    for pk in embed_ids:
        sources[pk].add("embed")
    return {pk: [source for source in SOURCE_ORDER if source in kinds] for pk, kinds in sources.items()}


def explicit_links(workspace_id):
    return PageWorkItemLink.objects.filter(workspace_id=workspace_id)


def validate_ref_projection(page, actor, refs, *, historical=False):
    """Validate against the prior committed revision under the page write lock.

    Active nodes do not grant a new target and may survive an actor's target revocation.
    Unused registrations are short-lived, uploader-bound and reauthorized on first use.
    Historical restore may project an already committed ref without reading its target.
    """
    rows = refs_for_page(page, actor, refs)
    if set(rows) != set(refs) or any(rows[key].kind != kind for key, kind in refs.items()):
        raise PageFenceError(400, "invalid_page_embed_ref")
    additions = [
        row
        for row in rows.values()
        if row.active_revision != page.content_revision and not (historical and row.first_revision is not None)
    ]
    if not additions:
        return
    issue_targets, page_targets = read_ref_targets(additions, actor, page.workspace_id)
    if any(
        (row.kind == "page" and (row.target_page_id == page.pk or row.target_page_id not in page_targets))
        or (row.kind == "issue" and row.target_issue_id not in issue_targets)
        for row in additions
    ):
        raise PageFenceError(400, "invalid_page_embed_ref")


def project_refs(page, refs):
    """Project after updating page.content_revision, in the same transaction as its canonical state."""
    scope = PageEmbedRef.objects.filter(source_page=page, workspace_id=page.workspace_id)
    scope.filter(active_revision__isnull=False).exclude(pk__in=refs).update(active_revision=None)
    if refs:
        scope = scope.filter(pk__in=refs)
        scope.filter(first_revision__isnull=True).update(first_revision=page.content_revision)
        scope.update(active_revision=page.content_revision)
