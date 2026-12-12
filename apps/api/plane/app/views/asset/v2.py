# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

# Python imports
import uuid

# Django imports
from django.conf import settings
from django.http import HttpResponseRedirect
from django.utils import timezone
from django.db import IntegrityError
from django.db.models import Exists, OuterRef, Q

# Third party imports
from rest_framework import status
from rest_framework.response import Response
from rest_framework.permissions import AllowAny

# Module imports
from ..base import BaseAPIView
from plane.db.models import (
    DraftIssue,
    FileAsset,
    Issue,
    IssueComment,
    Project,
    ProjectMember,
    Page,
    ProjectPage,
    User,
    Workspace,
    WorkspaceMember,
)
from plane.settings.storage import S3Storage
from plane.app.permissions import allow_permission, ROLE
from plane.utils.cache import invalidate_cache_directly
from plane.utils.page_access_fence import PageFenceError, workspace_fence
from plane.utils.page_asset_access import PAGE_ASSET_TYPES, confirm_page_asset, fenced_page_asset, proxy_page_asset
from plane.utils.page_policy import accessible_page_links, accessible_pages
from plane.utils.path_validator import sanitize_filename
from plane.bgtasks.storage_metadata_task import get_asset_object_metadata
from plane.throttles.asset import AssetRateThrottle


def can_modify_asset(user, asset):
    """Whether the user may confirm, update or delete the asset.

    Follows the rule of the entity the asset belongs to: the workspace logo needs a
    workspace admin and a project cover a project admin (as in the settings views), an
    issue attachment a project admin or its uploader (as in attachment delete), and
    any other asset a member, an admin or its uploader. The uploader must still be an
    active member of the asset's project, if it has one.
    """
    if asset.has_invalid_brand_binding:
        return False
    workspace_role = (
        WorkspaceMember.objects.filter(member=user, workspace_id=asset.workspace_id, is_active=True)
        .values_list("role", flat=True)
        .first()
    )
    if workspace_role is None:
        return False
    if asset.entity_type == FileAsset.EntityTypeContext.PROJECT_COVER:
        if asset.project_id is None:
            return (
                asset.created_by_id == user.id
                and workspace_role in (ROLE.ADMIN.value, ROLE.MEMBER.value)
                and not any((asset.issue_id, asset.comment_id, asset.page_id, asset.draft_issue_id, asset.user_id))
            )
        return (
            workspace_role != ROLE.GUEST.value
            and ProjectMember.objects.filter(
                member=user,
                workspace_id=asset.workspace_id,
                project_id=asset.project_id,
                is_active=True,
                role=ROLE.ADMIN.value,
            ).exists()
        )
    if asset.draft_issue_id or asset.entity_type in (
        FileAsset.EntityTypeContext.DRAFT_ISSUE_ATTACHMENT,
        FileAsset.EntityTypeContext.DRAFT_ISSUE_DESCRIPTION,
    ):
        return asset.is_project_accessible_to(user)
    if asset.page_id:
        return (
            asset.workspace_id is not None
            and accessible_pages(
                user,
                workspace_id=asset.workspace_id,
                project_id=asset.project_id,
                intent="edit",
                effective_guest=workspace_role == ROLE.GUEST.value,
            )
            .filter(pk=asset.page_id, archived_at__isnull=True, is_locked=False)
            .exists()
        )
    role = workspace_role
    if asset.project_id:
        role = (
            ProjectMember.objects.filter(
                member=user, workspace_id=asset.workspace_id, project_id=asset.project_id, is_active=True
            )
            .values_list("role", flat=True)
            .first()
        )
        # Workspace admins act as admins in the projects they belong to, as in allow_permission
        if role is not None:
            if workspace_role == ROLE.GUEST.value:
                role = ROLE.GUEST.value
            elif workspace_role == ROLE.ADMIN.value:
                role = ROLE.ADMIN.value

    if role is None:
        return False
    if asset.entity_type == FileAsset.EntityTypeContext.WORKSPACE_LOGO:
        return workspace_role == ROLE.ADMIN.value
    if asset.entity_type == FileAsset.EntityTypeContext.PAGE_DESCRIPTION:
        return asset.created_by_id == user.id and role in (ROLE.ADMIN.value, ROLE.MEMBER.value)
    if asset.issue_id or asset.comment_id:
        if not asset.is_project_accessible_to(user):
            return False
    if asset.created_by_id == user.id and role is not None:
        return True
    if asset.entity_type == FileAsset.EntityTypeContext.ISSUE_ATTACHMENT:
        return role == ROLE.ADMIN.value
    return role in (ROLE.ADMIN.value, ROLE.MEMBER.value)


def can_bind_asset(user, workspace_id, entity_id_field, project_id=None):
    """Whether an asset may be bound to the object in entity_id_field, as returned by get_entity_id_field.

    An issue, comment or page must belong to the workspace and to project_id or, without
    one, to a project the user is an active member of. A draft must be the user's own and
    a user asset can only be bound to the user. An empty identifier leaves the asset unbound.
    """
    workspace_role = (
        WorkspaceMember.objects.filter(member=user, workspace_id=workspace_id, is_active=True)
        .values_list("role", flat=True)
        .first()
    )
    if workspace_role is None:
        return False
    if (
        project_id
        and not ProjectMember.objects.filter(
            member=user, workspace_id=workspace_id, project_id=project_id, is_active=True
        ).exists()
    ):
        return False
    field, entity_id = next(iter(entity_id_field.items()), (None, None))
    if not entity_id:
        return True
    if field == "user_id":
        return str(entity_id) == str(user.id)
    if field == "draft_issue_id":
        draft = DraftIssue.objects.filter(pk=entity_id, workspace_id=workspace_id, created_by=user).first()
        if draft is None or draft.project_id is None:
            return False
        if project_id and str(draft.project_id) != str(project_id):
            return False
        role = (
            ProjectMember.objects.filter(
                member=user, workspace_id=workspace_id, project_id=draft.project_id, is_active=True
            )
            .values_list("role", flat=True)
            .first()
        )
        if workspace_role == ROLE.GUEST.value:
            role = ROLE.GUEST.value if role is not None else None
        return role in (ROLE.ADMIN.value, ROLE.MEMBER.value)
    if field == "page_id":
        return (
            workspace_id is not None
            and accessible_pages(
                user,
                workspace_id=workspace_id,
                project_id=project_id,
                intent="edit",
                effective_guest=workspace_role == ROLE.GUEST.value,
            )
            .filter(pk=entity_id, archived_at__isnull=True, is_locked=False)
            .exists()
        )
    if field not in ("issue_id", "comment_id"):
        return True

    model = {"issue_id": Issue, "comment_id": IssueComment}[field]
    entity = model.objects.filter(pk=entity_id, workspace_id=workspace_id).first()
    if entity is None or (project_id and str(entity.project_id) != str(project_id)):
        return False
    membership = (
        ProjectMember.objects.filter(
            member=user, workspace_id=workspace_id, project_id=entity.project_id, is_active=True
        )
        .values("role", "project__guest_view_all_features")
        .first()
    )
    if membership is None:
        return False
    role = ROLE.GUEST.value if workspace_role == ROLE.GUEST.value else membership["role"]
    if role == ROLE.GUEST.value and not membership["project__guest_view_all_features"]:
        return (entity.created_by_id if field == "issue_id" else entity.issue.created_by_id) == user.id
    return True


def get_entity_project_id(user, entity_id_field):
    """The project that owns the issue, comment or page in entity_id_field, or None.

    A page linked to several projects resolves to one the user is an active member of,
    the link can_bind_asset authorized.
    """
    field, entity_id = next(iter(entity_id_field.items()), (None, None))
    if not entity_id:
        return None
    model = {"issue_id": Issue, "comment_id": IssueComment, "page_id": Page, "draft_issue_id": DraftIssue}.get(field)
    if model is None:
        return None
    workspace_id = model.objects.filter(pk=entity_id).values_list("workspace_id", flat=True).first()
    if not can_bind_asset(user, workspace_id, entity_id_field):
        return None
    if field in ("issue_id", "comment_id", "draft_issue_id"):
        return model.objects.filter(pk=entity_id).values_list("project_id", flat=True).first()
    if field == "page_id":
        return (
            accessible_page_links(
                user,
                workspace_id=workspace_id,
                intent="edit",
                effective_guest=WorkspaceMember.objects.filter(
                    member=user, workspace_id=workspace_id, is_active=True, role=ROLE.GUEST.value
                ).exists(),
            )
            .filter(page_id=entity_id, page__archived_at__isnull=True, page__is_locked=False)
            .values_list("project_id", flat=True)
            .first()
        )
    return None


class UserAssetsV2Endpoint(BaseAPIView):
    """This endpoint is used to upload user profile images."""

    def asset_delete(self, asset_id, user_id):
        # Only delete an asset owned by the user it is unlinked from
        asset = FileAsset.objects.filter(id=asset_id, user_id=user_id).first()
        if asset is None:
            return
        asset.is_deleted = True
        asset.deleted_at = timezone.now()
        asset.save(update_fields=["is_deleted", "deleted_at"])
        return

    def entity_asset_save(self, asset_id, entity_type, asset, request):
        # User Avatar
        if entity_type == FileAsset.EntityTypeContext.USER_AVATAR:
            user = User.objects.get(id=asset.user_id)
            user.avatar = ""
            # Delete the previous avatar
            if user.avatar_asset_id:
                self.asset_delete(user.avatar_asset_id, user.id)
            # Save the new avatar
            user.avatar_asset_id = asset_id
            user.save()
            invalidate_cache_directly(path="/api/users/me/", url_params=False, user=True, request=request)
            invalidate_cache_directly(
                path="/api/users/me/settings/",
                url_params=False,
                user=True,
                request=request,
            )
            return
        # User Cover
        if entity_type == FileAsset.EntityTypeContext.USER_COVER:
            user = User.objects.get(id=asset.user_id)
            user.cover_image = None
            # Delete the previous cover image
            if user.cover_image_asset_id:
                self.asset_delete(user.cover_image_asset_id, user.id)
            # Save the new cover image
            user.cover_image_asset_id = asset_id
            user.save()
            invalidate_cache_directly(path="/api/users/me/", url_params=False, user=True, request=request)
            invalidate_cache_directly(
                path="/api/users/me/settings/",
                url_params=False,
                user=True,
                request=request,
            )
            return
        return

    def entity_asset_delete(self, entity_type, asset, request):
        # User Avatar
        if entity_type == FileAsset.EntityTypeContext.USER_AVATAR:
            user = User.objects.get(id=asset.user_id)
            user.avatar_asset_id = None
            user.save()
            invalidate_cache_directly(path="/api/users/me/", url_params=False, user=True, request=request)
            invalidate_cache_directly(
                path="/api/users/me/settings/",
                url_params=False,
                user=True,
                request=request,
            )
            return
        # User Cover
        if entity_type == FileAsset.EntityTypeContext.USER_COVER:
            user = User.objects.get(id=asset.user_id)
            user.cover_image_asset_id = None
            user.save()
            invalidate_cache_directly(path="/api/users/me/", url_params=False, user=True, request=request)
            invalidate_cache_directly(
                path="/api/users/me/settings/",
                url_params=False,
                user=True,
                request=request,
            )
            return
        return

    def post(self, request):
        # get the asset key
        name = sanitize_filename(request.data.get("name")) or "unnamed"
        type = request.data.get("type", "image/jpeg")
        size = int(request.data.get("size", settings.FILE_SIZE_LIMIT))
        entity_type = request.data.get("entity_type", False)

        # Check if the file size is within the limit
        size_limit = min(size, settings.FILE_SIZE_LIMIT)

        #  Check if the entity type is allowed
        if not entity_type or entity_type not in ["USER_AVATAR", "USER_COVER"]:
            return Response(
                {"error": "Invalid entity type.", "status": False},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # Check if the file type is allowed
        allowed_types = [
            "image/jpeg",
            "image/png",
            "image/webp",
            "image/jpg",
            "image/gif",
        ]
        if type not in allowed_types:
            return Response(
                {
                    "error": "Invalid file type. Only JPEG, PNG, WebP, JPG and GIF files are allowed.",
                    "status": False,
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        # asset key
        asset_key = f"{uuid.uuid4().hex}-{name}"

        # Create a File Asset
        asset = FileAsset.objects.create(
            attributes={"name": name, "type": type, "size": size_limit},
            asset=asset_key,
            size=size_limit,
            user=request.user,
            created_by=request.user,
            entity_type=entity_type,
        )

        # Get the presigned URL
        storage = S3Storage(request=request)
        # Generate a presigned URL to share an S3 object
        presigned_url = storage.generate_presigned_post(object_name=asset_key, file_type=type, file_size=size_limit)
        # Return the presigned URL
        return Response(
            {
                "upload_data": presigned_url,
                "asset_id": str(asset.id),
                "asset_url": asset.asset_url,
            },
            status=status.HTTP_200_OK,
        )

    def patch(self, request, asset_id):
        # get the asset id
        asset = FileAsset.objects.get(id=asset_id, user_id=request.user.id)
        if asset.has_invalid_brand_binding:
            return Response(
                {"error": "You don't have the required permissions."},
                status=status.HTTP_403_FORBIDDEN,
            )
        # get the storage metadata
        asset.is_uploaded = True
        # get the storage metadata
        if not asset.storage_metadata:
            get_asset_object_metadata.delay(asset_id=str(asset_id))
        # get the entity and save the asset id for the request field
        self.entity_asset_save(
            asset_id=asset_id,
            entity_type=asset.entity_type,
            asset=asset,
            request=request,
        )
        # update the attributes
        asset.attributes = request.data.get("attributes", asset.attributes)
        # save the asset
        asset.save(update_fields=["is_uploaded", "attributes"])
        return Response(status=status.HTTP_204_NO_CONTENT)

    def delete(self, request, asset_id):
        asset = FileAsset.objects.get(id=asset_id, user_id=request.user.id)
        if asset.has_invalid_brand_binding:
            return Response(
                {"error": "You don't have the required permissions."},
                status=status.HTTP_403_FORBIDDEN,
            )
        asset.is_deleted = True
        asset.deleted_at = timezone.now()
        # get the entity and save the asset id for the request field
        self.entity_asset_delete(entity_type=asset.entity_type, asset=asset, request=request)
        asset.save(update_fields=["is_deleted", "deleted_at"])
        return Response(status=status.HTTP_204_NO_CONTENT)


class WorkspaceFileAssetEndpoint(BaseAPIView):
    """This endpoint is used to upload cover images/logos etc for workspace, projects and users."""

    def get_entity_id_field(self, entity_type, entity_id):
        # A workspace logo has no entity field: its workspace is always the URL workspace

        # Project Cover
        if entity_type == FileAsset.EntityTypeContext.PROJECT_COVER:
            return {"project_id": entity_id}

        # User Avatar and Cover
        if entity_type in [
            FileAsset.EntityTypeContext.USER_AVATAR,
            FileAsset.EntityTypeContext.USER_COVER,
        ]:
            return {"user_id": entity_id}

        # Issue Attachment and Description
        if entity_type in [
            FileAsset.EntityTypeContext.ISSUE_ATTACHMENT,
            FileAsset.EntityTypeContext.ISSUE_DESCRIPTION,
        ]:
            return {"issue_id": entity_id}

        # Page Description
        if entity_type == FileAsset.EntityTypeContext.PAGE_DESCRIPTION:
            return {"page_id": entity_id}

        # Comment Description
        if entity_type == FileAsset.EntityTypeContext.COMMENT_DESCRIPTION:
            return {"comment_id": entity_id}
        return {}

    def asset_delete(self, asset_id):
        asset = FileAsset.objects.filter(id=asset_id).first()
        # Check if the asset exists
        if asset is None:
            return
        # Mark the asset as deleted
        asset.is_deleted = True
        asset.deleted_at = timezone.now()
        asset.save(update_fields=["is_deleted", "deleted_at"])
        return

    def entity_asset_save(self, asset_id, entity_type, asset, request):
        # Workspace Logo
        if entity_type == FileAsset.EntityTypeContext.WORKSPACE_LOGO:
            workspace = Workspace.objects.filter(id=asset.workspace_id).first()
            if workspace is None:
                return
            # Delete the previous logo
            if workspace.logo_asset_id:
                self.asset_delete(workspace.logo_asset_id)
            # Save the new logo
            workspace.logo = ""
            workspace.logo_asset_id = asset_id
            workspace.save()
            invalidate_cache_directly(path="/api/workspaces/", url_params=False, user=False, request=request)
            invalidate_cache_directly(
                path="/api/users/me/workspaces/",
                url_params=False,
                user=True,
                request=request,
            )
            invalidate_cache_directly(path="/api/instances/", url_params=False, user=False, request=request)
            return

        # Project Cover
        elif entity_type == FileAsset.EntityTypeContext.PROJECT_COVER:
            project = Project.objects.filter(id=asset.project_id, workspace_id=asset.workspace_id).first()
            if project is None:
                return
            # Delete the previous cover image
            if project.cover_image_asset_id:
                self.asset_delete(project.cover_image_asset_id)
            # Save the new cover image
            project.cover_image = ""
            project.cover_image_asset_id = asset_id
            project.save()
            return
        else:
            return

    def entity_asset_delete(self, entity_type, asset, request):
        # Workspace Logo
        if entity_type == FileAsset.EntityTypeContext.WORKSPACE_LOGO:
            workspace = Workspace.objects.get(id=asset.workspace_id)
            if workspace is None:
                return
            workspace.logo_asset_id = None
            workspace.save()
            invalidate_cache_directly(path="/api/workspaces/", url_params=False, user=False, request=request)
            invalidate_cache_directly(
                path="/api/users/me/workspaces/",
                url_params=False,
                user=True,
                request=request,
            )
            invalidate_cache_directly(path="/api/instances/", url_params=False, user=False, request=request)
            return
        # Project Cover
        elif entity_type == FileAsset.EntityTypeContext.PROJECT_COVER:
            project = Project.objects.filter(id=asset.project_id, workspace_id=asset.workspace_id).first()
            if project is None:
                return
            project.cover_image_asset_id = None
            project.save()
            return
        else:
            return

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER, ROLE.GUEST], level="WORKSPACE")
    def post(self, request, slug):
        name = sanitize_filename(request.data.get("name")) or "unnamed"
        type = request.data.get("type", "image/jpeg")
        size = int(request.data.get("size", settings.FILE_SIZE_LIMIT))
        entity_type = request.data.get("entity_type")
        entity_identifier = request.data.get("entity_identifier", False)

        # Check if the entity type is allowed
        if entity_type not in FileAsset.EntityTypeContext.values:
            return Response(
                {"error": "Invalid entity type.", "status": False},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if entity_type == FileAsset.EntityTypeContext.PAGE_DESCRIPTION:
            fence = workspace_fence(slug)
            if fence and fence.protocol_enabled:
                raise PageFenceError(400, "page_asset_project_required")

        # WORKSPACE_LOGO may only be uploaded by workspace admins
        if entity_type == FileAsset.EntityTypeContext.WORKSPACE_LOGO:
            workspace_member = WorkspaceMember.objects.filter(
                workspace__slug=slug, member=request.user, is_active=True
            ).first()
            if not workspace_member or workspace_member.role != ROLE.ADMIN.value:
                return Response(
                    {"error": "Only workspace admins can upload a workspace logo."},
                    status=status.HTTP_403_FORBIDDEN,
                )

        # Check if the file type is allowed
        allowed_types = [
            "image/jpeg",
            "image/png",
            "image/webp",
            "image/jpg",
            "image/gif",
        ]
        if type not in allowed_types:
            return Response(
                {
                    "error": "Invalid file type. Only JPEG, PNG, WebP, JPG and GIF files are allowed.",
                    "status": False,
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        # Get the size limit
        size_limit = min(settings.FILE_SIZE_LIMIT, size)

        # Get the workspace
        workspace = Workspace.objects.get(slug=slug)

        # The entity the asset is bound to must be one the caller can reach in this workspace
        entity_id_field = self.get_entity_id_field(entity_type=entity_type, entity_id=entity_identifier)
        if not can_bind_asset(request.user, workspace.id, entity_id_field):
            return Response(
                {"error": "Invalid entity identifier.", "status": False},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # asset key
        asset_key = f"{workspace.id}/{uuid.uuid4().hex}-{name}"

        # Create a File Asset
        asset = FileAsset(
            attributes={"name": name, "type": type, "size": size_limit},
            asset=asset_key,
            size=size_limit,
            workspace=workspace,
            created_by=request.user,
            entity_type=entity_type,
            **entity_id_field,
        )

        # A cover bound to a project at upload time needs a project of this workspace that the caller administers
        if asset.project_id and not can_modify_asset(request.user, asset):
            return Response(
                {"error": "You don't have the required permissions."},
                status=status.HTTP_403_FORBIDDEN,
            )
        # Record the owning project of a bound issue, comment or page (after the cover check above)
        asset.project_id = asset.project_id or get_entity_project_id(request.user, entity_id_field)
        asset.save(created_by_id=request.user.id)

        # Get the presigned URL
        storage = S3Storage(request=request)
        # Generate a presigned URL to share an S3 object
        presigned_url = storage.generate_presigned_post(object_name=asset_key, file_type=type, file_size=size_limit)
        # Return the presigned URL
        return Response(
            {
                "upload_data": presigned_url,
                "asset_id": str(asset.id),
                "asset_url": asset.asset_url,
            },
            status=status.HTTP_200_OK,
        )

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER, ROLE.GUEST], level="WORKSPACE")
    def patch(self, request, slug, asset_id):
        # get the asset id
        asset = FileAsset.objects.get(id=asset_id, workspace__slug=slug)
        # enforce project-level access for project-bound assets
        if not asset.is_project_accessible_to(request.user):
            return Response(
                {"error": "You don't have access to this asset."},
                status=status.HTTP_403_FORBIDDEN,
            )
        if not can_modify_asset(request.user, asset):
            return Response(
                {"error": "You don't have the required permissions."},
                status=status.HTTP_403_FORBIDDEN,
            )
        if fenced_page_asset(asset):
            confirm_page_asset(request.user, asset)
            return Response(status=status.HTTP_204_NO_CONTENT)
        # get the storage metadata
        asset.is_uploaded = True
        # get the storage metadata
        if not asset.storage_metadata:
            get_asset_object_metadata.delay(asset_id=str(asset_id))
        # get the entity and save the asset id for the request field
        self.entity_asset_save(
            asset_id=asset_id,
            entity_type=asset.entity_type,
            asset=asset,
            request=request,
        )
        # update the attributes
        asset.attributes = request.data.get("attributes", asset.attributes)
        # save the asset
        asset.save(update_fields=["is_uploaded", "attributes"])
        return Response(status=status.HTTP_204_NO_CONTENT)

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER, ROLE.GUEST], level="WORKSPACE")
    def delete(self, request, slug, asset_id):
        asset = FileAsset.objects.get(id=asset_id, workspace__slug=slug)
        # enforce project-level access for project-bound assets
        if not asset.is_project_accessible_to(request.user):
            return Response(
                {"error": "You don't have access to this asset."},
                status=status.HTTP_403_FORBIDDEN,
            )
        if not can_modify_asset(request.user, asset):
            return Response(
                {"error": "You don't have the required permissions."},
                status=status.HTTP_403_FORBIDDEN,
            )
        asset.is_deleted = True
        asset.deleted_at = timezone.now()
        # get the entity and save the asset id for the request field
        self.entity_asset_delete(entity_type=asset.entity_type, asset=asset, request=request)
        asset.save(update_fields=["is_deleted", "deleted_at"])
        return Response(status=status.HTTP_204_NO_CONTENT)

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER, ROLE.GUEST], level="WORKSPACE")
    def get(self, request, slug, asset_id):
        # get the asset id
        asset = FileAsset.objects.get(id=asset_id, workspace__slug=slug)
        if response := proxy_page_asset(request, asset, inline=request.query_params.get("disposition") == "inline"):
            return response
        # enforce project-level access for project-bound assets
        if not asset.is_project_accessible_to(request.user):
            return Response(
                {"error": "You don't have access to this asset."},
                status=status.HTTP_403_FORBIDDEN,
            )

        # Check if the asset is uploaded
        if not asset.is_uploaded:
            return Response(
                {"error": "The requested asset could not be found."},
                status=status.HTTP_404_NOT_FOUND,
            )

        # Get the presigned URL
        storage = S3Storage(request=request)
        # Generate a presigned URL to share an S3 object
        signed_url = storage.generate_presigned_url(
            object_name=asset.asset.name,
            disposition="attachment",
            filename=asset.attributes.get("name"),
        )
        # Redirect to the signed URL
        return HttpResponseRedirect(signed_url)


class StaticFileAssetEndpoint(BaseAPIView):
    """This endpoint is used to get the signed URL for a static asset."""

    permission_classes = [AllowAny]

    def get(self, request, asset_id):
        # get the asset id
        asset = FileAsset.objects.get(id=asset_id)

        # Check if the asset is uploaded
        if not asset.is_uploaded:
            return Response(
                {"error": "The requested asset could not be found."},
                status=status.HTTP_404_NOT_FOUND,
            )

        # Polluted legacy branding rows and staging covers must never be public.
        if asset.has_invalid_brand_binding or (
            asset.entity_type == FileAsset.EntityTypeContext.PROJECT_COVER and asset.project_id is None
        ):
            return Response(
                {"error": "The requested asset could not be found."},
                status=status.HTTP_404_NOT_FOUND,
            )

        # Check if the entity type is allowed
        if asset.entity_type not in [
            FileAsset.EntityTypeContext.USER_AVATAR,
            FileAsset.EntityTypeContext.USER_COVER,
            FileAsset.EntityTypeContext.WORKSPACE_LOGO,
            FileAsset.EntityTypeContext.PROJECT_COVER,
        ]:
            return Response(
                {"error": "Invalid entity type.", "status": False},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # Get the presigned URL. Inline only for an allow-listed image type, which S3Storage
        # pins as the response Content-Type; any other type downloads.
        storage = S3Storage(request=request)
        # Generate a presigned URL to share an S3 object
        signed_url = storage.generate_presigned_url(
            object_name=asset.asset.name,
            filename=asset.attributes.get("name"),
            disposition="inline",
            content_type=asset.attributes.get("type"),
        )
        # Redirect to the signed URL
        return HttpResponseRedirect(signed_url)


class AssetRestoreEndpoint(BaseAPIView):
    """Endpoint to restore a deleted assets."""

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER, ROLE.GUEST], level="WORKSPACE")
    def post(self, request, slug, asset_id):
        asset = FileAsset.all_objects.get(id=asset_id, workspace__slug=slug)
        if not can_modify_asset(request.user, asset):
            return Response(
                {"error": "You don't have the required permissions."},
                status=status.HTTP_403_FORBIDDEN,
            )
        asset.is_deleted = False
        asset.deleted_at = None
        asset.save(update_fields=["is_deleted", "deleted_at"])
        return Response(status=status.HTTP_204_NO_CONTENT)


class ProjectAssetEndpoint(BaseAPIView):
    """This endpoint is used to upload cover images/logos etc for workspace, projects and users."""

    def get_entity_id_field(self, entity_type, entity_id):
        # A workspace logo has no entity field: its workspace is always the URL workspace
        if entity_type == FileAsset.EntityTypeContext.PROJECT_COVER:
            return {"project_id": entity_id}

        if entity_type in [
            FileAsset.EntityTypeContext.USER_AVATAR,
            FileAsset.EntityTypeContext.USER_COVER,
        ]:
            return {"user_id": entity_id}

        if entity_type in [
            FileAsset.EntityTypeContext.ISSUE_ATTACHMENT,
            FileAsset.EntityTypeContext.ISSUE_DESCRIPTION,
        ]:
            return {"issue_id": entity_id}

        if entity_type == FileAsset.EntityTypeContext.PAGE_DESCRIPTION:
            return {"page_id": entity_id}

        if entity_type == FileAsset.EntityTypeContext.COMMENT_DESCRIPTION:
            return {"comment_id": entity_id}

        if entity_type == FileAsset.EntityTypeContext.DRAFT_ISSUE_DESCRIPTION:
            return {"draft_issue_id": entity_id}
        return {}

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER, ROLE.GUEST])
    def post(self, request, slug, project_id):
        name = sanitize_filename(request.data.get("name")) or "unnamed"
        type = request.data.get("type", "image/jpeg")
        try:
            size = int(request.data.get("size", settings.FILE_SIZE_LIMIT))
        except (ValueError, TypeError, OverflowError):
            raise PageFenceError(400, "invalid_asset_size") from None
        entity_type = request.data.get("entity_type", "")
        entity_identifier = request.data.get("entity_identifier")

        # Check if the entity type is allowed
        if entity_type not in FileAsset.EntityTypeContext.values:
            return Response(
                {"error": "Invalid entity type.", "status": False},
                status=status.HTTP_400_BAD_REQUEST,
            )

        fence = workspace_fence(slug) if entity_type == FileAsset.EntityTypeContext.PAGE_DESCRIPTION else None
        fenced = bool(fence and fence.protocol_enabled)
        allowed_types = (
            PAGE_ASSET_TYPES if fenced and fence.schema_v2_write_enabled else settings.INLINE_SAFE_MIME_TYPES
        )
        if not isinstance(type, str) or type not in allowed_types:
            raise PageFenceError(400, "invalid_asset_type")
        if size <= 0 or (fenced and (not entity_identifier or size > settings.FILE_SIZE_LIMIT)):
            raise PageFenceError(400, "invalid_page_asset")
        size_limit = min(settings.FILE_SIZE_LIMIT, size)
        workspace = Workspace.objects.get(slug=slug)

        # The entity the asset is bound to must belong to this workspace and project
        entity_id_field = self.get_entity_id_field(entity_type, entity_identifier)
        if not can_bind_asset(request.user, workspace.id, entity_id_field, project_id):
            return Response(
                {"error": "Invalid entity identifier.", "status": False},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # asset key
        asset_key = f"{workspace.id}/{uuid.uuid4().hex}-{name}"

        # Create a File Asset
        asset = FileAsset.objects.create(
            attributes={"name": name, "type": type, "size": size_limit},
            asset=asset_key,
            size=size_limit,
            workspace=workspace,
            created_by=request.user,
            entity_type=entity_type,
            project_id=project_id,
            **entity_id_field,
        )

        # Get the presigned URL
        storage = S3Storage(request=request)
        # Generate a presigned URL to share an S3 object
        presigned_url = storage.generate_presigned_post(
            object_name=asset_key, file_type=type, file_size=size_limit, expiration=60 if fenced else None
        )
        # Return the presigned URL
        return Response(
            {
                "upload_data": presigned_url,
                "asset_id": str(asset.id),
                "asset_url": asset.asset_url,
            },
            status=status.HTTP_200_OK,
        )

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER, ROLE.GUEST])
    def patch(self, request, slug, project_id, pk):
        # get the asset id
        asset = FileAsset.objects.get(id=pk, workspace__slug=slug, project_id=project_id)
        if not asset.is_project_accessible_to(request.user):
            return Response(
                {"error": "You don't have access to this asset."},
                status=status.HTTP_403_FORBIDDEN,
            )
        if not can_modify_asset(request.user, asset):
            return Response(
                {"error": "You don't have the required permissions."},
                status=status.HTTP_403_FORBIDDEN,
            )
        if fenced_page_asset(asset):
            confirm_page_asset(request.user, asset)
            return Response(status=status.HTTP_204_NO_CONTENT)
        # get the storage metadata
        asset.is_uploaded = True
        # get the storage metadata
        if not asset.storage_metadata:
            get_asset_object_metadata.delay(asset_id=str(pk))

        # update the attributes
        asset.attributes = request.data.get("attributes", asset.attributes)
        # save the asset
        asset.save(update_fields=["is_uploaded", "attributes"])
        return Response(status=status.HTTP_204_NO_CONTENT)

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER, ROLE.GUEST])
    def delete(self, request, slug, project_id, pk):
        # Get the asset
        asset = FileAsset.objects.get(id=pk, workspace__slug=slug, project_id=project_id)
        if not asset.is_project_accessible_to(request.user):
            return Response(
                {"error": "You don't have access to this asset."},
                status=status.HTTP_403_FORBIDDEN,
            )
        if not can_modify_asset(request.user, asset):
            return Response(
                {"error": "You don't have the required permissions."},
                status=status.HTTP_403_FORBIDDEN,
            )
        # Check deleted assets
        asset.is_deleted = True
        asset.deleted_at = timezone.now()
        # Save the asset
        asset.save(update_fields=["is_deleted", "deleted_at"])
        return Response(status=status.HTTP_204_NO_CONTENT)

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER, ROLE.GUEST])
    def get(self, request, slug, project_id, pk):
        # get the asset id
        asset = FileAsset.objects.get(workspace__slug=slug, project_id=project_id, pk=pk)
        if response := proxy_page_asset(request, asset, inline=request.query_params.get("disposition") == "inline"):
            return response
        # A restricted guest only reaches the assets of issues they created.
        if not asset.is_project_accessible_to(request.user):
            return Response(
                {"error": "You don't have access to this asset."},
                status=status.HTTP_403_FORBIDDEN,
            )

        # Check if the asset is uploaded
        if not asset.is_uploaded:
            return Response(
                {"error": "The requested asset could not be found."},
                status=status.HTTP_404_NOT_FOUND,
            )

        # Get the presigned URL
        storage = S3Storage(request=request)
        # Generate a presigned URL to share an S3 object
        signed_url = storage.generate_presigned_url(
            object_name=asset.asset.name,
            disposition="attachment",
            filename=asset.attributes.get("name"),
        )
        # Redirect to the signed URL
        return HttpResponseRedirect(signed_url)


class ProjectBulkAssetEndpoint(BaseAPIView):
    def save_project_cover(self, asset, project_id):
        project = Project.objects.get(id=project_id)
        project.cover_image_asset_id = asset.id
        project.save()

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER, ROLE.GUEST])
    def post(self, request, slug, project_id, entity_id):
        asset_ids = request.data.get("asset_ids", [])

        # Check if the asset ids are provided
        if not asset_ids:
            return Response({"error": "No asset ids provided."}, status=status.HTTP_400_BAD_REQUEST)

        # Scope to the requester's own uploads in this workspace, limited to assets that are
        # either unassociated or already in this project. This endpoint *associates*
        # freshly-uploaded assets, which are not yet project-scoped (e.g. a cover uploaded
        # during project creation has project_id=NULL until this call sets it) — so the
        # earlier project_id=project_id filter 404'd that flow. created_by + the
        # unassociated-or-same-project bound prevent cross-project/user IDOR (a caller can
        # only touch their own uploads, cannot move an asset in from another project, and
        # @allow_permission already scopes them to this project).
        assets = FileAsset.objects.filter(
            id__in=asset_ids,
            workspace__slug=slug,
            created_by=request.user,
        ).filter(Q(project_id=project_id) | Q(project_id__isnull=True))
        # Reject the whole cover batch before entity scoping can hide a polluted row.
        clean_cover_binding = Q(draft_issue__isnull=True, issue__isnull=True, comment__isnull=True, page__isnull=True)
        if assets.filter(entity_type=FileAsset.EntityTypeContext.PROJECT_COVER).exclude(clean_cover_binding).exists():
            return Response(
                {"error": "You don't have the required permissions."},
                status=status.HTTP_403_FORBIDDEN,
            )
        # A legacy asset (empty project_id) already owned through its issue, comment or page
        # cannot be moved into another project.
        page_links = ProjectPage.objects.filter(page_id=OuterRef("page_id"))
        assets = assets.filter(
            Q(issue__isnull=True) | Q(issue__project_id=project_id),
            Q(comment__isnull=True) | Q(comment__project_id=project_id),
            Q(draft_issue__isnull=True) | Q(draft_issue__project_id=project_id),
            Q(page__isnull=True) | ~Exists(page_links) | Exists(page_links.filter(project_id=project_id)),
        )

        # A single authorization/association branch must never update other asset types.
        entity_types = list(assets.order_by().values_list("entity_type", flat=True).distinct()[:2])
        if len(entity_types) > 1:
            return Response(
                {"error": "Mixed asset types are not allowed."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # Get the first asset only after verifying the batch is homogeneous.
        asset = assets.first()

        if not asset:
            return Response(
                {"error": "The requested asset could not be found."},
                status=status.HTTP_404_NOT_FOUND,
            )

        # Check if the asset is uploaded
        if asset.entity_type == FileAsset.EntityTypeContext.PROJECT_COVER:
            # Check against the project the cover is about to be set on
            asset.project_id = project_id
            if not can_modify_asset(request.user, asset):
                return Response(
                    {"error": "You don't have the required permissions."},
                    status=status.HTTP_403_FORBIDDEN,
                )
            # Every selected cover has this same workspace and destination project;
            # the effective target Admin check above authorizes the entire cover batch.
            covers = assets.filter(clean_cover_binding, entity_type=asset.entity_type)
            covers.update(project_id=project_id)
            for cover in covers:
                self.save_project_cover(cover, project_id)
            return Response(status=status.HTTP_204_NO_CONTENT)

        # Only bind to an entity of this workspace and project. Anything else leaves the
        # assets unbound, like an entity that no longer exists.
        entity_field = {
            FileAsset.EntityTypeContext.ISSUE_DESCRIPTION: "issue_id",
            FileAsset.EntityTypeContext.COMMENT_DESCRIPTION: "comment_id",
            FileAsset.EntityTypeContext.PAGE_DESCRIPTION: "page_id",
            FileAsset.EntityTypeContext.DRAFT_ISSUE_DESCRIPTION: "draft_issue_id",
        }.get(asset.entity_type)
        if entity_field and not can_bind_asset(request.user, asset.workspace_id, {entity_field: entity_id}, project_id):
            return Response(status=status.HTTP_204_NO_CONTENT)

        if asset.entity_type == FileAsset.EntityTypeContext.ISSUE_DESCRIPTION:
            # For some cases, the bulk api is called after the issue is deleted creating
            # an integrity error
            try:
                assets.filter(entity_type=asset.entity_type).update(issue_id=entity_id, project_id=project_id)
            except IntegrityError:
                pass

        if asset.entity_type == FileAsset.EntityTypeContext.COMMENT_DESCRIPTION:
            # For some cases, the bulk api is called after the comment is deleted
            # creating an integrity error
            try:
                assets.filter(entity_type=asset.entity_type).update(comment_id=entity_id, project_id=project_id)
            except IntegrityError:
                pass

        if asset.entity_type == FileAsset.EntityTypeContext.PAGE_DESCRIPTION:
            assets.filter(entity_type=asset.entity_type).filter(Q(page_id__isnull=True) | Q(page_id=entity_id)).update(
                page_id=entity_id, project_id=project_id
            )

        if asset.entity_type == FileAsset.EntityTypeContext.DRAFT_ISSUE_DESCRIPTION:
            # For some cases, the bulk api is called after the draft issue is deleted
            # creating an integrity error
            try:
                assets.filter(entity_type=asset.entity_type).update(draft_issue_id=entity_id, project_id=project_id)
            except IntegrityError:
                pass

        return Response(status=status.HTTP_204_NO_CONTENT)


class AssetCheckEndpoint(BaseAPIView):
    """Endpoint to check if an asset exists."""

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER, ROLE.GUEST], level="WORKSPACE")
    def get(self, request, slug, asset_id):
        asset = FileAsset.all_objects.filter(id=asset_id, workspace__slug=slug, deleted_at__isnull=True).first()
        # Report existence only for an asset the caller can access.
        exists = asset is not None and asset.is_project_accessible_to(request.user)
        return Response({"exists": exists}, status=status.HTTP_200_OK)


class DuplicateAssetEndpoint(BaseAPIView):
    throttle_classes = [AssetRateThrottle]

    def get_entity_id_field(self, entity_type, entity_id):
        # A workspace logo has no entity field: its workspace is always the URL workspace

        # Project Cover
        if entity_type == FileAsset.EntityTypeContext.PROJECT_COVER:
            return {"project_id": entity_id}

        # User Avatar and Cover
        if entity_type in [
            FileAsset.EntityTypeContext.USER_AVATAR,
            FileAsset.EntityTypeContext.USER_COVER,
        ]:
            return {"user_id": entity_id}

        # Issue Attachment and Description
        if entity_type in [
            FileAsset.EntityTypeContext.ISSUE_ATTACHMENT,
            FileAsset.EntityTypeContext.ISSUE_DESCRIPTION,
        ]:
            return {"issue_id": entity_id}

        # Page Description
        if entity_type == FileAsset.EntityTypeContext.PAGE_DESCRIPTION:
            return {"page_id": entity_id}

        # Comment Description
        if entity_type == FileAsset.EntityTypeContext.COMMENT_DESCRIPTION:
            return {"comment_id": entity_id}

        return {}

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER, ROLE.GUEST], level="WORKSPACE")
    def post(self, request, slug, asset_id):
        project_id = request.data.get("project_id", None)
        entity_id = request.data.get("entity_id", None)
        entity_type = request.data.get("entity_type", None)

        if not entity_type or entity_type not in FileAsset.EntityTypeContext.values:
            return Response(
                {"error": "Invalid entity type or entity id"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        workspace = Workspace.objects.get(slug=slug)
        workspace_role = (
            WorkspaceMember.objects.filter(workspace=workspace, member=request.user, is_active=True)
            .values_list("role", flat=True)
            .first()
        )
        if workspace_role not in (ROLE.ADMIN.value, ROLE.MEMBER.value, ROLE.GUEST.value):
            return Response(
                {"error": "You don't have access to this workspace."},
                status=status.HTTP_403_FORBIDDEN,
            )

        # Restrict the source asset to the same destination workspace to prevent cross-workspace asset copying
        original_asset = FileAsset.objects.filter(
            id=asset_id,
            is_uploaded=True,
            workspace=workspace,
        ).first()

        if not original_asset or fenced_page_asset(original_asset):
            return Response({"error": "Asset not found"}, status=status.HTTP_404_NOT_FOUND)

        # A project-bound source asset requires active membership of its project.
        if not original_asset.is_project_accessible_to(request.user):
            return Response(
                {"error": "You don't have access to this asset."},
                status=status.HTTP_403_FORBIDDEN,
            )

        # A PROJECT_COVER copy is stored on the project named by entity_id
        # (see get_entity_id_field), so that is the destination to validate.
        if entity_type == FileAsset.EntityTypeContext.PROJECT_COVER:
            project_id = entity_id
            destination = FileAsset(
                workspace=workspace,
                project_id=project_id or None,
                entity_type=FileAsset.EntityTypeContext.PROJECT_COVER,
            )
            if not project_id or workspace_role == ROLE.GUEST.value or not can_modify_asset(request.user, destination):
                return Response(
                    {"error": "You don't have the required permissions."},
                    status=status.HTTP_403_FORBIDDEN,
                )

        # The destination project must be in this workspace and the caller an active
        # member of it. Without a project_id the copy stays in the source's project.
        if project_id:
            # check if project exists in the workspace
            if not Project.objects.filter(id=project_id, workspace=workspace).exists():
                return Response({"error": "Project not found", "status": False}, status=status.HTTP_404_NOT_FOUND)
            if not ProjectMember.objects.filter(
                member=request.user,
                workspace=workspace,
                project_id=project_id,
                is_active=True,
            ).exists():
                return Response(
                    {"error": "You don't have access to this project.", "status": False},
                    status=status.HTTP_403_FORBIDDEN,
                )
        else:
            project_id = original_asset.project_id

        sanitized_name = sanitize_filename(original_asset.attributes.get("name")) or "unnamed"
        destination_key = f"{workspace.id}/{uuid.uuid4().hex}-{sanitized_name}"
        entity_id_fields = self.get_entity_id_field(entity_type=entity_type, entity_id=entity_id)
        # project_id is set explicitly below
        entity_id_fields.pop("project_id", None)
        if not can_bind_asset(request.user, workspace.id, entity_id_fields, project_id):
            return Response(
                {"error": "Invalid entity type or entity id"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        storage = S3Storage(request=request)
        duplicated_asset = FileAsset.objects.create(
            attributes={
                "name": original_asset.attributes.get("name"),
                "type": original_asset.attributes.get("type"),
                "size": original_asset.attributes.get("size"),
            },
            asset=destination_key,
            size=original_asset.size,
            workspace=workspace,
            created_by_id=request.user.id,
            entity_type=entity_type,
            project_id=project_id if project_id else None,
            storage_metadata=original_asset.storage_metadata,
            **entity_id_fields,
        )
        storage.copy_object(original_asset.asset, destination_key)
        # Update the is_uploaded field for all newly created assets
        FileAsset.objects.filter(id=duplicated_asset.id).update(is_uploaded=True)

        return Response({"asset_id": str(duplicated_asset.id)}, status=status.HTTP_200_OK)


class WorkspaceAssetDownloadEndpoint(BaseAPIView):
    """Endpoint to generate a download link for an asset with content-disposition=attachment."""

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER, ROLE.GUEST], level="WORKSPACE")
    def get(self, request, slug, asset_id):
        try:
            asset = FileAsset.objects.get(
                id=asset_id,
                workspace__slug=slug,
                is_uploaded=True,
            )
        except FileAsset.DoesNotExist:
            return Response(
                {"error": "The requested asset could not be found."},
                status=status.HTTP_404_NOT_FOUND,
            )

        if response := proxy_page_asset(request, asset, inline=request.query_params.get("disposition") == "inline"):
            return response
        # A project-bound asset requires active membership of its project.
        if not asset.is_project_accessible_to(request.user):
            return Response(
                {"error": "You don't have access to this asset."},
                status=status.HTTP_403_FORBIDDEN,
            )

        storage = S3Storage(request=request)
        signed_url = storage.generate_presigned_url(
            object_name=asset.asset.name,
            disposition="attachment",
            filename=asset.attributes.get("name", uuid.uuid4().hex),
        )

        return HttpResponseRedirect(signed_url)


class ProjectAssetDownloadEndpoint(BaseAPIView):
    """Endpoint to generate a download link for an asset with content-disposition=attachment."""

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER, ROLE.GUEST], level="PROJECT")
    def get(self, request, slug, project_id, asset_id):
        try:
            asset = FileAsset.objects.get(
                id=asset_id,
                workspace__slug=slug,
                project_id=project_id,
                is_uploaded=True,
            )
        except FileAsset.DoesNotExist:
            return Response(
                {"error": "The requested asset could not be found."},
                status=status.HTTP_404_NOT_FOUND,
            )

        if response := proxy_page_asset(request, asset, inline=request.query_params.get("disposition") == "inline"):
            return response
        # A restricted guest only reaches the assets of issues they created.
        if not asset.is_project_accessible_to(request.user):
            return Response(
                {"error": "You don't have access to this asset."},
                status=status.HTTP_403_FORBIDDEN,
            )

        storage = S3Storage(request=request)
        signed_url = storage.generate_presigned_url(
            object_name=asset.asset.name,
            disposition="attachment",
            filename=asset.attributes.get("name", uuid.uuid4().hex),
        )

        return HttpResponseRedirect(signed_url)
