# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import uuid

from django.conf import settings
from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models
from django.db.models import Q

from plane.db.mixins import TimeAuditModel

from .base import BaseModel


class ReminderKind(models.TextChoices):
    DUE_SOON = "due_soon", "Due soon"
    DUE_TODAY = "due_today", "Due today"
    OVERDUE = "overdue", "Overdue"


class ReminderChannel(models.TextChoices):
    IN_APP = "in_app", "In-app"
    EMAIL = "email", "Email"


class ReminderDeliveryStatus(models.TextChoices):
    PENDING = "pending", "Pending"
    PROCESSING = "processing", "Processing"
    SENT = "sent", "Sent"
    FAILED = "failed", "Failed"
    UNKNOWN = "unknown", "Unknown"
    CANCELLED = "cancelled", "Cancelled"
    DEAD_LETTER = "dead_letter", "Dead letter"


class ProjectDueDateReminderSetting(BaseModel):
    workspace = models.ForeignKey(
        "db.Workspace",
        on_delete=models.CASCADE,
        related_name="due_date_reminder_settings",
    )
    project = models.OneToOneField(
        "db.Project",
        on_delete=models.CASCADE,
        related_name="due_date_reminder_setting",
    )
    enabled = models.BooleanField(default=False)
    lead_days = models.PositiveSmallIntegerField(
        default=1,
        validators=[MinValueValidator(1), MaxValueValidator(7)],
    )
    in_app_enabled = models.BooleanField(default=True)
    email_enabled = models.BooleanField(default=False)

    class Meta:
        db_table = "project_due_date_reminder_settings"
        ordering = ("-created_at",)
        constraints = [
            models.CheckConstraint(
                condition=Q(lead_days__gte=1, lead_days__lte=7),
                name="due_date_reminder_lead_days_range",
            ),
        ]

    def save(self, *args, **kwargs):
        if self.project_id and not self.workspace_id:
            self.workspace_id = self.project.workspace_id
        super().save(*args, **kwargs)

    def __str__(self):
        return f"DueDateReminderSetting <{self.project_id}>"


class DueDateReminderDelivery(TimeAuditModel):
    id = models.UUIDField(default=uuid.uuid4, unique=True, editable=False, db_index=True, primary_key=True)
    workspace = models.ForeignKey(
        "db.Workspace",
        on_delete=models.CASCADE,
        related_name="due_date_reminder_deliveries",
    )
    project = models.ForeignKey(
        "db.Project",
        on_delete=models.CASCADE,
        related_name="due_date_reminder_deliveries",
    )
    issue = models.ForeignKey(
        "db.Issue",
        on_delete=models.CASCADE,
        related_name="due_date_reminder_deliveries",
    )
    recipient = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="due_date_reminder_deliveries",
    )
    kind = models.CharField(max_length=16, choices=ReminderKind.choices)
    target_date = models.DateField()
    occurrence_day = models.DateField()
    channel = models.CharField(max_length=16, choices=ReminderChannel.choices)
    status = models.CharField(
        max_length=16,
        choices=ReminderDeliveryStatus.choices,
        default=ReminderDeliveryStatus.PENDING,
    )
    notification = models.ForeignKey(
        "db.Notification",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="due_date_reminder_deliveries",
    )
    attempt_count = models.PositiveSmallIntegerField(default=0)
    attempt_id = models.UUIDField(null=True, blank=True)
    lease_expires_at = models.DateTimeField(null=True, blank=True)
    next_retry_at = models.DateTimeField(null=True, blank=True)
    error_code = models.CharField(max_length=64, blank=True, default="")
    sent_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "due_date_reminder_deliveries"
        ordering = ("-created_at", "-id")
        constraints = [
            models.UniqueConstraint(
                fields=["issue", "recipient", "kind", "target_date", "occurrence_day", "channel"],
                name="due_date_reminder_delivery_unique_key",
            ),
            models.CheckConstraint(
                condition=Q(kind__in=ReminderKind.values),
                name="due_date_reminder_valid_kind",
            ),
            models.CheckConstraint(
                condition=Q(channel__in=ReminderChannel.values),
                name="due_date_reminder_valid_channel",
            ),
            models.CheckConstraint(
                condition=Q(status__in=ReminderDeliveryStatus.values),
                name="due_date_reminder_valid_status",
            ),
        ]
        indexes = [
            models.Index(
                fields=["channel", "status", "next_retry_at", "lease_expires_at"],
                name="due_reminder_claim_idx",
            ),
            models.Index(
                fields=["project", "occurrence_day", "kind"],
                name="due_reminder_project_day_idx",
            ),
            models.Index(
                fields=["workspace", "recipient", "-created_at"],
                name="due_reminder_recipient_idx",
            ),
        ]

    def __str__(self):
        return f"{self.issue_id}:{self.recipient_id}:{self.kind}:{self.channel}:{self.occurrence_day}"
