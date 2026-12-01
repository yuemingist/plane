# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.db.models import Exists, OuterRef, Q
from rest_framework import serializers

from plane.utils.page_policy import accessible_page_links, accessible_pages
from plane.utils.view_policy import visible_project_views

from plane.db.models import (
    UserFavorite,
    Cycle,
    Module,
    Issue,
    IssueView,
    Page,
    Project,
    ProjectMember,
    WorkspaceMember,
)


class ProjectFavoriteLiteSerializer(serializers.ModelSerializer):
    class Meta:
        model = Project
        fields = ["id", "name", "logo_props"]


class PageFavoriteLiteSerializer(serializers.ModelSerializer):
    project_id = serializers.SerializerMethodField()

    class Meta:
        model = Page
        fields = ["id", "name", "logo_props", "project_id"]

    def get_project_id(self, obj):
        # A page can be linked to several projects; report the one the favorite was validated against
        return self.context.get("project_id")


class CycleFavoriteLiteSerializer(serializers.ModelSerializer):
    class Meta:
        model = Cycle
        fields = ["id", "name", "logo_props", "project_id"]


class ModuleFavoriteLiteSerializer(serializers.ModelSerializer):
    class Meta:
        model = Module
        fields = ["id", "name", "logo_props", "project_id"]


class ViewFavoriteSerializer(serializers.ModelSerializer):
    class Meta:
        model = IssueView
        fields = ["id", "name", "logo_props", "project_id"]


def get_entity_model_and_serializer(entity_type):
    entity_map = {
        "cycle": (Cycle, CycleFavoriteLiteSerializer),
        "issue": (Issue, None),
        "module": (Module, ModuleFavoriteLiteSerializer),
        "view": (IssueView, ViewFavoriteSerializer),
        "page": (Page, PageFavoriteLiteSerializer),
        "project": (Project, ProjectFavoriteLiteSerializer),
        "folder": (None, None),
    }
    return entity_map.get(entity_type, (None, None))


def get_favorite_entities(entity_type, user_id, project_id):
    """
    Entities of entity_type in project_id that user_id can see: the user must be an
    active member of the (unarchived) project. Pages and views keep their own ACLs.
    Workspace views (no project) follow the workspace view list instead: active
    workspace members see their own and public views, workspace guests only their own.
    """
    entity_model, _ = get_entity_model_and_serializer(entity_type)
    if entity_type == "page":
        return accessible_pages(user_id, project_id=project_id) if project_id else Page.objects.none()
    if entity_type == "view":
        return view_favorite_entities(user_id, project_id)
    member = ProjectMember.objects.filter(
        project_id=project_id, member_id=user_id, is_active=True, project__archived_at__isnull=True
    )
    in_project = Q(id=project_id) if entity_type == "project" else Q(project_id=project_id)
    return entity_model.objects.filter(in_project, Exists(member))


def view_favorite_entities(user_id, project_id):
    if project_id is None:
        member = WorkspaceMember.objects.filter(
            workspace_id=OuterRef("workspace_id"), member_id=user_id, is_active=True
        )
        return IssueView.objects.filter(Exists(member), project__isnull=True).filter(
            Q(owned_by_id=user_id) | (Q(access=1) & ~Exists(member.filter(role=5)))
        )
    return visible_project_views(user_id).filter(project_id=project_id)


def filter_wiki_favorites(favorites, user):
    # Keep pre-Wiki placeholder behavior, but never expose hidden Wiki node IDs in favorite lists.
    wiki_page = Page.all_objects.filter(pk=OuterRef("entity_identifier"), collection_id__isnull=False)
    allowed = accessible_page_links(
        user, workspace_id=OuterRef("workspace_id"), project_id=OuterRef("project_id")
    ).filter(page_id=OuterRef("entity_identifier"))
    return favorites.filter(~Q(entity_type="page") | ~Exists(wiki_page) | Exists(allowed))


def filter_view_favorites(favorites, user):
    scope = {"pk": OuterRef("entity_identifier"), "workspace_id": OuterRef("workspace_id")}
    in_project = view_favorite_entities(user.id, OuterRef("project_id")).filter(**scope)
    in_workspace = view_favorite_entities(user.id, None).filter(**scope)
    return favorites.filter(
        ~Q(entity_type="view")
        | (Q(project_id__isnull=True) & Exists(in_workspace))
        | (Q(project_id__isnull=False) & Exists(in_project))
    )


class UserFavoriteSerializer(serializers.ModelSerializer):
    entity_data = serializers.SerializerMethodField()

    class Meta:
        model = UserFavorite
        fields = [
            "id",
            "entity_type",
            "entity_identifier",
            "entity_data",
            "name",
            "is_folder",
            "sequence",
            "parent",
            "workspace_id",
            "project_id",
        ]
        read_only_fields = ["workspace", "created_by", "updated_by"]

    def get_entity_data(self, obj):
        entity_type = obj.entity_type
        entity_identifier = obj.entity_identifier

        entity_model, entity_serializer = get_entity_model_and_serializer(entity_type)
        if entity_model and entity_serializer:
            try:
                entity = get_favorite_entities(entity_type, obj.user_id, obj.project_id).get(
                    pk=entity_identifier, workspace_id=obj.workspace_id
                )
                return entity_serializer(entity, context={"project_id": obj.project_id}).data
            except entity_model.DoesNotExist:
                return None
        return None
