# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.db import models
from django.db.models import Q

from .base import BaseModel
from .project import ProjectBaseModel


class AutomationAction(models.TextChoices):
    SET_PROPERTY = "set_property", "Set property"
    ADD_LABEL = "add_label", "Add label"
    NOTIFY_ASSIGNEES = "notify_assignees", "Notify assignees"


class ProjectAutomationRule(ProjectBaseModel):
    name = models.CharField(max_length=255)
    enabled = models.BooleanField(default=True)
    trigger_state = models.ForeignKey("db.State", on_delete=models.CASCADE, related_name="automation_rules")
    condition_issue_type = models.ForeignKey(
        "db.IssueType", on_delete=models.CASCADE, null=True, blank=True, related_name="automation_rules"
    )
    actions = models.JSONField(default=list)

    class Meta:
        db_table = "project_automation_rules"
        ordering = ("-created_at", "-id")
        indexes = [
            models.Index(
                fields=["project", "trigger_state"],
                condition=Q(enabled=True, deleted_at__isnull=True),
                name="automation_rule_trigger_idx",
            )
        ]


class AutomationRunStatus(models.TextChoices):
    PENDING = "pending", "Pending"
    SUCCEEDED = "succeeded", "Succeeded"
    FAILED = "failed", "Failed"
    SKIPPED = "skipped", "Skipped"


class AutomationRun(BaseModel):
    rule = models.ForeignKey(ProjectAutomationRule, on_delete=models.CASCADE, related_name="runs")
    issue = models.ForeignKey("db.Issue", on_delete=models.CASCADE, related_name="automation_runs")
    issue_name = models.CharField(max_length=255)
    rule_updated_at = models.DateTimeField()
    status = models.CharField(max_length=16, choices=AutomationRunStatus.choices, default=AutomationRunStatus.PENDING)
    actions_applied = models.JSONField(default=list)
    failure_reason = models.CharField(max_length=255, blank=True, default="")
    finished_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "automation_runs"
        ordering = ("-created_at", "-id")
        constraints = [
            models.UniqueConstraint(
                fields=["rule", "issue"],
                condition=Q(status=AutomationRunStatus.PENDING, deleted_at__isnull=True),
                name="automation_run_one_pending",
            )
        ]
        indexes = [
            models.Index(fields=["rule", "-created_at", "-id"], name="automation_run_rule_recent_idx"),
            models.Index(
                fields=["created_at"],
                condition=Q(status=AutomationRunStatus.PENDING, deleted_at__isnull=True),
                name="automation_run_pending_idx",
            ),
        ]
