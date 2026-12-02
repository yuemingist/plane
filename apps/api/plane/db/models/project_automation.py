# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.db import models
from django.db.models import Q

from .base import BaseModel
from .issue import Issue
from .project import ProjectBaseModel


class AutomationAction(models.TextChoices):
    SET_PROPERTY = "set_property", "Set property"
    ADD_LABEL = "add_label", "Add label"
    NOTIFY_ASSIGNEES = "notify_assignees", "Notify assignees"


class AutomationTrigger(models.TextChoices):
    STATE_CHANGED = "state_changed", "State changed"
    ISSUE_CREATED = "issue_created", "Work item created"
    ASSIGNEE_CHANGED = "assignee_changed", "Assignee changed"
    COMMENT_CREATED = "comment_created", "Comment created"


class ProjectAutomationRule(ProjectBaseModel):
    name = models.CharField(max_length=255)
    enabled = models.BooleanField(default=True)
    trigger_type = models.CharField(
        max_length=20, choices=AutomationTrigger.choices, default=AutomationTrigger.STATE_CHANGED
    )
    trigger_state = models.ForeignKey(
        "db.State", on_delete=models.CASCADE, null=True, blank=True, related_name="automation_rules"
    )
    condition_issue_type = models.ForeignKey(
        "db.IssueType", on_delete=models.CASCADE, null=True, blank=True, related_name="automation_rules"
    )
    condition_priority = models.CharField(max_length=30, choices=Issue.PRIORITY_CHOICES, null=True, blank=True)
    actions = models.JSONField(default=list)

    class Meta:
        db_table = "project_automation_rules"
        ordering = ("-created_at", "-id")
        indexes = [
            models.Index(
                fields=["project", "trigger_type", "trigger_state"],
                condition=Q(enabled=True, deleted_at__isnull=True),
                name="automation_rule_event_idx",
            )
        ]
        constraints = [
            models.CheckConstraint(
                condition=Q(trigger_type=AutomationTrigger.STATE_CHANGED, trigger_state__isnull=False)
                | Q(
                    trigger_type__in=(
                        AutomationTrigger.ISSUE_CREATED,
                        AutomationTrigger.ASSIGNEE_CHANGED,
                        AutomationTrigger.COMMENT_CREATED,
                    ),
                    trigger_state__isnull=True,
                ),
                name="automation_rule_trigger_scope",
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
    trigger_type = models.CharField(
        max_length=20, choices=AutomationTrigger.choices, default=AutomationTrigger.STATE_CHANGED
    )
    created_assignee_ids = models.JSONField(null=True, blank=True)
    event_comment_id = models.UUIDField(null=True, blank=True)
    status = models.CharField(max_length=16, choices=AutomationRunStatus.choices, default=AutomationRunStatus.PENDING)
    actions_applied = models.JSONField(default=list)
    failure_reason = models.CharField(max_length=255, blank=True, default="")
    finished_at = models.DateTimeField(null=True, blank=True)
    duration_ms = models.PositiveIntegerField(null=True, blank=True)

    class Meta:
        db_table = "automation_runs"
        ordering = ("-created_at", "-id")
        constraints = [
            models.UniqueConstraint(
                fields=["rule", "issue"],
                condition=Q(status=AutomationRunStatus.PENDING, deleted_at__isnull=True)
                & ~Q(trigger_type=AutomationTrigger.COMMENT_CREATED),
                name="automation_run_one_pending",
            ),
            models.UniqueConstraint(
                fields=["rule", "issue"],
                condition=Q(trigger_type=AutomationTrigger.ISSUE_CREATED),
                name="automation_run_one_created",
            ),
            models.CheckConstraint(
                condition=Q(trigger_type=AutomationTrigger.COMMENT_CREATED, event_comment_id__isnull=False)
                | (~Q(trigger_type=AutomationTrigger.COMMENT_CREATED) & Q(event_comment_id__isnull=True)),
                name="automation_run_comment_scope",
            ),
            models.UniqueConstraint(
                fields=["rule", "event_comment_id"],
                condition=Q(trigger_type=AutomationTrigger.COMMENT_CREATED),
                name="automation_run_one_comment",
            ),
        ]
        indexes = [
            models.Index(fields=["rule", "-created_at", "-id"], name="automation_run_rule_recent_idx"),
            models.Index(
                fields=["created_at"],
                condition=Q(status=AutomationRunStatus.PENDING, deleted_at__isnull=True),
                name="automation_run_pending_idx",
            ),
        ]
