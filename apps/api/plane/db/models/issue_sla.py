# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.db import models

from .project import ProjectBaseModel


class SLAStatus(models.TextChoices):
    NOT_APPLICABLE = "not_applicable", "Not applicable"
    PENDING = "pending", "Pending"
    MET = "met", "Met"
    BREACHED = "breached", "Breached"
    CANCELLED = "cancelled", "Cancelled"


class ProjectSLAPolicy(ProjectBaseModel):
    enabled = models.BooleanField(default=False)
    targets = models.JSONField(default=dict)
    revision = models.PositiveIntegerField(default=1)

    class Meta:
        db_table = "project_sla_policies"
        constraints = [
            models.UniqueConstraint(
                fields=("project",), condition=models.Q(deleted_at__isnull=True), name="project_sla_one_policy"
            )
        ]


class IssueSLA(ProjectBaseModel):
    issue = models.OneToOneField("db.Issue", on_delete=models.CASCADE, related_name="sla_record")
    policy_revision = models.PositiveIntegerField()
    initial_priority = models.CharField(max_length=30)
    started_at = models.DateTimeField()
    stopped_at = models.DateTimeField(null=True)
    stop_reason = models.CharField(max_length=16, blank=True, default="")
    response_due_at = models.DateTimeField(null=True)
    resolution_due_at = models.DateTimeField(null=True)
    responded_at = models.DateTimeField(null=True)
    resolved_at = models.DateTimeField(null=True)
    response_status = models.CharField(max_length=14, choices=SLAStatus.choices)
    resolution_status = models.CharField(max_length=14, choices=SLAStatus.choices)
    response_breached_at = models.DateTimeField(null=True)
    resolution_breached_at = models.DateTimeField(null=True)

    class Meta:
        db_table = "issue_slas"
        indexes = [
            models.Index(
                fields=("response_due_at", "id"),
                condition=models.Q(
                    response_status=SLAStatus.PENDING,
                    deleted_at__isnull=True,
                ),
                name="issue_sla_pending_response",
            ),
            models.Index(
                fields=("resolution_due_at", "id"),
                condition=models.Q(
                    resolution_status=SLAStatus.PENDING,
                    deleted_at__isnull=True,
                ),
                name="issue_sla_pending_resolution",
            ),
        ]
