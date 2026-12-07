# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import uuid

from django.conf import settings
from django.core.exceptions import ValidationError
from django.db import models
from django.db.models import Q

from plane.db.mixins import TimeAuditModel
from plane.utils.html_processor import strip_tags

from .base import BaseModel


class PageTemplate(BaseModel):
    workspace = models.ForeignKey(
        "db.Workspace",
        on_delete=models.CASCADE,
        related_name="page_templates",
    )
    project = models.ForeignKey(
        "db.Project",
        on_delete=models.CASCADE,
        related_name="page_templates",
        null=True,
        blank=True,
    )
    name = models.CharField(max_length=255)
    description = models.TextField(blank=True, default="")
    page_title = models.CharField(max_length=255, blank=True, default="")
    description_html = models.TextField(blank=True, default="<p></p>")
    description_stripped = models.TextField(blank=True, null=True)
    version = models.PositiveIntegerField(default=1)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "page_templates"
        ordering = ("-created_at", "-id")
        constraints = [
            models.UniqueConstraint(
                fields=["workspace", "name"],
                condition=Q(project__isnull=True, deleted_at__isnull=True),
                name="page_template_unique_workspace_name",
            ),
            models.UniqueConstraint(
                fields=["project", "name"],
                condition=Q(project__isnull=False, deleted_at__isnull=True),
                name="page_template_unique_project_name",
            ),
            models.CheckConstraint(
                condition=Q(version__gte=1),
                name="page_template_positive_version",
            ),
        ]
        indexes = [
            models.Index(
                fields=["workspace", "project", "-created_at"],
                condition=Q(deleted_at__isnull=True),
                name="page_template_scope_idx",
            ),
        ]

    def clean(self):
        super().clean()
        if self.project_id and self.workspace_id and self.project.workspace_id != self.workspace_id:
            raise ValidationError({"project": "Project must belong to the same workspace."})

    def save(self, *args, **kwargs):
        if self.project_id and not self.workspace_id:
            self.workspace_id = self.project.workspace_id
        self.description_stripped = (
            None
            if (self.description_html == "" or self.description_html is None)
            else strip_tags(self.description_html)
        )
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.name} <{self.workspace_id}>"


class PageTemplateSeed(TimeAuditModel):
    """One-time safe HTML seed for initializing fenced protocol-2 Pages via Live snapshot/commit."""

    id = models.UUIDField(default=uuid.uuid4, unique=True, editable=False, db_index=True, primary_key=True)
    workspace = models.ForeignKey(
        "db.Workspace",
        on_delete=models.CASCADE,
        related_name="page_template_seeds",
    )
    page = models.OneToOneField(
        "db.Page",
        on_delete=models.CASCADE,
        related_name="template_seed",
    )
    template = models.ForeignKey(
        PageTemplate,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="seeds",
    )
    description_html = models.TextField(blank=True, default="<p></p>")
    expected_revision = models.PositiveBigIntegerField(default=0)
    consumed_at = models.DateTimeField(null=True, blank=True)
    consumed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="consumed_page_template_seeds",
    )

    class Meta:
        db_table = "page_template_seeds"
        ordering = ("-created_at",)
        indexes = [
            models.Index(
                fields=["workspace", "consumed_at"],
                name="page_template_seed_ws_idx",
            ),
        ]

    def __str__(self):
        return f"PageTemplateSeed <{self.page_id}>"
