# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import re
import unicodedata
from collections import defaultdict
from uuid import uuid4

from django.core import signing
from django.db import IntegrityError, transaction
from django.db.models import Count, Exists, OuterRef, Q, Subquery
from django.http import Http404
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from rest_framework import serializers
from rest_framework.response import Response

from plane.app.views.base import BaseAPIView
from plane.app.views.page.protocol import no_store, uid
from plane.db.models import (
    Page,
    PageACLRole,
    PageCollection,
    PageCollectionMember,
    PageComment,
    PageCommentThread,
    PageShareMember,
    ProjectMember,
    WikiPageLabel,
    WikiPageLabelAssignment,
    WorkspaceMember,
)
from plane.utils.page_access_fence import (
    PageFenceError,
    begin_access_change,
    registry_lock,
    response_for_change,
    workspace_fence,
)
from plane.utils.page_policy import accessible_page_links, accessible_pages, active_page_project_members
from plane.utils.page_selection import resolve_page_selections
from plane.utils.page_notifications import COLLABORATORS, COMMENTED, page_event
from plane.utils.wiki_tree import legacy_wiki_roots


def page_actor(user):
    if user is None:
        return None
    return {"id": user.pk, "name": user.display_name, "avatar_url": user.avatar_url}


def get_fence(request, slug, *, write=False):
    fence = workspace_fence(slug)
    if not fence or not fence.restricted_enabled or request.user.is_bot or not request.user.is_active:
        raise Http404
    member = WorkspaceMember.objects.filter(
        workspace_id=fence.workspace_id, member=request.user, is_active=True
    ).first()
    if not member:
        raise Http404
    if write:
        registry_lock()
        fence = type(fence).objects.select_for_update().get(pk=fence.pk)
        member.refresh_from_db()
        if not member.is_active or member.deleted_at:
            raise Http404
    if fence.pending_operation:
        # Advise bounded backoff only for authenticated reads, not for a write or an applied ACL change.
        wait = 1 if not write and request.method in ("GET", "HEAD") else None
        raise PageFenceError(503, "page_acl_pending", wait=wait)
    return fence, member


def page_context(request, slug, page_id, *, write=False):
    fence, _ = get_fence(request, slug, write=write)
    return fence, get_object_or_404(
        accessible_pages(request.user, workspace_id=fence.workspace_id).select_related("owned_by"), pk=page_id
    )


def capabilities(user, page, project_id):
    role = active_page_project_members(user, project_id=project_id).values_list("role", flat=True).first()
    edit = (
        role in (15, 20)
        and accessible_page_links(user, project_id=project_id, intent="edit").filter(page_id=page.pk).exists()
    )
    can_enable = page.access == Page.PUBLIC_ACCESS and legacy_wiki_roots(Page.objects.filter(pk=page.pk)).exists()
    return cap_values(user, page, role, edit, can_enable)


def cap_values(user, page, role, edit, can_enable):
    share = (
        page.collection_id is None
        and role in (15, 20)
        and (role == 20 or page.owned_by_id == user.pk)
        and (page.sharing_mode == "members" or can_enable)
    )
    return {
        "can_read": True,
        "can_edit": edit and not page.is_locked and not page.archived_at,
        "can_comment": role in (15, 20) and not page.archived_at,
        "can_share": share,
        "can_subscribe": role in (15, 20) and not page.archived_at,
        "can_export": role in (15, 20),
    }


def project_for(user, page, *, project_id=None):
    read = accessible_page_links(user, workspace_id=page.workspace_id, project_id=project_id).filter(page_id=page.pk)
    edit = accessible_page_links(user, workspace_id=page.workspace_id, project_id=project_id, intent="edit").filter(
        page_id=page.pk
    )
    return (
        edit.order_by("project_id").values_list("project_id", flat=True).first()
        or read.order_by("project_id").values_list("project_id", flat=True).first()
    )


def page_item(user, page, project_id):
    if not project_id:
        raise Http404
    parent = (
        page.parent_id
        if page.parent_id and accessible_pages(user, project_id=project_id).filter(pk=page.parent_id).exists()
        else None
    )
    labels = WikiPageLabelAssignment.objects.filter(
        page=page, label__workspace_id=page.workspace_id, label__deleted_at__isnull=True
    ).order_by("label_id")
    return build_page_item(
        page, project_id, parent, list(labels.values_list("label_id", flat=True)), capabilities(user, page, project_id)
    )


def build_page_item(page, project_id, parent, labels, caps):
    return {
        "id": page.pk,
        "name": page.name,
        "project_id": project_id,
        "collection_id": page.collection_id,
        "parent_id": parent,
        "archived_at": page.archived_at,
        "updated_at": page.updated_at,
        "owner": page_actor(page.owned_by),
        "label_ids": labels,
        "capabilities": caps,
    }


def cursor_scope(request, fence):
    return [
        str(request.user.pk),
        str(fence.workspace_id),
        fence.epoch,
        request.path,
        [[k, v] for k, v in sorted(request.query_params.lists()) if k != "cursor"],
    ]


def slice_cursor(request, fence, qs, *, field="id", descending=False):
    scope = cursor_scope(request, fence)
    cursor = request.query_params.get("cursor")
    if cursor:
        try:
            data = signing.loads(cursor, salt="wiki-page-cursor", max_age=3600)
            if data["scope"] != scope:
                raise PageFenceError(409, "wiki_tree_changed")
            op = "lt" if descending else "gt"
            oid = uid(data["id"])
            if field == "id":
                qs = qs.filter(**{f"id__{op}": oid})
            else:
                value = parse_datetime(data["value"])
                if value is None:
                    raise ValueError
                qs = qs.filter(Q(**{f"{field}__{op}": value}) | Q(**{field: value, f"id__{op}": oid}))
        except (signing.BadSignature, KeyError, TypeError, ValueError) as exc:
            raise serializers.ValidationError({"code": "invalid_cursor"}) from exc
    sign = "-" if descending else ""
    order = [f"{sign}{field}"] if field == "id" else [f"{sign}{field}", f"{sign}id"]
    rows = list(qs.order_by(*order)[:51])
    next_cursor = None
    if len(rows) == 51:
        row = rows[49]
        next_cursor = signing.dumps(
            {"scope": scope, "id": str(row.pk), "value": getattr(row, field).isoformat() if field != "id" else None},
            salt="wiki-page-cursor",
        )
    return rows[:50], next_cursor


def result(rows, cursor):
    return no_store(Response({"results": rows, "next_cursor": cursor}))


class WorkspaceWikiPages(BaseAPIView):
    def get(self, request, slug):
        fence, _ = get_fence(request, slug)
        query = request.query_params
        view = query.get("view", "all")
        if view not in ("all", "shared", "private", "archived"):
            raise serializers.ValidationError({"code": "invalid_view"})
        pid = uid(query["project_id"]) if "project_id" in query else None
        # Keep the existing ACL predicate correlated to each candidate. Flattening EXISTS here can
        # enumerate all authorized bridges before PostgreSQL applies the ordered keyset limit.
        # A non-null scalar bridge is equivalent to EXISTS; it does not choose the response bridge.
        readable_bridge = (
            accessible_page_links(request.user, workspace_id=fence.workspace_id, project_id=pid)
            .filter(page_id=OuterRef("pk"))
            .order_by()
            .values("pk")[:1]
        )
        pages = (
            Page.objects.using("default")
            .filter(workspace_id=fence.workspace_id)
            .alias(wiki_readable_bridge=Subquery(readable_bridge))
            .filter(wiki_readable_bridge__isnull=False)
            .select_related("owned_by", "owned_by__avatar_asset")
            .defer("description_html", "description_json", "description_binary", "description_stripped")
        )
        pages = pages.filter(archived_at__isnull=view != "archived")
        if view == "private":
            pages = pages.filter(Q(access=Page.PRIVATE_ACCESS) | Q(sharing_mode="members"), owned_by=request.user)
        if view == "shared":
            grants = {
                "project_member__member": request.user,
                "project_member__is_active": True,
                "project_member__deleted_at__isnull": True,
            }
            pages = pages.filter(
                Exists(PageShareMember.objects.filter(page_id=OuterRef("pk"), **grants))
                | Exists(PageCollectionMember.objects.filter(collection_id=OuterRef("collection_id"), **grants))
            )
        if "collection_id" in query:
            pages = pages.filter(collection_id=uid(query["collection_id"]))
        q = serializers.CharField(max_length=100, allow_blank=True).run_validation(query.get("q", ""))
        if q:
            pages = pages.filter(name__icontains=q)
        ids = serializers.ListField(child=serializers.UUIDField(), max_length=20).run_validation(
            query.getlist("label_id")
        )
        if ids:
            pages = pages.filter(
                Exists(
                    WikiPageLabelAssignment.objects.filter(
                        page_id=OuterRef("pk"),
                        label_id__in=ids,
                        label__deleted_at__isnull=True,
                        label__workspace_id=fence.workspace_id,
                    )
                )
            )
        rows, after = slice_cursor(request, fence, pages, field="updated_at", descending=True)
        return result(self.project_items(request.user, fence, rows, pid), after)

    @staticmethod
    def project_items(user, fence, pages, project_filter):
        if not pages:
            return []
        ids = {page.pk for page in pages}
        parents = {page.parent_id for page in pages if page.parent_id}
        scope = {"workspace_id": fence.workspace_id, "project_id": project_filter}
        # Recheck view on the page and its parents, then project edit and role independently
        # on that same bridge. This keeps the original preference for a readable, editable bridge.
        edit_bridge = accessible_page_links(user, intent="edit", **scope).filter(pk=OuterRef("pk"))
        member_role = active_page_project_members(user, project_id=OuterRef("project_id")).order_by().values("role")[:1]
        readable = defaultdict(list)
        bridges = (
            accessible_page_links(user, **scope)
            .filter(page_id__in=ids | parents)
            .annotate(wiki_can_edit=Exists(edit_bridge), wiki_role=Subquery(member_role))
            .order_by("project_id")
            .values_list("page_id", "project_id", "wiki_can_edit", "wiki_role")
        )
        for page_id, project_id, can_edit, role in bridges:
            readable[page_id].append((project_id, can_edit, role))
        candidates = set(
            legacy_wiki_roots(Page.objects.filter(pk__in=ids, access=Page.PUBLIC_ACCESS)).values_list("id", flat=True)
        )
        labels = defaultdict(list)
        assignments = (
            WikiPageLabelAssignment.objects.filter(
                page_id__in=ids, label__workspace_id=fence.workspace_id, label__deleted_at__isnull=True
            )
            .order_by("label_id")
            .values_list("page_id", "label_id")
        )
        for page_id, label_id in assignments:
            labels[page_id].append(label_id)
        output = []
        for page in pages:
            choices = readable[page.pk]
            if not choices:
                continue
            project, can_edit, role = next((bridge for bridge in choices if bridge[1]), choices[0])
            parent = page.parent_id if any(bridge[0] == project for bridge in readable[page.parent_id]) else None
            caps = cap_values(user, page, role, role in (15, 20) and can_edit, page.pk in candidates)
            output.append(build_page_item(page, project, parent, labels[page.pk], caps))
        return output


class WorkspaceWikiCollections(BaseAPIView):
    def get(self, request, slug):
        fence, _ = get_fence(request, slug)
        members = active_page_project_members(request.user, slug=slug).filter(project_id=OuterRef("project_id"))
        grant = PageCollectionMember.objects.filter(
            collection_id=OuterRef("pk"),
            project_member__member=request.user,
            project_member__project_id=OuterRef("project_id"),
            project_member__deleted_at__isnull=True,
            project_member__is_active=True,
        )
        pages = accessible_pages(request.user, workspace_id=fence.workspace_id).filter(archived_at__isnull=True)
        qs = (
            PageCollection.objects.filter(
                workspace_id=fence.workspace_id,
                project__deleted_at__isnull=True,
                project__archived_at__isnull=True,
                project__workspace_id=fence.workspace_id,
            )
            .filter(Exists(members))
            .filter(Q(visibility="project") | Exists(members.filter(role=20)) | Exists(grant))
            .filter(
                Exists(members.exclude(role=5))
                | Q(project__guest_view_all_features=True)
                | Exists(pages.filter(collection_id=OuterRef("pk")))
            )
        )
        if request.query_params.get("project_id"):
            qs = qs.filter(project_id=uid(request.query_params["project_id"]))
        rows, after = slice_cursor(request, fence, qs)
        output = []
        ids = [item.pk for item in rows]
        roles = dict(
            active_page_project_members(request.user, slug=slug)
            .filter(project_id__in=[item.project_id for item in rows])
            .values_list("project_id", "role")
        )
        editors = set(
            PageCollectionMember.objects.filter(
                collection_id__in=ids,
                project_member__member=request.user,
                project_member__is_active=True,
                project_member__deleted_at__isnull=True,
                role="editor",
            ).values_list("collection_id", flat=True)
        )
        counts = dict(
            pages.filter(collection_id__in=ids)
            .values("collection_id")
            .annotate(total=Count("pk"))
            .values_list("collection_id", "total")
        )
        for item in rows:
            role = roles.get(item.project_id)
            if role is None:
                continue
            allowed = role == 20 or (role == 15 and (item.visibility == "project" or item.pk in editors))
            output.append(
                {
                    "id": item.pk,
                    "project_id": item.project_id,
                    "name": item.name,
                    "visibility": item.visibility,
                    "position": len(output),
                    "visible_page_count": counts.get(item.pk, 0),
                    "capabilities": {"can_edit": allowed, "can_manage": role == 20},
                }
            )
        return result(output, after)


class WorkspacePageDetail(BaseAPIView):
    def get(self, request, slug, page_id):
        _, page = page_context(request, slug, page_id)
        return no_store(
            Response(
                {
                    **page_item(request.user, page, project_for(request.user, page)),
                    "content_revision": str(page.content_revision),
                }
            )
        )


class LabelInput(serializers.Serializer):
    name = serializers.CharField(max_length=100)
    color = serializers.RegexField(r"\A#[\da-fA-F]{6}\Z")


def label_data(label):
    return {"id": label.pk, "name": label.name, "color": label.color}


class WikiPageLabels(BaseAPIView):
    def get(self, request, slug):
        fence, _ = get_fence(request, slug)
        rows, after = slice_cursor(request, fence, WikiPageLabel.objects.filter(workspace_id=fence.workspace_id))
        return result([label_data(row) for row in rows], after)

    @transaction.atomic
    def post(self, request, slug):
        return self.write_label(request, slug)

    @transaction.atomic
    def patch(self, request, slug, label_id):
        return self.write_label(request, slug, label_id)

    def write_label(self, request, slug, label_id=None):
        fence, member = get_fence(request, slug, write=True)
        qs = WikiPageLabel.objects.filter(workspace_id=fence.workspace_id)
        label = get_object_or_404(qs, pk=label_id) if label_id else WikiPageLabel(workspace_id=fence.workspace_id)
        if member.role != 20:
            raise PageFenceError(403, "page_action_forbidden")
        data = LabelInput(data=request.data, partial=bool(label_id))
        data.is_valid(raise_exception=True)
        if name := data.validated_data.get("name"):
            label.name = name
            label.normalized_name = unicodedata.normalize("NFKC", name).strip().casefold()
            if not 1 <= len(label.normalized_name) <= 300:
                raise serializers.ValidationError({"code": "invalid_label_name"})
        if color := data.validated_data.get("color"):
            label.color = color.upper()
        try:
            with transaction.atomic():
                label.save(created_by_id=request.user.pk if label_id is None else None)
        except IntegrityError as exc:
            raise PageFenceError(409, "page_label_name_exists") from exc
        return no_store(Response(label_data(label), status=200 if label_id else 201))

    @transaction.atomic
    def delete(self, request, slug, label_id):
        fence, member = get_fence(request, slug, write=True)
        label = get_object_or_404(WikiPageLabel.objects.filter(workspace_id=fence.workspace_id), pk=label_id)
        if member.role != 20:
            raise PageFenceError(403, "page_action_forbidden")
        WikiPageLabelAssignment.objects.filter(label=label).delete()
        WikiPageLabel.objects.filter(pk=label.pk).delete()
        return Response(status=204)


class WikiPageLabelAssignments(BaseAPIView):
    @transaction.atomic
    def put(self, request, slug, page_id):
        fence, page = page_context(request, slug, page_id, write=True)
        if not capabilities(request.user, page, project_for(request.user, page))["can_edit"]:
            raise PageFenceError(403, "page_action_forbidden")
        ids = serializers.ListField(child=serializers.UUIDField(), max_length=20).run_validation(
            request.data.get("label_ids")
        )
        if len(set(ids)) != len(ids) or WikiPageLabel.objects.filter(
            pk__in=ids, workspace_id=fence.workspace_id
        ).count() != len(ids):
            raise serializers.ValidationError({"code": "invalid_page_labels"})
        active = WikiPageLabelAssignment.objects.filter(page=page)
        active.exclude(label_id__in=ids).delete()
        existing = set(active.values_list("label_id", flat=True))
        WikiPageLabelAssignment.objects.bulk_create(
            [
                WikiPageLabelAssignment(
                    page=page, label_id=oid, created_by_id=request.user.pk, updated_by_id=request.user.pk
                )
                for oid in ids
                if oid not in existing
            ]
        )
        return no_store(Response({"label_ids": ids}))


def member_candidate(project_id, workspace_id, oid, role):
    member = get_object_or_404(
        ProjectMember.objects.filter(
            project_id=project_id,
            workspace_id=workspace_id,
            is_active=True,
            member__is_bot=False,
            member__is_active=True,
        ),
        pk=oid,
    )
    if not WorkspaceMember.objects.filter(
        workspace_id=workspace_id, member_id=member.member_id, is_active=True
    ).exists():
        raise Http404
    if role == "editor" and member.role not in (15, 20):
        raise PageFenceError(403, "page_action_forbidden")
    return member


def member_list(qs):
    return [
        {"project_member_id": item.project_member_id, "user": page_actor(item.project_member.member), "role": item.role}
        for item in qs.filter(
            project_member__is_active=True,
            project_member__deleted_at__isnull=True,
            project_member__member__is_active=True,
        )
        .select_related("project_member__member")
        .order_by("id")
    ]


class PageSharing(BaseAPIView):
    def scope(self, request, slug, page_id, *, write=False):
        fence, page = page_context(request, slug, page_id, write=write)
        project = project_for(request.user, page)
        if not capabilities(request.user, page, project)["can_share"]:
            raise PageFenceError(403, "page_action_forbidden")
        return fence, page, project

    def get(self, request, slug, page_id):
        _, page, _ = self.scope(request, slug, page_id)
        return no_store(
            Response(
                {"sharing_mode": page.sharing_mode, "members": member_list(PageShareMember.objects.filter(page=page))}
            )
        )

    @transaction.atomic
    def patch(self, request, slug, page_id):
        fence, page, project = self.scope(request, slug, page_id, write=True)
        if request.data.get("sharing_mode") != "members":
            raise serializers.ValidationError({"code": "invalid_sharing_mode"})
        if page.sharing_mode == "members":
            raise PageFenceError(409, "page_sharing_already_configured")

        class Grant(serializers.Serializer):
            project_member_id = serializers.UUIDField()
            role = serializers.ChoiceField(choices=PageACLRole.values)

        entries = serializers.ListField(child=Grant(), max_length=200).run_validation(request.data.get("members", []))
        seen = set()
        for entry in entries:
            oid = entry["project_member_id"]
            if oid in seen:
                raise serializers.ValidationError({"code": "duplicate_member"})
            seen.add(oid)
            member_candidate(project, fence.workspace_id, oid, entry["role"])
        operation = begin_access_change(
            fence.workspace_id,
            request.user.pk,
            "page_share_enable",
            {
                "page_id": str(page.pk),
                "members": [{"id": str(e["project_member_id"]), "role": e["role"]} for e in entries],
            },
        )
        return response_for_change(operation)


class CollectionMembers(BaseAPIView):
    def scope(self, request, slug, project_id, collection_id, *, write=False):
        fence, _ = get_fence(request, slug, write=write)
        actor = active_page_project_members(request.user, slug=slug, project_id=project_id).filter(role=20).first()
        if not actor:
            raise Http404
        collection = get_object_or_404(
            PageCollection.objects.filter(
                project_id=project_id, workspace_id=fence.workspace_id, visibility="restricted"
            ),
            pk=collection_id,
        )
        return fence, collection

    def get(self, request, slug, project_id, collection_id):
        _, col = self.scope(request, slug, project_id, collection_id)
        return no_store(Response({"members": member_list(PageCollectionMember.objects.filter(collection=col))}))


class GrantMember(BaseAPIView):
    @transaction.atomic
    def put(self, request, slug, project_member_id, **scope):
        role = serializers.ChoiceField(choices=PageACLRole.values).run_validation(request.data.get("role"))
        return self.change(request, slug, project_member_id, role, **scope)

    @transaction.atomic
    def delete(self, request, slug, project_member_id, **scope):
        return self.change(request, slug, project_member_id, None, **scope)

    def change(self, request, slug, project_member_id, role, *, page_id=None, project_id=None, collection_id=None):
        if page_id:
            fence, page, project_id = PageSharing().scope(request, slug, page_id, write=True)
            if page.sharing_mode != "members":
                raise PageFenceError(409, "page_sharing_not_configured")
            grants = PageShareMember.objects.filter(page=page)
            model, target, kind = PageShareMember, {"page": page}, "page_grant"
        else:
            fence, col = CollectionMembers().scope(request, slug, project_id, collection_id, write=True)
            grants = PageCollectionMember.objects.filter(collection=col)
            model, target, kind = PageCollectionMember, {"collection": col}, "collection_grant"
        existing = grants.filter(project_member_id=project_member_id).first()
        if role is not None:
            member_candidate(project_id, fence.workspace_id, project_member_id, role)
        if existing is None and role is None:
            return Response(status=204)
        if existing and (role is None or (existing.role == "editor" and role == "viewer")):
            return response_for_change(
                begin_access_change(
                    fence.workspace_id,
                    request.user.pk,
                    kind,
                    {
                        "target_id": str(page_id or collection_id),
                        "member_id": str(project_member_id),
                        "role": role,
                    },
                )
            )
        if existing is not None:
            if existing.role == role:
                return no_store(Response({"project_member_id": project_member_id, "role": role}))
            model.objects.filter(pk=existing.pk).update(role=role, updated_by=request.user, updated_at=timezone.now())
        else:
            if grants.count() >= 200:
                raise PageFenceError(409, "page_member_limit")
            model.objects.create(
                project_member_id=project_member_id, role=role, **target, created_by_id=request.user.pk
            )
        if page_id:
            page_event(target["page"], COLLABORATORS, request.user.pk, uuid4())
        else:
            from plane.db.models import PageSubscription

            scope = Page.objects.filter(collection=target["collection"]).filter(
                Exists(PageSubscription.objects.filter(page_id=OuterRef("pk")))
            )
            event_id = uuid4()
            for changed_page in scope.iterator(chunk_size=100):
                page_event(changed_page, COLLABORATORS, request.user.pk, event_id)
        return no_store(Response({"project_member_id": project_member_id, "role": role}))


class SelectionInput(serializers.Serializer):
    revision = serializers.RegexField(r"\A(?:0|[1-9][0-9]{0,18})\Z")
    block_id = serializers.CharField(max_length=200)
    quote = serializers.CharField(max_length=1000, trim_whitespace=False)
    prefix = serializers.CharField(max_length=64, required=False, allow_blank=True, trim_whitespace=False)
    suffix = serializers.CharField(max_length=64, required=False, allow_blank=True, trim_whitespace=False)

    def get_fields(self):
        return {
            **super().get_fields(),
            **{key: serializers.RegexField(re.compile(r"\A[A-Za-z0-9_-]{1,683}\Z")) for key in ("from", "to")},
        }


def comment_context(request, slug, page_id, *, write=False):
    fence, page = page_context(request, slug, page_id, write=write)
    project = project_for(request.user, page)
    caps = capabilities(request.user, page, project)
    if write and not caps["can_comment"]:
        raise PageFenceError(403, "page_action_forbidden")
    return fence, page, caps


def thread_data(thread, user, caps, anchor_state="orphaned"):
    anchor = {**thread.anchor, "anchor_id": thread.anchor_id, "state": anchor_state} if thread.anchor else None
    return {
        "id": thread.pk,
        "kind": thread.kind,
        "state": "resolved" if thread.resolved_at else "open",
        "state_revision": str(thread.state_revision),
        "anchor": anchor,
        "author": page_actor(thread.created_by),
        "created_at": thread.created_at,
        "resolved_at": thread.resolved_at,
        "resolved_by": page_actor(thread.resolved_by),
        "last_comment_at": thread.last_comment_at,
        "capabilities": {
            "can_reply": caps["can_comment"] and not thread.resolved_at,
            "can_resolve": caps["can_comment"] and (user.pk == thread.created_by_id or caps["can_edit"]),
            "can_delete": caps["can_comment"] and (user.pk == thread.created_by_id or caps["can_share"]),
        },
    }


def comment_data(comment, user, caps):
    owned = comment.created_by_id == user.pk
    active = comment.tombstoned_at is None
    return {
        "id": comment.pk,
        "thread_id": comment.thread_id,
        "author": page_actor(comment.created_by),
        "body": comment.body if active else None,
        "created_at": comment.created_at,
        "updated_at": comment.updated_at,
        "deleted": not active,
        "capabilities": {
            "can_edit": active and owned and caps["can_comment"],
            "can_delete": active and caps["can_comment"] and (owned or caps["can_share"]),
        },
    }


def comment_body(request):
    return serializers.CharField(max_length=8000).run_validation(request.data.get("body"))


class PageThreads(BaseAPIView):
    def get(self, request, slug, page_id):
        fence, page, caps = comment_context(request, slug, page_id)
        qs = PageCommentThread.objects.filter(page=page).select_related("created_by", "resolved_by")
        state = request.query_params.get("state", "all")
        if state in ("open", "resolved"):
            qs = qs.filter(resolved_at__isnull=state == "open")
        elif state != "all":
            raise serializers.ValidationError({"code": "invalid_thread_state"})
        rows, after = slice_cursor(request, fence, qs, field="last_comment_at", descending=True)
        anchors = [thread.anchor for thread in rows if thread.anchor]
        states = iter(resolve_page_selections(page, anchors) if anchors else [])
        return result(
            [
                thread_data(thread, request.user, caps, "attached" if thread.anchor and next(states) else "orphaned")
                for thread in rows
            ],
            after,
        )

    def post(self, request, slug, page_id):
        _, page, _ = comment_context(request, slug, page_id)
        kind = serializers.ChoiceField(choices=("page", "inline")).run_validation(request.data.get("kind"))
        body = comment_body(request)
        anchor = None
        observed_revision = page.content_revision
        if kind == "inline":
            data = SelectionInput(data=request.data.get("selection"))
            data.is_valid(raise_exception=True)
            anchor = dict(data.validated_data)
            if (
                anchor["revision"] != str(observed_revision)
                or not resolve_page_selections(page, [anchor], strict=True)[0]
            ):
                raise PageFenceError(409, "anchor_stale")
        elif "selection" in request.data:
            raise serializers.ValidationError({"code": "invalid_anchor"})
        with transaction.atomic():
            _, page, caps = comment_context(request, slug, page_id, write=True)
            if anchor and observed_revision != page.content_revision:
                raise PageFenceError(409, "anchor_stale")
            thread = PageCommentThread.objects.create(
                page=page,
                kind=kind,
                anchor=anchor,
                anchor_id=uuid4() if anchor else None,
                created_by_id=request.user.pk,
            )
            comment = PageComment.objects.create(thread=thread, body=body, created_by_id=request.user.pk)
            page_event(page, COMMENTED, request.user.pk, f"add:{comment.pk}")
            return no_store(
                Response(
                    {
                        **thread_data(thread, request.user, caps, "attached"),
                        "first_comment": comment_data(comment, request.user, caps),
                    },
                    status=201,
                )
            )

    @transaction.atomic
    def patch(self, request, slug, page_id, thread_id):
        _, page, caps = comment_context(request, slug, page_id, write=True)
        thread = get_object_or_404(PageCommentThread.objects.select_for_update(), pk=thread_id, page=page)
        if not thread_data(thread, request.user, caps)["capabilities"]["can_resolve"]:
            raise PageFenceError(403, "page_action_forbidden")
        if request.data.get("if_state_revision") != str(thread.state_revision):
            raise PageFenceError(409, "stale_revision")
        state = serializers.ChoiceField(choices=("open", "resolved")).run_validation(request.data.get("state"))
        if (state == "resolved") != bool(thread.resolved_at):
            thread.resolved_at = timezone.now() if state == "resolved" else None
            thread.resolved_by = request.user if state == "resolved" else None
            thread.state_revision += 1
            thread.save(update_fields=["resolved_at", "resolved_by", "state_revision", "updated_at"])
            page_event(page, COMMENTED, request.user.pk, f"state:{thread.pk}:{thread.state_revision}")
        state = "attached" if thread.anchor and thread.anchor["revision"] == str(page.content_revision) else "orphaned"
        return no_store(Response(thread_data(thread, request.user, caps, state)))

    @transaction.atomic
    def delete(self, request, slug, page_id, thread_id):
        _, page, caps = comment_context(request, slug, page_id, write=True)
        thread = get_object_or_404(PageCommentThread.objects.select_for_update(), pk=thread_id, page=page)
        if not thread_data(thread, request.user, caps)["capabilities"]["can_delete"]:
            raise PageFenceError(403, "page_action_forbidden")
        PageComment.objects.filter(thread=thread).update(body="", deleted_at=timezone.now())
        PageCommentThread.objects.filter(pk=thread.pk).update(anchor=None, deleted_at=timezone.now())
        page_event(page, COMMENTED, request.user.pk, f"thread-delete:{thread.pk}")
        return Response(status=204)


class PageComments(BaseAPIView):
    def get(self, request, slug, page_id, thread_id):
        fence, page, caps = comment_context(request, slug, page_id)
        thread = get_object_or_404(PageCommentThread.objects.filter(page=page), pk=thread_id)
        rows, after = slice_cursor(
            request, fence, PageComment.objects.filter(thread=thread).select_related("created_by"), field="created_at"
        )
        return result([comment_data(row, request.user, caps) for row in rows], after)

    @transaction.atomic
    def post(self, request, slug, page_id, thread_id):
        _, page, caps = comment_context(request, slug, page_id, write=True)
        thread = get_object_or_404(PageCommentThread.objects.select_for_update().filter(page=page), pk=thread_id)
        if thread.resolved_at:
            raise PageFenceError(409, "page_thread_resolved")
        comment = PageComment.objects.create(thread=thread, body=comment_body(request), created_by_id=request.user.pk)
        PageCommentThread.objects.filter(pk=thread.pk).update(last_comment_at=comment.created_at)
        page_event(page, COMMENTED, request.user.pk, f"add:{comment.pk}")
        return no_store(Response(comment_data(comment, request.user, caps), status=201))

    @transaction.atomic
    def patch(self, request, slug, page_id, thread_id, comment_id):
        _, page, caps = comment_context(request, slug, page_id, write=True)
        comment = self.get_comment(page, thread_id, comment_id)
        if not comment_data(comment, request.user, caps)["capabilities"]["can_edit"]:
            raise PageFenceError(403, "page_action_forbidden")
        updated = comment_body(request)
        if comment.body != updated:
            comment.body = updated
            comment.save(update_fields=["body", "updated_at"])
            page_event(page, COMMENTED, request.user.pk, uuid4())
        return no_store(Response(comment_data(comment, request.user, caps)))

    @transaction.atomic
    def delete(self, request, slug, page_id, thread_id, comment_id):
        _, page, caps = comment_context(request, slug, page_id, write=True)
        comment = self.get_comment(page, thread_id, comment_id)
        if comment.tombstoned_at:
            return Response(status=204)
        if not comment_data(comment, request.user, caps)["capabilities"]["can_delete"]:
            raise PageFenceError(403, "page_action_forbidden")
        PageComment.objects.filter(pk=comment.pk).update(
            tombstoned_at=timezone.now(), body="", updated_at=timezone.now()
        )
        page_event(page, COMMENTED, request.user.pk, f"delete:{comment.pk}")
        return Response(status=204)

    def get_comment(self, page, thread_id, comment_id):
        return get_object_or_404(
            PageComment.objects.select_for_update().filter(
                thread_id=thread_id, thread__page=page, thread__deleted_at__isnull=True
            ),
            pk=comment_id,
        )
