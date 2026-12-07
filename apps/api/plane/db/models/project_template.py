# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import uuid

from django.conf import settings
from django.core.exceptions import ValidationError
from django.db import models
from django.db.models import Q

from plane.db.mixins import TimeAuditModel

from .base import BaseModel
from .project import Project, ProjectNetwork
from .state import StateGroup

PROJECT_TEMPLATE_FEATURE_KEYS = frozenset({
    "cycle_view",
    "module_view",
    "issue_views_view",
    "page_view",
    "intake_view",
    "is_time_tracking_enabled",
    "is_parallel_cycles_enabled",
    "is_milestone_enabled",
})
PROJECT_TEMPLATE_STATE_GROUPS = frozenset({
    StateGroup.BACKLOG.value,
    StateGroup.UNSTARTED.value,
    StateGroup.STARTED.value,
    StateGroup.COMPLETED.value,
    StateGroup.CANCELLED.value,
})
PROJECT_TEMPLATE_PRIORITIES = frozenset({"urgent", "high", "medium", "low", "none"})


def default_project_template_features():
    return {
        "cycle_view": False,
        "module_view": False,
        "issue_views_view": False,
        "page_view": True,
        "intake_view": False,
        "is_time_tracking_enabled": False,
        "is_milestone_enabled": False,
    }


def validate_project_template_config(
    *,
    features=None,
    states_config=None,
    labels_config=None,
    issue_types_config=None,
    starter_items_config=None,
):
    if features is not None:
        if not isinstance(features, dict):
            raise ValidationError({"features": "Features must be a JSON object."})
        unknown = set(features) - PROJECT_TEMPLATE_FEATURE_KEYS
        if unknown:
            raise ValidationError({"features": f"Unsupported feature keys: {', '.join(sorted(unknown))}."})
        for key, value in features.items():
            if type(value) is not bool:
                raise ValidationError({"features": f"Feature '{key}' must be a boolean."})

    if states_config is not None:
        if not isinstance(states_config, list) or len(states_config) > 30:
            raise ValidationError({"states_config": "States config must be a list of at most 30 items."})
        default_count = 0
        seen_names = set()
        for item in states_config:
            if not isinstance(item, dict):
                raise ValidationError({"states_config": "Each state entry must be an object."})
            name = (item.get("name") or "").strip()
            if not name or len(name) > 255:
                raise ValidationError({"states_config": "Each state must have a non-empty name (<= 255 chars)."})
            lowered = name.lower()
            if lowered in seen_names:
                raise ValidationError({"states_config": f"Duplicate state name '{name}'."})
            seen_names.add(lowered)
            group = item.get("group")
            if group not in PROJECT_TEMPLATE_STATE_GROUPS:
                raise ValidationError({"states_config": f"Invalid state group '{group}'."})
            if item.get("default"):
                default_count += 1
        if states_config and default_count != 1:
            raise ValidationError({"states_config": "States config must define exactly one default state."})

    if labels_config is not None:
        if not isinstance(labels_config, list) or len(labels_config) > 50:
            raise ValidationError({"labels_config": "Labels config must be a list of at most 50 items."})
        seen_labels = set()
        for item in labels_config:
            if not isinstance(item, dict):
                raise ValidationError({"labels_config": "Each label entry must be an object."})
            name = (item.get("name") or "").strip()
            if not name or len(name) > 100:
                raise ValidationError({"labels_config": "Each label must have a non-empty name (<= 100 chars)."})
            lowered = name.lower()
            if lowered in seen_labels:
                raise ValidationError({"labels_config": f"Duplicate label name '{name}'."})
            seen_labels.add(lowered)

    if issue_types_config is not None:
        if not isinstance(issue_types_config, list) or len(issue_types_config) > 20:
            raise ValidationError({"issue_types_config": "Issue types config must be a list of at most 20 items."})
        for item in issue_types_config:
            if not isinstance(item, dict):
                raise ValidationError({"issue_types_config": "Each issue type entry must be an object."})
            name = (item.get("name") or "").strip()
            if not name and not item.get("issue_type_id"):
                raise ValidationError(
                    {"issue_types_config": "Each issue type entry must specify name or issue_type_id."}
                )

    if starter_items_config is not None:
        if not isinstance(starter_items_config, list) or len(starter_items_config) > 50:
            raise ValidationError({"starter_items_config": "Starter items config must be a list of at most 50 items."})
        for item in starter_items_config:
            if not isinstance(item, dict):
                raise ValidationError({"starter_items_config": "Each starter item entry must be an object."})
            name = (item.get("name") or "").strip()
            if not name or len(name) > 255:
                raise ValidationError({"starter_items_config": "Each starter item must have a non-empty name."})
            priority = item.get("priority", "none")
            if priority not in PROJECT_TEMPLATE_PRIORITIES:
                raise ValidationError({"starter_items_config": f"Invalid starter item priority '{priority}'."})


class ProjectTemplate(BaseModel):
    workspace = models.ForeignKey(
        "db.Workspace",
        on_delete=models.CASCADE,
        related_name="project_templates",
    )
    source_project = models.ForeignKey(
        "db.Project",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="derived_project_templates",
    )
    name = models.CharField(max_length=255)
    description = models.TextField(blank=True, default="")
    default_project_name = models.CharField(max_length=255, blank=True, default="")
    default_project_description = models.TextField(blank=True, default="")
    cover_image = models.TextField(blank=True, null=True)
    network = models.PositiveSmallIntegerField(
        default=ProjectNetwork.PUBLIC.value,
        choices=Project.NETWORK_CHOICES,
    )
    is_issue_type_enabled = models.BooleanField(default=False)
    features = models.JSONField(default=default_project_template_features)
    states_config = models.JSONField(default=list)
    labels_config = models.JSONField(default=list)
    issue_types_config = models.JSONField(default=list)
    starter_items_config = models.JSONField(default=list)
    issue_properties_config = models.JSONField(default=list, blank=True)
    workflow_config = models.JSONField(default=dict, blank=True)
    version = models.PositiveIntegerField(default=1)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "project_templates"
        ordering = ("-created_at", "-id")
        constraints = [
            models.UniqueConstraint(
                fields=["workspace", "name"],
                condition=Q(deleted_at__isnull=True),
                name="project_template_unique_workspace_name",
            ),
            models.CheckConstraint(
                condition=Q(network__in=[ProjectNetwork.SECRET.value, ProjectNetwork.PUBLIC.value]),
                name="project_template_valid_network",
            ),
            models.CheckConstraint(
                condition=Q(version__gte=1),
                name="project_template_positive_version",
            ),
        ]
        indexes = [
            models.Index(
                fields=["workspace", "-created_at"],
                condition=Q(deleted_at__isnull=True),
                name="project_template_ws_idx",
            ),
        ]

    def clean(self):
        super().clean()
        if self.source_project_id and self.workspace_id and self.source_project.workspace_id != self.workspace_id:
            raise ValidationError({"source_project": "Source project must belong to the same workspace."})
        validate_project_template_config(
            features=self.features,
            states_config=self.states_config,
            labels_config=self.labels_config,
            issue_types_config=self.issue_types_config,
            starter_items_config=self.starter_items_config,
        )

    def __str__(self):
        return f"{self.name} <{self.workspace_id}>"


class TemplateInstantiationRequest(TimeAuditModel):
    """Idempotency receipt bound to actor, workspace, operation and payload fingerprint."""

    id = models.UUIDField(default=uuid.uuid4, unique=True, editable=False, db_index=True, primary_key=True)
    workspace = models.ForeignKey(
        "db.Workspace",
        on_delete=models.CASCADE,
        related_name="template_instantiation_requests",
    )
    actor = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="template_instantiation_requests",
    )
    operation = models.CharField(max_length=32)
    idempotency_key = models.CharField(max_length=128)
    payload_sha256 = models.CharField(max_length=64)
    target_id = models.UUIDField(null=True, blank=True)

    class Meta:
        db_table = "template_instantiation_requests"
        constraints = [
            models.UniqueConstraint(
                fields=["workspace", "actor", "operation", "idempotency_key"],
                name="template_instantiation_unique_key",
            ),
        ]

    def __str__(self):
        return f"{self.operation}:{self.idempotency_key}"
