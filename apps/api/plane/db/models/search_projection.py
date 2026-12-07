# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import uuid

from django.db import models
from django.db.models import Q

from plane.db.mixins import TimeAuditModel

SEARCH_PROJECTION_VERSION = 1


class SearchProjectionEntityType(models.TextChoices):
    PAGE = "page", "Page"
    ISSUE = "issue", "Issue"
    ISSUE_COMMENT = "issue_comment", "Issue comment"


class SearchTextProjection(TimeAuditModel):
    """Viewer-independent safe plain-text projection for Page, Issue, and IssueComment HTML."""

    id = models.UUIDField(default=uuid.uuid4, unique=True, editable=False, db_index=True, primary_key=True)
    workspace = models.ForeignKey(
        "db.Workspace",
        on_delete=models.CASCADE,
        related_name="search_text_projections",
    )
    entity_type = models.CharField(max_length=16, choices=SearchProjectionEntityType.choices)
    page = models.OneToOneField(
        "db.Page",
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="search_projection",
    )
    issue = models.OneToOneField(
        "db.Issue",
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="search_projection",
    )
    issue_comment = models.OneToOneField(
        "db.IssueComment",
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="search_projection",
    )
    safe_text = models.TextField(blank=True, default="")
    projection_version = models.PositiveSmallIntegerField(default=SEARCH_PROJECTION_VERSION)
    source_sha256 = models.CharField(max_length=64)

    class Meta:
        db_table = "search_text_projections"
        ordering = ("-updated_at", "-id")
        constraints = [
            models.CheckConstraint(
                condition=(
                    Q(
                        entity_type=SearchProjectionEntityType.PAGE,
                        page__isnull=False,
                        issue__isnull=True,
                        issue_comment__isnull=True,
                    )
                    | Q(
                        entity_type=SearchProjectionEntityType.ISSUE,
                        issue__isnull=False,
                        page__isnull=True,
                        issue_comment__isnull=True,
                    )
                    | Q(
                        entity_type=SearchProjectionEntityType.ISSUE_COMMENT,
                        issue_comment__isnull=False,
                        page__isnull=True,
                        issue__isnull=True,
                    )
                ),
                name="search_projection_single_target",
            ),
            models.CheckConstraint(
                condition=Q(projection_version__gte=1),
                name="search_projection_positive_version",
            ),
        ]
        indexes = [
            models.Index(
                fields=["workspace", "entity_type", "projection_version"],
                name="search_proj_ws_type_ver_idx",
            ),
            models.Index(
                fields=["entity_type", "projection_version", "source_sha256"],
                name="search_proj_fingerprint_idx",
            ),
        ]

    def __str__(self):
        target = self.page_id or self.issue_id or self.issue_comment_id
        return f"SearchTextProjection <{self.entity_type}:{target}>"
