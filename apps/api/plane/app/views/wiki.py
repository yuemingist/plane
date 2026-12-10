# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.db import transaction
from django.db.models import Exists, OuterRef, Q
from django.shortcuts import get_object_or_404
from rest_framework import status
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response

from plane.app.permissions import ROLE
from plane.app.serializers.wiki import CollectionInput, CollectionOrderInput, PageMoveInput, TreeQuery, WikiPageInput
from plane.app.views.base import BaseAPIView
from plane.db.models import Page, PageAccessFence, PageCollection, PageCollectionMember, ProjectPage
from plane.utils.page_access_fence import (
    PageFenceError,
    begin_access_change,
    registry_lock,
    response_for_change,
    workspace_fence,
)
from plane.utils.page_policy import ROLE_EDITOR, accessible_pages, active_page_project_members
from plane.utils.search_projection import is_persisted_html_projection_safe, sync_search_projection
from plane.utils.wiki_tree import (
    MAX_TREE_NODES,
    WikiConflict,
    ancestor_ids,
    check_tree_depth,
    get_tree_rows,
    invalid_tree,
    legacy_wiki_roots,
    lock_wiki_project,
    move_tree_subtree,
    projected_tree_nodes,
    read_tree,
    sibling_ids,
    subtree_depths,
    tree_changed,
    write_sibling_order,
)


class WikiBase(BaseAPIView):
    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        self.load_member()

    def load_member(self):
        member = (
            active_page_project_members(self.request.user, slug=self.workspace_slug, project_id=self.project_id)
            .select_related("project")
            .first()
        )
        if member is None:
            raise PermissionDenied()
        self.member = member
        self.role = member.role
        self.project = member.project

    def check_writer(self, *, admin_only=False):
        if self.role not in ((ROLE.ADMIN.value,) if admin_only else ROLE_EDITOR):
            raise PermissionDenied()

    def start_structure_write(self, *, admin_only=False):
        self.check_writer(admin_only=admin_only)
        fence = workspace_fence(self.workspace_slug)
        if fence and fence.protocol_enabled:
            registry_lock()
            fence = type(fence).objects.select_for_update().get(pk=fence.pk)
            if fence.pending_operation:
                raise PageFenceError(503, "page_acl_pending")
        lock_wiki_project(self.workspace_slug, self.project_id)
        self.load_member()
        self.check_writer(admin_only=admin_only)

    def collections(self, *, only_visible=True):
        fence = PageAccessFence.objects.filter(workspace_id=self.project.workspace_id)
        collections = PageCollection.objects.filter(
            project=self.project, workspace_id=self.project.workspace_id
        ).filter(
            ~Exists(fence.filter(pending_operation__isnull=False)),
            Q(visibility=PageCollection.PROJECT) | Exists(fence.filter(restricted_enabled=True)),
        )
        if only_visible and self.role != ROLE.ADMIN.value:
            grants = PageCollectionMember.objects.filter(collection_id=OuterRef("pk"), project_member=self.member)
            collections = collections.filter(Q(visibility=PageCollection.PROJECT) | Exists(grants))
        if only_visible and self.role == ROLE.GUEST.value and not self.project.guest_view_all_features:
            owned = accessible_pages(self.request.user, project_id=self.project_id).filter(
                collection_id=OuterRef("pk"), owned_by=self.request.user, archived_at__isnull=True
            )
            collections = collections.filter(Exists(owned))
        return collections

    def collection(self, collection_id):
        return get_object_or_404(self.collections(), pk=collection_id)

    def collection_data(self, collection, *, position=None):
        return {
            "id": collection.pk,
            "name": collection.name,
            "position": collection.position if position is None else position,
            "visibility": collection.visibility,
            "capabilities": {
                "can_edit": self.can_edit_collection(collection),
                "can_manage": self.role == ROLE.ADMIN.value,
            },
        }

    def can_edit_collection(self, collection):
        return self.role == ROLE.ADMIN.value or (
            self.role == ROLE.MEMBER.value
            and (
                collection.visibility == PageCollection.PROJECT
                or PageCollectionMember.objects.filter(
                    collection=collection, project_member=self.member, role="editor"
                ).exists()
            )
        )

    def collection_list(self):
        return [self.collection_data(item, position=index) for index, item in enumerate(self.collections())]

    def visible_pages(self, *, intent="view"):
        return accessible_pages(
            self.request.user, slug=self.workspace_slug, project_id=self.project_id, intent=intent
        ).filter(archived_at__isnull=True)

    def readable_page(self, page_id):
        return get_object_or_404(
            self.visible_pages().defer(
                "description_html", "description_json", "description_stripped", "description_binary"
            ),
            pk=page_id,
        )

    def writable_page(self, page_id):
        page = self.readable_page(page_id)
        if page.is_locked or not self.visible_pages(intent="edit").filter(pk=page.pk).exists():
            raise PermissionDenied("This page cannot be edited.")
        return page

    def node_response(self, page_id, collection_id):
        # Use the same authorized tree projection for writes: raw sibling ranks can
        # reveal hidden private pages, even to an editor of the visible page.
        nodes = projected_tree_nodes(self.request.user, self.project_id, collection_id, self.role)
        return next(node for node in nodes if node["id"] == page_id)


class WikiCollectionList(WikiBase):
    def get(self, request, **kwargs):
        return Response(self.collection_list())

    @transaction.atomic
    def post(self, request, **kwargs):
        self.start_structure_write(admin_only=True)
        serializer = CollectionInput(data=request.data)
        serializer.is_valid(raise_exception=True)
        if serializer.validated_data["visibility"] == PageCollection.RESTRICTED:
            fence = workspace_fence(self.workspace_slug)
            if not fence or not fence.restricted_enabled:
                raise invalid_tree("wiki_visibility_unsupported", "Restricted collections are not available.")
        position = self.collections(only_visible=False).count()
        item = PageCollection(project=self.project, position=position, **serializer.validated_data)
        item.save(created_by_id=request.user.id)
        return Response(self.collection_data(item), status=status.HTTP_201_CREATED)


class WikiCollection(WikiBase):
    def get(self, request, collection_id, **kwargs):
        item = self.collection(collection_id)
        # As in list, do not expose gaps in a Guest's visible collection order.
        position = self.collections().filter(position__lt=item.position).count()
        return Response(self.collection_data(item, position=position))

    @transaction.atomic
    def patch(self, request, collection_id, **kwargs):
        self.start_structure_write(admin_only=True)
        item = self.collection(collection_id)
        serializer = CollectionInput(data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        if "visibility" in request.data:
            raise invalid_tree("wiki_visibility_immutable", "Collection visibility cannot be changed.")
        if "name" in serializer.validated_data:
            item.name = serializer.validated_data["name"]
            item.updated_by = request.user
            item.save(disable_auto_set_user=True, update_fields=["name", "updated_by", "updated_at"])
        return Response(self.collection_data(item))

    @transaction.atomic
    def delete(self, request, collection_id, **kwargs):
        self.start_structure_write(admin_only=True)
        item = self.collection(collection_id)
        if Page.objects.filter(collection_id=item.pk).exists():
            raise WikiConflict("collection_not_empty", "Only empty collections can be deleted.")
        self.collections(only_visible=False).filter(pk=item.pk).delete()
        items = list(self.collections(only_visible=False))
        for index, remaining in enumerate(items):
            remaining.position = index
        PageCollection.objects.bulk_update(items, ["position"])
        return Response(status=status.HTTP_204_NO_CONTENT)


class WikiCollectionOrder(WikiBase):
    @transaction.atomic
    def put(self, request, **kwargs):
        self.start_structure_write(admin_only=True)
        serializer = CollectionOrderInput(data=request.data)
        serializer.is_valid(raise_exception=True)
        ids = serializer.validated_data["collection_ids"]
        items = self.collections(only_visible=False).in_bulk()
        if set(ids) != set(items):
            raise tree_changed()
        for index, item_id in enumerate(ids):
            items[item_id].position = index
        PageCollection.objects.bulk_update(items.values(), ["position"])
        return Response([self.collection_data(items[item_id]) for item_id in ids])


class WikiTree(WikiBase):
    def get(self, request, **kwargs):
        query = TreeQuery(data=request.query_params)
        query.is_valid(raise_exception=True)
        collection_id = query.validated_data.get("collection_id")
        if collection_id is not None:
            self.collection(collection_id)
        return Response(
            read_tree(request.user, self.project_id, collection_id, self.role, query.validated_data.get("cursor"))
        )


class WikiPageCreate(WikiBase):
    @transaction.atomic
    def post(self, request, **kwargs):
        self.start_structure_write()
        serializer = WikiPageInput(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        collection = self.collection(data["collection_id"])
        if not self.can_edit_collection(collection):
            raise PermissionDenied("This collection cannot be edited.")
        parent_id = data["parent_id"]
        if parent_id is not None and self.writable_page(parent_id).collection_id != collection.pk:
            raise invalid_tree("wiki_parent_scope", "The parent must be in the target collection.")
        rows = get_tree_rows(collection.pk)
        check_tree_depth(len(ancestor_ids(rows, parent_id)))
        if len(rows) >= MAX_TREE_NODES:
            raise WikiConflict("wiki_tree_too_large", "This collection has reached its page limit.")

        siblings = sibling_ids(collection.pk, parent_id)
        page = Page(
            workspace_id=self.project.workspace_id,
            collection=collection,
            position=len(siblings),
            name=data["name"],
            parent_id=parent_id,
            owned_by=request.user,
            access=Page.PUBLIC_ACCESS,
        )
        page.save(created_by_id=request.user.id)
        sync_search_projection(
            page,
            trusted=is_persisted_html_projection_safe("<p></p>", page.description_html),
        )
        link = ProjectPage(workspace_id=page.workspace_id, project=self.project, page=page)
        link.save(created_by_id=request.user.id)
        write_sibling_order([*siblings, page.pk])
        return Response(self.node_response(page.pk, collection.pk), status=status.HTTP_201_CREATED)


class WikiPageMove(WikiBase):
    @transaction.atomic
    def post(self, request, page_id, **kwargs):
        self.start_structure_write()
        serializer = PageMoveInput(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        page = self.writable_page(page_id)
        if (
            page.parent_id
            and not self.visible_pages().filter(pk=page.parent_id, collection_id=page.collection_id).exists()
        ):
            raise PermissionDenied("This page cannot be moved from its current location.")
        source = data["source_location"]
        if (page.collection_id, page.parent_id) != (source["collection_id"], source["parent_id"]):
            raise tree_changed()
        target = self.collection(data["collection_id"])
        changing_collection = page.collection_id != target.pk
        if changing_collection:
            self.check_writer(admin_only=True)
            if (
                page.sharing_mode != "inherit"
                or (page.collection and page.collection.visibility == PageCollection.RESTRICTED)
                or (page.collection_id and target.visibility == PageCollection.RESTRICTED)
            ):
                raise WikiConflict("wiki_page_scope", "Moving this page would change its audience.")
        if page.collection_id is None and not legacy_wiki_roots(self.visible_pages()).filter(pk=page.pk).exists():
            raise WikiConflict("wiki_page_scope", "Only eligible single-project legacy root pages can be added.")

        parent_id, before_id = data["parent_id"], data["before_id"]
        if parent_id == page.pk:
            raise invalid_tree("wiki_cycle", "A page cannot be moved below itself.")
        if parent_id is not None and self.writable_page(parent_id).collection_id != target.pk:
            raise invalid_tree("wiki_parent_scope", "The parent must be in the target collection.")
        if before_id is not None:
            anchor = self.readable_page(before_id)
            if anchor.pk == page.pk or (anchor.collection_id, anchor.parent_id) != (target.pk, parent_id):
                raise tree_changed()

        target_rows = get_tree_rows(target.pk)
        source_rows = (
            target_rows
            if not changing_collection
            else (get_tree_rows(page.collection_id) if page.collection_id else {})
        )
        depths = subtree_depths(source_rows, page.pk)
        if changing_collection and len(target_rows) + len(depths) > MAX_TREE_NODES:
            raise WikiConflict("wiki_tree_too_large", "This collection has reached its page limit.")
        ancestors = ancestor_ids(target_rows, parent_id, reject_id=page.pk)
        check_tree_depth(len(ancestors), max(depths.values()))
        editable = self.visible_pages(intent="edit").filter(pk__in=depths, is_locked=False).count()
        if editable != len(depths):
            raise PermissionDenied("The whole subtree must be editable to move it.")

        if changing_collection and target.visibility == PageCollection.RESTRICTED:
            operation = begin_access_change(
                page.workspace_id,
                request.user.pk,
                "wiki_move",
                {
                    "page_id": str(page.pk),
                    "target_id": str(target.pk),
                    "parent_id": str(parent_id) if parent_id else None,
                    "before_id": str(before_id) if before_id else None,
                },
            )
            if not operation:
                raise PageFenceError(503, "page_access_unavailable")
            return response_for_change(operation)
        move_tree_subtree(
            page=page,
            target_collection=target,
            target_parent_id=parent_id,
            before_id=before_id,
            move_ids=depths,
            actor=request.user,
        )
        return Response(self.node_response(page.pk, target.pk))
