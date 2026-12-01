# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.db import models

from .project import ProjectBaseModel


class IssueTemplate(ProjectBaseModel):
    name = models.CharField(max_length=255)
    description = models.TextField(blank=True, default="")
    prefill = models.JSONField(default=dict)
    is_default = models.BooleanField(default=False)

    class Meta:
        db_table = "issue_templates"
        ordering = ("-is_default", "name", "id")
        constraints = [
            models.UniqueConstraint(
                fields=["project"],
                condition=models.Q(deleted_at__isnull=True, is_default=True),
                name="issue_template_one_default_per_project",
            )
        ]
