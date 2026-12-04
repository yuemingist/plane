# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.db import models
from django.db.models import Q

from .base import BaseModel


class PageWorkItemLink(BaseModel):
    workspace = models.ForeignKey("db.Workspace", on_delete=models.CASCADE)
    page = models.ForeignKey("db.Page", on_delete=models.CASCADE)
    issue = models.ForeignKey("db.Issue", on_delete=models.CASCADE)
    source = models.CharField(max_length=9, choices=[("manual", "Manual"), ("selection", "Selection")])

    class Meta:
        constraints = [
            models.UniqueConstraint(
                fields=("page", "issue", "source"), condition=Q(deleted_at__isnull=True), name="page_issue_source_live"
            ),
            models.CheckConstraint(condition=Q(source__in=("manual", "selection")), name="page_issue_source_valid"),
        ]
        indexes = [
            models.Index(fields=("issue", "page"), condition=Q(deleted_at__isnull=True), name="issue_page_live_idx")
        ]


class PageEmbedRef(BaseModel):
    workspace = models.ForeignKey("db.Workspace", on_delete=models.CASCADE)
    source_page = models.ForeignKey("db.Page", on_delete=models.CASCADE, related_name="registered_embed_refs")
    kind = models.CharField(max_length=5, choices=[("issue", "Issue"), ("page", "Page")])
    target_issue = models.ForeignKey("db.Issue", null=True, on_delete=models.CASCADE)
    target_page = models.ForeignKey("db.Page", null=True, on_delete=models.CASCADE, related_name="incoming_embed_refs")
    expires_at = models.DateTimeField(db_index=True)
    first_revision = models.PositiveBigIntegerField(null=True)
    active_revision = models.PositiveBigIntegerField(null=True)

    class Meta:
        constraints = [
            models.CheckConstraint(
                condition=(
                    Q(kind="issue", target_issue__isnull=False, target_page__isnull=True)
                    | Q(kind="page", target_page__isnull=False, target_issue__isnull=True)
                ),
                name="page_embed_target_xor",
            ),
            models.CheckConstraint(
                condition=Q(active_revision__isnull=True)
                | Q(active_revision__gte=models.F("first_revision"), first_revision__isnull=False),
                name="page_embed_active_revision_valid",
            ),
        ]
        indexes = [
            models.Index(
                fields=("target_issue", "source_page"),
                name="issue_page_embed_live_idx",
                condition=Q(active_revision__isnull=False, deleted_at__isnull=True),
            ),
            models.Index(
                fields=("source_page", "active_revision"),
                name="page_embed_revision_live_idx",
                condition=Q(active_revision__isnull=False, deleted_at__isnull=True),
            ),
        ]


class LinkCreationRequest(BaseModel):
    page = models.ForeignKey("db.Page", on_delete=models.CASCADE)
    actor = models.ForeignKey("db.User", on_delete=models.CASCADE)
    key = models.CharField(max_length=128)
    fingerprint = models.CharField(max_length=64)
    # An issue that is later hard deleted must not release an idempotency key.
    issue = models.ForeignKey("db.Issue", null=True, on_delete=models.SET_NULL)
    ref = models.ForeignKey(PageEmbedRef, null=True, on_delete=models.SET_NULL)

    class Meta:
        constraints = [models.UniqueConstraint(fields=("page", "actor", "key"), name="page_selection_request_key")]
