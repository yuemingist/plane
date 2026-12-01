# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models
from django.db.models import Q

from .base import BaseModel


class RecurrenceFrequency(models.TextChoices):
    DAILY = "daily", "Daily"
    WEEKLY = "weekly", "Weekly"
    MONTHLY = "monthly", "Monthly"


class IssueRecurrence(BaseModel):
    template_issue = models.ForeignKey("db.Issue", on_delete=models.CASCADE, related_name="recurrences")
    enabled = models.BooleanField(default=True)
    paused = models.BooleanField(default=False)
    frequency = models.CharField(max_length=10, choices=RecurrenceFrequency.choices)
    interval = models.PositiveIntegerField(default=1, validators=[MinValueValidator(1)])
    weekly_by_days = models.JSONField(default=list, blank=True)
    monthly_by_date = models.PositiveSmallIntegerField(
        null=True, blank=True, validators=[MinValueValidator(1), MaxValueValidator(31)]
    )
    end_date = models.DateField(null=True, blank=True)
    anchor_date = models.DateField()
    next_run_date = models.DateField(null=True, blank=True)

    class Meta:
        db_table = "issue_recurrences"
        constraints = [
            models.UniqueConstraint(
                fields=["template_issue"], condition=Q(deleted_at__isnull=True), name="recurrence_one_per_template"
            ),
            models.CheckConstraint(condition=Q(interval__gte=1), name="recurrence_interval_positive"),
        ]
        indexes = [
            models.Index(
                fields=["next_run_date"],
                condition=Q(enabled=True, paused=False, deleted_at__isnull=True),
                name="recurrence_due_idx",
            )
        ]


class IssueRecurrenceOccurrence(BaseModel):
    recurrence = models.ForeignKey(IssueRecurrence, on_delete=models.CASCADE, related_name="occurrences")
    issue = models.ForeignKey("db.Issue", on_delete=models.SET_NULL, null=True, related_name="recurrence_occurrences")
    scheduled_date = models.DateField()

    class Meta:
        db_table = "issue_recurrence_occurrences"
        ordering = ("-scheduled_date", "-created_at", "-id")
        constraints = [
            models.UniqueConstraint(fields=["recurrence", "scheduled_date"], name="recurrence_occurrence_unique_day")
        ]
