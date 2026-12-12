# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

# Python imports
from uuid import uuid4

# Django import
from django.conf import settings
from django.core.exceptions import ValidationError
from django.db import models

# Module import
from plane.utils.path_validator import sanitize_filename

from .base import BaseModel
from .project import ROLE, ProjectMember
from .workspace import WorkspaceMember


def get_upload_path(instance, filename):
    filename = sanitize_filename(filename) or uuid4().hex
    if instance.workspace_id is not None:
        return f"{instance.workspace.id}/{uuid4().hex}-{filename}"
    return f"user-{uuid4().hex}-{filename}"


def file_size(value):
    if value.size > settings.FILE_SIZE_LIMIT:
        raise ValidationError("File too large. Size should not exceed 5 MB.")


class FileAsset(BaseModel):
    """
    A file asset.
    """

    class EntityTypeContext(models.TextChoices):
        ISSUE_ATTACHMENT = "ISSUE_ATTACHMENT"
        ISSUE_DESCRIPTION = "ISSUE_DESCRIPTION"
        COMMENT_DESCRIPTION = "COMMENT_DESCRIPTION"
        PAGE_DESCRIPTION = "PAGE_DESCRIPTION"
        USER_COVER = "USER_COVER"
        USER_AVATAR = "USER_AVATAR"
        WORKSPACE_LOGO = "WORKSPACE_LOGO"
        PROJECT_COVER = "PROJECT_COVER"
        DRAFT_ISSUE_ATTACHMENT = "DRAFT_ISSUE_ATTACHMENT"
        DRAFT_ISSUE_DESCRIPTION = "DRAFT_ISSUE_DESCRIPTION"

    attributes = models.JSONField(default=dict)
    asset = models.FileField(upload_to=get_upload_path, max_length=800)
    user = models.ForeignKey("db.User", on_delete=models.CASCADE, null=True, related_name="assets")
    workspace = models.ForeignKey("db.Workspace", on_delete=models.CASCADE, null=True, related_name="assets")
    draft_issue = models.ForeignKey("db.DraftIssue", on_delete=models.CASCADE, null=True, related_name="assets")
    project = models.ForeignKey("db.Project", on_delete=models.CASCADE, null=True, related_name="assets")
    issue = models.ForeignKey("db.Issue", on_delete=models.CASCADE, null=True, related_name="assets")
    comment = models.ForeignKey("db.IssueComment", on_delete=models.CASCADE, null=True, related_name="assets")
    page = models.ForeignKey("db.Page", on_delete=models.CASCADE, null=True, related_name="assets")
    entity_type = models.CharField(max_length=255, null=True, blank=True)
    entity_identifier = models.CharField(max_length=255, null=True, blank=True)
    is_deleted = models.BooleanField(default=False)
    is_archived = models.BooleanField(default=False)
    external_id = models.CharField(max_length=255, null=True, blank=True)
    external_source = models.CharField(max_length=255, null=True, blank=True)
    size = models.FloatField(default=0)
    is_uploaded = models.BooleanField(default=False)
    storage_metadata = models.JSONField(default=dict, null=True, blank=True)

    class Meta:
        verbose_name = "File Asset"
        verbose_name_plural = "File Assets"
        db_table = "file_assets"
        ordering = ("-created_at",)
        indexes = [
            models.Index(fields=["entity_type"], name="asset_entity_type_idx"),
            models.Index(fields=["entity_identifier"], name="asset_entity_identifier_idx"),
            models.Index(fields=["entity_type", "entity_identifier"], name="asset_entity_idx"),
            models.Index(fields=["asset"], name="asset_asset_idx"),
        ]

    def __str__(self):
        return str(self.asset)

    @property
    def asset_url(self):
        if (
            self.entity_type == self.EntityTypeContext.WORKSPACE_LOGO
            or self.entity_type == self.EntityTypeContext.USER_AVATAR
            or self.entity_type == self.EntityTypeContext.USER_COVER
            or self.entity_type == self.EntityTypeContext.PROJECT_COVER
        ):
            return f"/api/assets/v2/static/{self.id}/"

        if self.entity_type == self.EntityTypeContext.ISSUE_ATTACHMENT:
            return f"/api/assets/v2/workspaces/{self.workspace.slug}/projects/{self.project_id}/issues/{self.issue_id}/attachments/{self.id}/"  # noqa: E501

        if self.entity_type in [
            self.EntityTypeContext.ISSUE_DESCRIPTION,
            self.EntityTypeContext.COMMENT_DESCRIPTION,
            self.EntityTypeContext.PAGE_DESCRIPTION,
            self.EntityTypeContext.DRAFT_ISSUE_DESCRIPTION,
        ]:
            return f"/api/assets/v2/workspaces/{self.workspace.slug}/projects/{self.project_id}/{self.id}/"

        return None

    @property
    def has_invalid_brand_binding(self):
        """Legacy branding rows must never expose or mutate content-bound assets."""
        return self.entity_type in (
            self.EntityTypeContext.USER_AVATAR,
            self.EntityTypeContext.USER_COVER,
            self.EntityTypeContext.WORKSPACE_LOGO,
            self.EntityTypeContext.PROJECT_COVER,
        ) and any(value is not None for value in (self.draft_issue_id, self.issue_id, self.comment_id, self.page_id))

    def is_project_accessible_to(self, user):
        """Authorize reads using active workspace and owning-project memberships.

        Workspace Guest caps stale project roles. Restricted guests only read their
        own issues' assets/comments and project covers; page assets use page ACLs.
        Unbound page/draft uploads are private to active member uploaders, while
        legacy project-level orphans never become workspace-public assets.
        """
        if self.has_invalid_brand_binding:
            return False
        if self.entity_type in (self.EntityTypeContext.USER_AVATAR, self.EntityTypeContext.USER_COVER):
            return self.user_id == user.id and (
                self.workspace_id is None
                or WorkspaceMember.objects.filter(member=user, workspace_id=self.workspace_id, is_active=True).exists()
            )
        workspace_role = (
            WorkspaceMember.objects.filter(member=user, workspace_id=self.workspace_id, is_active=True)
            .values_list("role", flat=True)
            .first()
        )
        if workspace_role is None:
            return False
        draft_asset = self.draft_issue_id is not None or self.entity_type in (
            self.EntityTypeContext.DRAFT_ISSUE_ATTACHMENT,
            self.EntityTypeContext.DRAFT_ISSUE_DESCRIPTION,
        )
        if self.entity_type == self.EntityTypeContext.PROJECT_COVER and self.project_id is None:
            return (
                self.created_by_id == user.id
                and workspace_role in (ROLE.ADMIN.value, ROLE.MEMBER.value)
                and not any((self.issue_id, self.comment_id, self.page_id, self.draft_issue_id, self.user_id))
            )
        if self.page_id and not draft_asset:
            from plane.utils.page_policy import accessible_pages

            return (
                self.workspace_id is not None
                and accessible_pages(
                    user,
                    workspace_id=self.workspace_id,
                    project_id=self.project_id,
                    effective_guest=workspace_role == ROLE.GUEST.value,
                )
                .filter(pk=self.page_id)
                .exists()
            )
        # One query: the owning entity's project and, for a guest, the issue's creator.
        # Joins rather than Issue.objects, so archived and draft issues still resolve.
        owner = (
            FileAsset.all_objects.filter(pk=self.pk)
            .values(
                "issue__project_id",
                "issue__created_by_id",
                "comment__project_id",
                "comment__issue_id",
                "comment__issue__created_by_id",
                "draft_issue__project_id",
            )
            .first()
        ) or {}
        if self.draft_issue_id:
            draft_project_id = owner.get("draft_issue__project_id")
            if draft_project_id is None or (self.project_id and self.project_id != draft_project_id):
                return False
        entity_projects = {
            owner[key]
            for key in ("issue__project_id", "comment__project_id", "draft_issue__project_id")
            if owner.get(key) is not None
        }
        if len(entity_projects) > 1 or (self.project_id and entity_projects and self.project_id not in entity_projects):
            return False
        project_id = self.project_id or next(iter(entity_projects), None)
        private_draft = draft_asset or self.entity_type == self.EntityTypeContext.PAGE_DESCRIPTION
        if project_id is None:
            if draft_asset:
                return False
            if private_draft:
                return self.created_by_id == user.id and workspace_role in (ROLE.ADMIN.value, ROLE.MEMBER.value)
            return self.entity_type == self.EntityTypeContext.WORKSPACE_LOGO
        # Scope the membership to the asset's workspace as well as its project.
        membership = (
            ProjectMember.objects.filter(
                member=user,
                workspace_id=self.workspace_id,
                project_id=project_id,
                is_active=True,
            )
            .values("role", "project__guest_view_all_features")
            .first()
        )
        if membership is None:
            return False
        role = ROLE.GUEST.value if workspace_role == ROLE.GUEST.value else membership["role"]
        if private_draft:
            return self.created_by_id == user.id and role in (ROLE.ADMIN.value, ROLE.MEMBER.value)
        if role != ROLE.GUEST.value or membership["project__guest_view_all_features"]:
            return True

        if self.issue_id:
            return owner.get("issue__created_by_id") == user.id
        if self.comment_id:
            return owner.get("comment__issue__created_by_id") == user.id
        # No issue bound: only the project cover is project-level, pages and the rest are not for restricted guests.
        return self.entity_type == self.EntityTypeContext.PROJECT_COVER
