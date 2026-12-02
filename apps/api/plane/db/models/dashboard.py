# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.db import models

from .base import BaseModel


class DashboardVisibility(models.TextChoices):
    PRIVATE = "private", "Private"
    WORKSPACE = "workspace", "Workspace"


class DashboardShareRole(models.TextChoices):
    VIEWER = "viewer", "Viewer"
    EDITOR = "editor", "Editor"


class DashboardWidgetType(models.TextChoices):
    BAR = "bar", "Bar"
    LINE = "line", "Line"
    PIE = "pie", "Pie"
    COUNTER = "counter", "Counter"
    STATS = "stats", "Stats"
    MATRIX = "2d_table", "2D table"
    ITEMS = "work_item_table", "Work item table"


def empty_dashboard_layout():
    return {"version": 1, "columns": 12, "items": []}


class CustomDashboard(BaseModel):
    workspace = models.ForeignKey("db.Workspace", on_delete=models.CASCADE, related_name="custom_dashboards")
    owner_membership = models.ForeignKey("db.WorkspaceMember", null=True, on_delete=models.SET_NULL)
    name = models.CharField(max_length=120)
    description = models.TextField(blank=True, default="")
    visibility = models.CharField(
        max_length=16, choices=DashboardVisibility.choices, default=DashboardVisibility.PRIVATE
    )
    filters = models.JSONField(default=dict, blank=True)
    layout = models.JSONField(default=empty_dashboard_layout)
    revision = models.PositiveIntegerField(default=1)

    class Meta:
        db_table = "custom_dashboards"
        constraints = [
            models.CheckConstraint(
                condition=models.Q(visibility__in=DashboardVisibility.values), name="cboard_visibility_valid"
            ),
            models.CheckConstraint(condition=models.Q(revision__gte=1), name="cboard_revision_positive"),
        ]
        indexes = [
            models.Index(
                fields=["workspace", "visibility", "-updated_at", "-id"],
                condition=models.Q(deleted_at__isnull=True),
                name="cboard_workspace_list_idx",
            ),
            models.Index(
                fields=["owner_membership", "-updated_at", "-id"],
                condition=models.Q(deleted_at__isnull=True),
                name="cboard_owner_list_idx",
            ),
        ]


class DashboardProject(BaseModel):
    dashboard = models.ForeignKey(CustomDashboard, on_delete=models.CASCADE, related_name="sources")
    project = models.ForeignKey("db.Project", on_delete=models.RESTRICT)
    position = models.PositiveSmallIntegerField()

    class Meta:
        db_table = "dashboard_projects"
        constraints = [
            models.UniqueConstraint(
                fields=["dashboard", "project"],
                condition=models.Q(deleted_at__isnull=True),
                name="cboard_source_project_unique",
            ),
            models.UniqueConstraint(
                fields=["dashboard", "position"],
                condition=models.Q(deleted_at__isnull=True),
                name="cboard_source_position_unique",
            ),
            models.CheckConstraint(condition=models.Q(position__lt=50), name="cboard_source_position_valid"),
        ]


class DashboardWidget(BaseModel):
    dashboard = models.ForeignKey(CustomDashboard, on_delete=models.CASCADE, related_name="widgets")
    type = models.CharField(max_length=24, choices=DashboardWidgetType.choices)
    title = models.CharField(max_length=120)
    config = models.JSONField(default=dict)
    filters = models.JSONField(default=dict, blank=True)

    class Meta:
        db_table = "dashboard_widgets"
        constraints = [
            models.CheckConstraint(
                condition=models.Q(type__in=DashboardWidgetType.values), name="cboard_widget_type_valid"
            ),
        ]
        indexes = [
            models.Index(
                fields=["dashboard"], condition=models.Q(deleted_at__isnull=True), name="cboard_widget_active_idx"
            ),
        ]


class DashboardShare(BaseModel):
    dashboard = models.ForeignKey(CustomDashboard, on_delete=models.CASCADE, related_name="shares")
    workspace_membership = models.ForeignKey("db.WorkspaceMember", on_delete=models.CASCADE)
    role = models.CharField(max_length=8, choices=DashboardShareRole.choices)

    class Meta:
        db_table = "dashboard_shares"
        constraints = [
            models.UniqueConstraint(
                fields=["dashboard", "workspace_membership"],
                condition=models.Q(deleted_at__isnull=True),
                name="cboard_share_member_unique",
            ),
            models.CheckConstraint(
                condition=models.Q(role__in=DashboardShareRole.values), name="cboard_share_role_valid"
            ),
        ]
        indexes = [
            models.Index(
                fields=["workspace_membership", "dashboard"],
                condition=models.Q(deleted_at__isnull=True),
                name="cboard_share_member_idx",
            ),
        ]
