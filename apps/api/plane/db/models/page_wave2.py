# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import uuid

from django.db import models
from django.db.models import Q

from .base import BaseModel


class PageVersionCheckpoint(models.Model):
    page = models.ForeignKey("db.Page", on_delete=models.CASCADE)
    actor = models.ForeignKey("db.User", on_delete=models.SET_NULL, null=True)
    revision = models.PositiveBigIntegerField()
    closes_at = models.DateTimeField(db_index=True)
    saved_at = models.DateTimeField()
    schema_version = models.PositiveSmallIntegerField()
    title = models.TextField()
    document_json = models.JSONField()
    document_html = models.TextField()
    document_binary = models.BinaryField()

    class Meta:
        constraints = [models.UniqueConstraint(fields=["page", "closes_at"], name="page_snapshot_window")]


class PageSubscription(BaseModel):
    page = models.ForeignKey("db.Page", on_delete=models.CASCADE)
    workspace = models.ForeignKey("db.Workspace", on_delete=models.CASCADE)
    user = models.ForeignKey("db.User", on_delete=models.CASCADE)

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=["page", "user"], condition=Q(deleted_at__isnull=True), name="active_page_subscription"
            )
        ]
        indexes = [models.Index(fields=["workspace", "user", "page"], name="page_subscription_actor_idx")]


class PageEventOutbox(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    page = models.ForeignKey("db.Page", on_delete=models.CASCADE)
    workspace = models.ForeignKey("db.Workspace", on_delete=models.CASCADE)
    actor = models.ForeignKey("db.User", on_delete=models.SET_NULL, null=True, related_name="page_outbox_actor")
    recipient = models.ForeignKey("db.User", on_delete=models.SET_NULL, null=True, related_name="page_outbox_recipient")
    kind = models.CharField(max_length=32)
    source = models.CharField(max_length=80)
    occurred_at = models.DateTimeField()
    window_end = models.DateTimeField()
    processed_at = models.DateTimeField(null=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["page", "kind", "source"], name="page_outbox_source_once")]
        indexes = [
            models.Index(
                fields=["window_end", "page", "kind"],
                condition=Q(processed_at__isnull=True),
                name="page_outbox_due_idx",
            )
        ]


class PageNoticeBucket(models.Model):
    page = models.ForeignKey("db.Page", on_delete=models.CASCADE)
    receiver = models.ForeignKey("db.User", on_delete=models.CASCADE)
    kind = models.CharField(max_length=32)
    window_end = models.DateTimeField()
    notification = models.OneToOneField("db.Notification", on_delete=models.CASCADE)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["page", "receiver", "kind", "window_end"], name="page_notice_bucket_once")
        ]
        indexes = [models.Index(fields=["page", "receiver", "window_end"], name="page_notice_hour_idx")]


class PageNoticeDelivery(models.Model):
    event = models.ForeignKey(PageEventOutbox, on_delete=models.CASCADE)
    receiver = models.ForeignKey("db.User", on_delete=models.CASCADE)

    class Meta:
        constraints = [models.UniqueConstraint(fields=["event", "receiver"], name="page_notice_delivery_once")]


class PageExportJob(BaseModel):
    workspace = models.ForeignKey("db.Workspace", on_delete=models.CASCADE)
    requester = models.ForeignKey("db.User", on_delete=models.CASCADE)
    roots = models.JSONField()
    include_children = models.BooleanField(default=False)
    no_assets = models.BooleanField(default=True)
    format = models.CharField(max_length=8, choices=[("markdown", "Markdown"), ("html", "HTML"), ("pdf", "PDF")])
    status = models.CharField(
        max_length=10,
        default="queued",
        choices=[(s, s) for s in ("queued", "processing", "completed", "failed", "expired")],
    )
    artifact_key = models.CharField(max_length=255, blank=True)
    expires_at = models.DateTimeField(null=True)
    failure_code = models.CharField(max_length=60, blank=True)
    request_key = models.CharField(max_length=64)
    payload_hash = models.CharField(max_length=64)
    manifest = models.JSONField(default=dict)
    started_at = models.DateTimeField(null=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["workspace", "requester", "request_key"], name="page_export_request_once")
        ]
        indexes = [
            models.Index(fields=["workspace", "requester", "-created_at", "id"], name="page_export_owner_idx"),
            models.Index(fields=["status", "expires_at"], name="page_export_expiry_idx"),
        ]
