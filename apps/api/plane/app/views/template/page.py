# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.conf import settings
from django.db import IntegrityError, transaction
from django.db.models import Exists, OuterRef, Q, UUIDField, Value
from django.contrib.postgres.aggregates import ArrayAgg
from django.contrib.postgres.expressions import ArraySubquery
from django.contrib.postgres.fields import ArrayField
from django.db.models.functions import Coalesce
from django.shortcuts import get_object_or_404
from rest_framework import status
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response

from plane.app.permissions import ROLE
from plane.app.serializers import PageSerializer
from plane.app.serializers.template import PageTemplateInstantiateSerializer, PageTemplateSerializer
from plane.app.views.base import BaseAPIView
from plane.app.views.template.sanitization import sanitize_template_html
from plane.bgtasks.page_transaction_task import page_transaction
from plane.db.models import (
    LiveNodeRegistration,
    Page,
    PageCollection,
    PageCollectionMember,
    PageTemplate,
    PageTemplateSeed,
    Project,
    ProjectPage,
    UserFavorite,
    Workspace,
    WorkspaceMember,
)
from plane.utils.page_access_fence import PageFenceError, lock_transition
from plane.utils.page_policy import (
    ROLE_EDITOR,
    accessible_page_links,
    accessible_pages,
    active_page_project_members,
)
from plane.utils.wiki_tree import (
    MAX_TREE_NODES,
    WikiConflict,
    ancestor_ids,
    check_tree_depth,
    get_tree_rows,
    lock_wiki_project,
    sibling_ids,
    write_sibling_order,
)


def _require_active_workspace_member(user, slug, *, admin_only=False):
    roles = (ROLE.ADMIN.value,) if admin_only else ROLE_EDITOR
    member = (
        WorkspaceMember.objects.using("default")
        .filter(
            member=user,
            member__is_active=True,
            member__is_bot=False,
            workspace__slug=slug,
            workspace__deleted_at__isnull=True,
            is_active=True,
            deleted_at__isnull=True,
            role__in=roles,
        )
        .select_related("workspace")
        .first()
    )
    if member is None:
        raise PermissionDenied("You don't have the required permissions.")
    return member


def _require_project_template_member(user, slug, project_id, *, admin_only=False):
    _require_active_workspace_member(user, slug, admin_only=False)
    qs = active_page_project_members(user, slug=slug, project_id=project_id).select_related("project", "workspace")
    if admin_only:
        qs = qs.filter(role=ROLE.ADMIN.value)
    else:
        qs = qs.filter(role__in=ROLE_EDITOR)
    member = qs.first()
    if member is None:
        raise PermissionDenied("You don't have the required permissions.")
    return member


def _validate_legacy_parent(user, slug, project_id, parent_id):
    checked = set()
    scope = accessible_pages(user, slug=slug, project_id=project_id, intent="edit").filter(
        collection_id__isnull=True, archived_at__isnull=True
    )
    current_id = parent_id
    while current_id:
        if current_id in checked or len(checked) >= 100:
            raise ValidationError({"parent_id": "Invalid or cyclic page hierarchy."})
        checked.add(current_id)
        parent = scope.filter(pk=current_id).values("parent_id").first()
        if parent is None:
            raise ValidationError({"parent_id": "Invalid parent page."})
        current_id = parent["parent_id"]


def _assert_live_readiness(fence):
    nodes = LiveNodeRegistration.objects.filter(
        deployment=settings.PAGE_LIVE_DEPLOYMENT,
        retired_at__isnull=True,
    )
    if not settings.PAGE_LIVE_INTERNAL_SECRET or not nodes.exists():
        raise PageFenceError(503, "page_access_unavailable")
    if fence.schema_v2_write_enabled:
        if not (nodes.filter(schema_version=2).exists() and not nodes.exclude(schema_version=2).exists()):
            raise PageFenceError(503, "page_schema_live_upgrade_required")


def _serialize_created_page(user, slug, project_id, page_id):
    favorites = UserFavorite.objects.filter(
        user=user,
        entity_type="page",
        entity_identifier=OuterRef("pk"),
        workspace__slug=slug,
        project_id=project_id,
    )
    projects = accessible_page_links(user, slug=slug).filter(page_id=OuterRef("pk")).order_by("project_id")
    page = (
        accessible_pages(user, slug=slug, project_id=project_id)
        .annotate(
            is_favorite=Exists(favorites),
            project_ids=ArraySubquery(projects.values("project_id")),
            label_ids=Coalesce(
                ArrayAgg(
                    "page_labels__label_id",
                    distinct=True,
                    filter=Q(page_labels__label_id__isnull=False, page_labels__deleted_at__isnull=True),
                ),
                Value([], output_field=ArrayField(UUIDField())),
            ),
        )
        .get(pk=page_id)
    )
    return PageSerializer(page).data


def _instantiate_page_template(request, workspace, template, target_project_id, validated_data):
    cleaned_html = sanitize_template_html(template.description_html)
    fence = lock_transition(workspace.slug)
    lock_wiki_project(workspace.slug, target_project_id)

    member = _require_project_template_member(request.user, workspace.slug, target_project_id, admin_only=False)
    project = member.project

    collection_id = validated_data.get("collection_id")
    parent_id = validated_data.get("parent_id")
    access = validated_data.get("access", Page.PUBLIC_ACCESS)

    collection = None
    siblings = []
    position = None

    if collection_id is not None:
        collection = PageCollection.objects.filter(
            pk=collection_id,
            project=project,
            workspace=workspace,
            deleted_at__isnull=True,
        ).first()
        if collection is None:
            raise ValidationError({"collection_id": "Collection not found in target project."})
        if collection.visibility == PageCollection.RESTRICTED and not (fence and fence.restricted_enabled):
            raise WikiConflict("wiki_visibility_unsupported", "Restricted collections are not available.")
        can_edit_collection = member.role == ROLE.ADMIN.value or (
            member.role == ROLE.MEMBER.value
            and (
                collection.visibility == PageCollection.PROJECT
                or PageCollectionMember.objects.filter(
                    collection=collection,
                    project_member=member,
                    role="editor",
                ).exists()
            )
        )
        if not can_edit_collection:
            raise PermissionDenied("This collection cannot be edited.")
        if access == Page.PRIVATE_ACCESS:
            raise WikiConflict("wiki_inherited_access", "Wiki pages inherit collection access.")
        if parent_id is not None:
            parent_page = (
                accessible_pages(request.user, slug=workspace.slug, project_id=project.id, intent="edit")
                .filter(archived_at__isnull=True, pk=parent_id, collection_id=collection.pk)
                .first()
            )
            if parent_page is None or parent_page.is_locked:
                raise ValidationError({"parent_id": "The parent must be an editable page in the target collection."})
        rows = get_tree_rows(collection.pk)
        check_tree_depth(len(ancestor_ids(rows, parent_id)))
        if len(rows) >= MAX_TREE_NODES:
            raise WikiConflict("wiki_tree_too_large", "This collection has reached its page limit.")
        siblings = sibling_ids(collection.pk, parent_id)
        position = len(siblings)
        effective_access = Page.PUBLIC_ACCESS
    else:
        if parent_id is not None:
            _validate_legacy_parent(request.user, workspace.slug, project.id, parent_id)
        effective_access = access

    override_name = validated_data.get("name")
    page_name = override_name if override_name else (template.page_title or "")

    is_fenced = bool(fence and fence.protocol_enabled)
    if is_fenced:
        _assert_live_readiness(fence)
        page = Page(
            workspace_id=workspace.id,
            name=page_name,
            description_html="<p></p>",
            description_json={},
            description_binary=None,
            owned_by=request.user,
            access=effective_access,
            collection=collection,
            parent_id=parent_id,
            position=position,
            content_revision=0,
            content_schema_version=None,
        )
        page.save(created_by_id=request.user.id)
        ProjectPage.objects.create(
            workspace_id=workspace.id,
            project=project,
            page=page,
            created_by_id=request.user.id,
            updated_by_id=request.user.id,
        )
        if collection is not None:
            write_sibling_order([*siblings, page.pk])
        PageTemplateSeed.objects.create(
            workspace_id=workspace.id,
            page=page,
            template=template,
            description_html=cleaned_html,
            expected_revision=0,
        )
    else:
        page = Page(
            workspace_id=workspace.id,
            name=page_name,
            description_html=cleaned_html,
            description_json={},
            description_binary=None,
            owned_by=request.user,
            access=effective_access,
            collection=collection,
            parent_id=parent_id,
            position=position,
        )
        page.save(created_by_id=request.user.id)
        ProjectPage.objects.create(
            workspace_id=workspace.id,
            project=project,
            page=page,
            created_by_id=request.user.id,
            updated_by_id=request.user.id,
        )
        if collection is not None:
            write_sibling_order([*siblings, page.pk])
        transaction.on_commit(
            lambda: page_transaction.delay(
                new_description_html=page.description_html,
                old_description_html=None,
                page_id=str(page.pk),
            ),
            robust=True,
        )

    return _serialize_created_page(request.user, workspace.slug, project.id, page.pk)


class WorkspacePageTemplateListCreateEndpoint(BaseAPIView):
    def get(self, request, slug):
        member = _require_active_workspace_member(request.user, slug, admin_only=False)
        templates = PageTemplate.objects.filter(
            workspace_id=member.workspace_id,
            project__isnull=True,
            is_active=True,
        )
        return Response(PageTemplateSerializer(templates, many=True).data)

    @transaction.atomic
    def post(self, request, slug):
        member = _require_active_workspace_member(request.user, slug, admin_only=True)
        serializer = PageTemplateSerializer(
            data=request.data,
            context={"workspace_id": member.workspace_id, "project_id": None},
        )
        serializer.is_valid(raise_exception=True)
        try:
            template = serializer.save(
                workspace_id=member.workspace_id,
                project=None,
                created_by=request.user,
                updated_by=request.user,
            )
        except IntegrityError as exc:
            raise ValidationError({"name": ["A page template with this name already exists."]}) from exc
        return Response(PageTemplateSerializer(template).data, status=status.HTTP_201_CREATED)


class WorkspacePageTemplateDetailEndpoint(BaseAPIView):
    def get(self, request, slug, template_id):
        member = _require_active_workspace_member(request.user, slug, admin_only=False)
        template = get_object_or_404(
            PageTemplate,
            pk=template_id,
            workspace_id=member.workspace_id,
            project__isnull=True,
            is_active=True,
        )
        return Response(PageTemplateSerializer(template).data)

    @transaction.atomic
    def patch(self, request, slug, template_id):
        member = _require_active_workspace_member(request.user, slug, admin_only=True)
        Workspace.objects.select_for_update(of=("self",)).get(pk=member.workspace_id)
        template = get_object_or_404(
            PageTemplate.objects.select_for_update(of=("self",)),
            pk=template_id,
            workspace_id=member.workspace_id,
            project__isnull=True,
            is_active=True,
        )
        serializer = PageTemplateSerializer(
            template,
            data=request.data,
            partial=True,
            context={"workspace_id": member.workspace_id, "project_id": None},
        )
        serializer.is_valid(raise_exception=True)
        try:
            updated = serializer.save(version=template.version + 1, updated_by=request.user)
        except IntegrityError as exc:
            raise ValidationError({"name": ["A page template with this name already exists."]}) from exc
        return Response(PageTemplateSerializer(updated).data)

    @transaction.atomic
    def delete(self, request, slug, template_id):
        member = _require_active_workspace_member(request.user, slug, admin_only=True)
        template = get_object_or_404(
            PageTemplate.objects.select_for_update(of=("self",)),
            pk=template_id,
            workspace_id=member.workspace_id,
            project__isnull=True,
            is_active=True,
        )
        template.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class WorkspacePageTemplateInstantiateEndpoint(BaseAPIView):
    @transaction.atomic
    def post(self, request, slug, template_id):
        member = _require_active_workspace_member(request.user, slug, admin_only=False)
        serializer = PageTemplateInstantiateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        target_project_id = serializer.validated_data.get("project_id")
        if not target_project_id:
            raise ValidationError({"project_id": ["Target project_id is required."]})
        template = get_object_or_404(
            PageTemplate,
            pk=template_id,
            workspace_id=member.workspace_id,
            project__isnull=True,
            is_active=True,
        )
        page_data = _instantiate_page_template(
            request,
            member.workspace,
            template,
            target_project_id,
            serializer.validated_data,
        )
        return Response(page_data, status=status.HTTP_201_CREATED)


class ProjectPageTemplateListCreateEndpoint(BaseAPIView):
    def get(self, request, slug, project_id):
        member = _require_project_template_member(request.user, slug, project_id, admin_only=False)
        templates = PageTemplate.objects.filter(
            workspace_id=member.workspace_id,
            project_id=project_id,
            is_active=True,
        )
        return Response(PageTemplateSerializer(templates, many=True).data)

    @transaction.atomic
    def post(self, request, slug, project_id):
        member = _require_project_template_member(request.user, slug, project_id, admin_only=True)
        Project.objects.select_for_update(of=("self",)).get(pk=project_id)
        serializer = PageTemplateSerializer(
            data=request.data,
            context={"workspace_id": member.workspace_id, "project_id": project_id},
        )
        serializer.is_valid(raise_exception=True)
        try:
            template = serializer.save(
                workspace_id=member.workspace_id,
                project_id=project_id,
                created_by=request.user,
                updated_by=request.user,
            )
        except IntegrityError as exc:
            raise ValidationError({"name": ["A page template with this name already exists."]}) from exc
        return Response(PageTemplateSerializer(template).data, status=status.HTTP_201_CREATED)


class ProjectPageTemplateDetailEndpoint(BaseAPIView):
    def get(self, request, slug, project_id, template_id):
        member = _require_project_template_member(request.user, slug, project_id, admin_only=False)
        template = get_object_or_404(
            PageTemplate,
            pk=template_id,
            workspace_id=member.workspace_id,
            project_id=project_id,
            is_active=True,
        )
        return Response(PageTemplateSerializer(template).data)

    @transaction.atomic
    def patch(self, request, slug, project_id, template_id):
        member = _require_project_template_member(request.user, slug, project_id, admin_only=True)
        Project.objects.select_for_update(of=("self",)).get(pk=project_id)
        template = get_object_or_404(
            PageTemplate.objects.select_for_update(of=("self",)),
            pk=template_id,
            workspace_id=member.workspace_id,
            project_id=project_id,
            is_active=True,
        )
        serializer = PageTemplateSerializer(
            template,
            data=request.data,
            partial=True,
            context={"workspace_id": member.workspace_id, "project_id": project_id},
        )
        serializer.is_valid(raise_exception=True)
        try:
            updated = serializer.save(version=template.version + 1, updated_by=request.user)
        except IntegrityError as exc:
            raise ValidationError({"name": ["A page template with this name already exists."]}) from exc
        return Response(PageTemplateSerializer(updated).data)

    @transaction.atomic
    def delete(self, request, slug, project_id, template_id):
        member = _require_project_template_member(request.user, slug, project_id, admin_only=True)
        Project.objects.select_for_update(of=("self",)).get(pk=project_id)
        template = get_object_or_404(
            PageTemplate.objects.select_for_update(of=("self",)),
            pk=template_id,
            workspace_id=member.workspace_id,
            project_id=project_id,
            is_active=True,
        )
        template.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class ProjectPageTemplateInstantiateEndpoint(BaseAPIView):
    @transaction.atomic
    def post(self, request, slug, project_id, template_id):
        member = _require_project_template_member(request.user, slug, project_id, admin_only=False)
        serializer = PageTemplateInstantiateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        body_project_id = serializer.validated_data.get("project_id")
        if body_project_id is not None and str(body_project_id) != str(project_id):
            raise ValidationError({"project_id": ["Body project_id does not match URL project_id."]})
        template = get_object_or_404(
            PageTemplate.objects.filter(
                Q(project_id=project_id) | Q(project__isnull=True),
                pk=template_id,
                workspace_id=member.workspace_id,
                is_active=True,
            )
        )
        page_data = _instantiate_page_template(
            request,
            member.workspace,
            template,
            project_id,
            serializer.validated_data,
        )
        return Response(page_data, status=status.HTTP_201_CREATED)
