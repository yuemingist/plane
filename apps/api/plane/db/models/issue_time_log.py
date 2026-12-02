# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.core.validators import MinValueValidator
from django.db import models

from .project import ProjectBaseModel


class IssueTimeLog(ProjectBaseModel):
    issue = models.ForeignKey("db.Issue", on_delete=models.CASCADE, related_name="time_logs")
    duration_minutes = models.PositiveIntegerField(validators=[MinValueValidator(1)])
    date = models.DateField()
    description = models.CharField(max_length=255, blank=True, default="")

    class Meta:
        db_table = "issue_time_logs"
        ordering = ("-date", "-created_at", "-id")
        indexes = [
            models.Index(fields=["issue", "date"], name="issue_time_log_issue_date_idx"),
            models.Index(fields=["project", "date"], name="issue_time_log_proj_date_idx"),
            models.Index(
                fields=["workspace", "-date", "-created_at", "-id"],
                condition=models.Q(deleted_at__isnull=True),
                name="time_log_ws_date_created_idx",
            ),
        ]
        constraints = [
            models.CheckConstraint(condition=models.Q(duration_minutes__gt=0), name="issue_time_log_positive_duration")
        ]
