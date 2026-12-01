# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

# Django imports
from django.conf import settings
from django.db import models

# Module import
from .base import BaseModel
from .deploy_board import get_anchor
from .workspace import WorkspaceBaseModel
from plane.utils.issue_filters import issue_filters


def get_default_filters():
    return {
        "priority": None,
        "state": None,
        "state_group": None,
        "assignees": None,
        "created_by": None,
        "labels": None,
        "start_date": None,
        "target_date": None,
        "subscriber": None,
    }


def get_default_display_filters():
    return {
        "group_by": None,
        "order_by": "-created_at",
        "type": None,
        "sub_issue": True,
        "show_empty_groups": True,
        "layout": "list",
        "calendar_date_range": "",
    }


def get_default_display_properties():
    return {
        "assignee": True,
        "attachment_count": True,
        "created_on": True,
        "due_date": True,
        "estimate": True,
        "key": True,
        "labels": True,
        "link": True,
        "priority": True,
        "start_date": True,
        "state": True,
        "sub_issue_count": True,
        "updated_on": True,
    }


class IssueView(WorkspaceBaseModel):
    class Access(models.IntegerChoices):
        PRIVATE = 0, "Private"
        PROJECT = 1, "Public"

    name = models.CharField(max_length=255, verbose_name="View Name")
    description = models.TextField(verbose_name="View Description", blank=True)
    query = models.JSONField(verbose_name="View Query")
    filters = models.JSONField(default=dict)
    display_filters = models.JSONField(default=get_default_display_filters)
    display_properties = models.JSONField(default=get_default_display_properties)
    rich_filters = models.JSONField(default=dict)
    access = models.PositiveSmallIntegerField(default=Access.PROJECT, choices=Access.choices)
    sort_order = models.FloatField(default=65535)
    logo_props = models.JSONField(default=dict)
    owned_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="views")
    is_locked = models.BooleanField(default=False)
    archived_at = models.DateTimeField(null=True)

    class Meta:
        verbose_name = "Issue View"
        verbose_name_plural = "Issue Views"
        db_table = "issue_views"
        ordering = ("-created_at",)

    def save(self, *args, **kwargs):
        query_params = self.filters
        self.query = issue_filters(query_params, "POST") if query_params else {}

        if self._state.adding:
            if self.project:
                largest_sort_order = IssueView.objects.filter(project=self.project).aggregate(
                    largest=models.Max("sort_order")
                )["largest"]
            else:
                largest_sort_order = IssueView.objects.filter(workspace=self.workspace, project__isnull=True).aggregate(
                    largest=models.Max("sort_order")
                )["largest"]
            if largest_sort_order is not None:
                self.sort_order = largest_sort_order + 10000

        super(IssueView, self).save(*args, **kwargs)

    def __str__(self):
        """Return name of the View"""
        return f"{self.name} <{self.project.name}>"


class ViewMember(BaseModel):
    class Role(models.TextChoices):
        VIEWER = "viewer", "Viewer"

    view = models.ForeignKey(IssueView, related_name="view_members", on_delete=models.CASCADE)
    # A grant belongs to this membership, not to the user across future re-invitations.
    member = models.ForeignKey("db.ProjectMember", related_name="view_grants", on_delete=models.CASCADE)
    role = models.CharField(max_length=8, choices=Role.choices, default=Role.VIEWER)

    class Meta:
        db_table = "view_members"
        constraints = [
            models.UniqueConstraint(
                fields=["view", "member"],
                condition=models.Q(deleted_at__isnull=True),
                name="view_member_one_active_grant",
            ),
            models.CheckConstraint(condition=models.Q(role="viewer"), name="view_member_read_only_role"),
        ]


class PublishedProjectView(BaseModel):
    """Separate capability token and immutable public metadata; never a DeployBoard."""

    view = models.ForeignKey(IssueView, related_name="publications", on_delete=models.CASCADE)
    anchor = models.CharField(default=get_anchor, max_length=32, unique=True)
    metadata = models.JSONField(default=dict)

    class Meta:
        db_table = "published_project_views"
        constraints = [
            models.UniqueConstraint(
                fields=["view"], condition=models.Q(deleted_at__isnull=True), name="view_one_active_publication"
            )
        ]


class PublishedProjectViewItem(models.Model):
    publication = models.ForeignKey(PublishedProjectView, related_name="items", on_delete=models.CASCADE)
    issue = models.ForeignKey("db.Issue", on_delete=models.CASCADE)
    position = models.PositiveIntegerField()
    snapshot = models.JSONField()

    class Meta:
        db_table = "published_project_view_items"
        constraints = [
            models.UniqueConstraint(fields=["publication", "position"], name="published_view_item_position_unique")
        ]
