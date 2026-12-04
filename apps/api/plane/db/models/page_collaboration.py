# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import uuid

from django.db import models
from django.db.models import Q

from .base import BaseModel


class PageAccessFence(models.Model):
    workspace = models.OneToOneField("db.Workspace", primary_key=True, on_delete=models.CASCADE)
    epoch = models.PositiveBigIntegerField(default=1)
    pending_operation = models.UUIDField(null=True)
    # Provisioned only after every Live process and legacy ingress are upgraded.
    protocol_enabled = models.BooleanField(default=False)
    restricted_enabled = models.BooleanField(default=False)
    schema_v2_write_enabled = models.BooleanField(default=False)

    class Meta:
        constraints = [
            models.CheckConstraint(
                condition=Q(restricted_enabled=False) | Q(protocol_enabled=True),
                name="page_restricted_requires_live_v2",
            ),
            models.CheckConstraint(
                condition=Q(schema_v2_write_enabled=False) | Q(protocol_enabled=True),
                name="page_schema_v2_requires_live_v2",
            ),
        ]


class PageAccessChange(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    workspace = models.ForeignKey("db.Workspace", on_delete=models.CASCADE)
    initiated_by = models.ForeignKey("db.User", on_delete=models.SET_NULL, null=True)
    epoch = models.PositiveBigIntegerField()
    kind = models.CharField(max_length=32)
    intent = models.JSONField()
    expected_boot_ids = models.JSONField()
    created_at = models.DateTimeField(auto_now_add=True)
    applied_at = models.DateTimeField(null=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["workspace"], condition=Q(applied_at__isnull=True), name="page_access_one_pending"
            )
        ]


class LiveNodeRegistration(models.Model):
    boot_id = models.UUIDField(primary_key=True)
    deployment = models.CharField(max_length=64, db_index=True)
    registered_at = models.DateTimeField(auto_now_add=True)
    retired_at = models.DateTimeField(null=True)
    schema_version = models.PositiveSmallIntegerField(default=1)


class PageAccessAck(models.Model):
    operation = models.ForeignKey(PageAccessChange, on_delete=models.CASCADE)
    node = models.ForeignKey(LiveNodeRegistration, on_delete=models.PROTECT)
    closed_count = models.PositiveIntegerField()
    ack_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["operation", "node"], name="page_access_ack_boot")]


class PageContentCommit(models.Model):
    page = models.ForeignKey("db.Page", on_delete=models.CASCADE)
    actor = models.ForeignKey("db.User", on_delete=models.SET_NULL, null=True)
    revision = models.PositiveBigIntegerField()
    epoch = models.PositiveBigIntegerField()
    update_id = models.UUIDField()
    fingerprint = models.CharField(max_length=64)
    changed_blocks = models.JSONField(null=True)
    committed_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["page", "revision"], name="page_commit_revision"),
            models.UniqueConstraint(fields=["page", "actor", "update_id"], name="page_commit_actor_update"),
        ]


class PageLiveTicket(models.Model):
    digest = models.CharField(primary_key=True, max_length=64)
    page = models.ForeignKey("db.Page", on_delete=models.CASCADE)
    session = models.ForeignKey("db.Session", on_delete=models.CASCADE)
    actor = models.ForeignKey("db.User", on_delete=models.CASCADE)
    epoch = models.PositiveBigIntegerField()
    schema_version = models.PositiveSmallIntegerField(default=1)
    expires_at = models.DateTimeField(db_index=True)


class PageLiveSession(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    page = models.ForeignKey("db.Page", on_delete=models.CASCADE)
    project = models.ForeignKey("db.Project", on_delete=models.CASCADE)
    session = models.ForeignKey("db.Session", on_delete=models.CASCADE)
    node = models.ForeignKey(LiveNodeRegistration, on_delete=models.CASCADE)
    actor = models.ForeignKey("db.User", on_delete=models.CASCADE)
    epoch = models.PositiveBigIntegerField()
    mode = models.CharField(max_length=6)
    schema_version = models.PositiveSmallIntegerField(default=1)
    expires_at = models.DateTimeField(db_index=True)


class PageACLRole(models.TextChoices):
    VIEWER = "viewer", "Viewer"
    EDITOR = "editor", "Editor"


class PageCollectionMember(BaseModel):
    collection = models.ForeignKey("db.PageCollection", on_delete=models.CASCADE)
    project_member = models.ForeignKey("db.ProjectMember", on_delete=models.CASCADE)
    role = models.CharField(max_length=6, choices=PageACLRole)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["collection", "project_member"],
                condition=Q(deleted_at__isnull=True),
                name="page_collection_active_grant",
            )
        ]


class PageShareMember(BaseModel):
    page = models.ForeignKey("db.Page", on_delete=models.CASCADE)
    project_member = models.ForeignKey("db.ProjectMember", on_delete=models.CASCADE)
    role = models.CharField(max_length=6, choices=PageACLRole)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["page", "project_member"], condition=Q(deleted_at__isnull=True), name="page_share_active_grant"
            )
        ]


class WikiPageLabel(BaseModel):
    workspace = models.ForeignKey("db.Workspace", on_delete=models.CASCADE)
    name = models.CharField(max_length=100)
    normalized_name = models.CharField(max_length=300)
    color = models.CharField(max_length=7)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["workspace", "normalized_name"],
                condition=Q(deleted_at__isnull=True),
                name="wiki_page_label_active_name",
            )
        ]


class WikiPageLabelAssignment(BaseModel):
    page = models.ForeignKey("db.Page", on_delete=models.CASCADE, related_name="wiki_label_assignments")
    label = models.ForeignKey(WikiPageLabel, on_delete=models.CASCADE)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["page", "label"], condition=Q(deleted_at__isnull=True), name="wiki_page_label_active_assignment"
            )
        ]
        indexes = [models.Index(fields=["label", "page"], name="wiki_label_page_idx")]


class PageCommentThread(BaseModel):
    page = models.ForeignKey("db.Page", on_delete=models.CASCADE)
    kind = models.CharField(max_length=6, choices=[("page", "Page"), ("inline", "Inline")])
    anchor_id = models.UUIDField(null=True, unique=True)
    anchor = models.JSONField(null=True)
    state_revision = models.PositiveBigIntegerField(default=1)
    resolved_by = models.ForeignKey(
        "db.User", on_delete=models.SET_NULL, null=True, related_name="resolved_page_threads"
    )
    resolved_at = models.DateTimeField(null=True)
    last_comment_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        indexes = [
            models.Index(fields=["page", "resolved_at", "-last_comment_at", "-id"], name="page_comment_threads_idx")
        ]


class PageComment(BaseModel):
    thread = models.ForeignKey(PageCommentThread, on_delete=models.CASCADE)
    body = models.TextField()
    tombstoned_at = models.DateTimeField(null=True)

    class Meta:
        indexes = [models.Index(fields=["thread", "created_at", "id"], name="page_comments_thread_idx")]
