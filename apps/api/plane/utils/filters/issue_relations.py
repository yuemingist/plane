# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from uuid import UUID

from django.db.models import Exists, F, OuterRef, Q
from django_filters import filters
from rest_framework.exceptions import ValidationError

from plane.db.models import Issue, IssueRelation, Workflow
from plane.db.models.issue import IssueRelationChoices
from plane.utils.issue_visibility import visible_issue_q

from .filterset import IssueFilterSet, MultiValueCSVWidget, UUIDInFilter

RELATION_KEYS = frozenset({"blocking", "blocked_by", "relates_to", "parent_id", "workflow_id"})
MAX_RELATION_VALUES = 50


def validate_relation_leaf(leaf):
    """Validate JSON shapes before the backend flattens scalars and arrays into a QueryDict."""
    for field, value in leaf.items():
        key, _, lookup = field.partition("__")
        if key not in RELATION_KEYS or lookup not in ("", "exact", "in"):
            continue
        multi = lookup == "in"
        values = value if multi else [value]
        try:
            if not isinstance(values, list) or not 1 <= len(values) <= MAX_RELATION_VALUES:
                raise ValueError
            for item in values:
                if not isinstance(item, str):
                    raise ValueError
                UUID(item)
        except ValueError as exc:
            expected = f"an array of 1–{MAX_RELATION_VALUES} UUID strings" if multi else "a UUID string"
            raise ValidationError(
                {"code": "invalid_relation_filter", "field": field, "message": f"Expected {expected}."}
            ) from exc


class IssueRelationFilterSet(IssueFilterSet):
    """Opt-in for the authenticated project and workspace work-item lists."""

    blocking = filters.UUIDFilter(method="filter_relation")
    blocking__in = UUIDInFilter(
        field_name="blocking", lookup_expr="in", method="filter_relation", widget=MultiValueCSVWidget
    )
    blocked_by = filters.UUIDFilter(method="filter_relation")
    blocked_by__in = UUIDInFilter(
        field_name="blocked_by", lookup_expr="in", method="filter_relation", widget=MultiValueCSVWidget
    )
    relates_to = filters.UUIDFilter(method="filter_relation")
    relates_to__in = UUIDInFilter(
        field_name="relates_to", lookup_expr="in", method="filter_relation", widget=MultiValueCSVWidget
    )
    parent_id = filters.UUIDFilter(method="filter_relation")
    parent_id__in = UUIDInFilter(
        field_name="parent_id", lookup_expr="in", method="filter_relation", widget=MultiValueCSVWidget
    )
    workflow_id = filters.UUIDFilter(method="filter_relation")
    workflow_id__in = UUIDInFilter(
        field_name="workflow_id", lookup_expr="in", method="filter_relation", widget=MultiValueCSVWidget
    )

    def filter_relation(self, queryset, name, value):
        if self.request is None or not self.request.user.is_authenticated:
            raise ValidationError(
                {"code": "relation_filter_requires_actor", "message": "An authenticated actor is required."}
            )
        ids = value if isinstance(value, list) else [value]
        if name == "workflow_id":
            # CE has one effective default per project and no per-item workflow FK.
            return Q(
                Exists(
                    Workflow.objects.filter(
                        pk__in=ids,
                        workspace_id=OuterRef("workspace_id"),
                        project_id=OuterRef("project_id"),
                        is_active=True,
                    )
                )
            )

        # Resolve anchors against the actor, not the outer filtered queryset: a visible
        # anchor can be in another project, or outside a list's current state filters.
        anchors = Issue.issue_objects.filter(
            visible_issue_q(self.request.user),
            pk__in=ids,
            workspace_id=OuterRef("workspace_id"),
            project__workspace_id=F("workspace_id"),
            project__deleted_at__isnull=True,
        )
        if name == "parent_id":
            return Q(Exists(anchors.filter(pk=OuterRef("parent_id"))))

        edges = IssueRelation.objects.filter(workspace_id=OuterRef("workspace_id"))

        def matches(candidate_field, anchor_field):
            return edges.filter(**{candidate_field: OuterRef("pk")}).filter(
                Exists(anchors.filter(pk=OuterRef(anchor_field))),
            )

        if name == "relates_to":
            edges = edges.filter(relation_type=IssueRelationChoices.RELATES_TO)
            return Q(Exists(matches("issue_id", "related_issue_id"))) | Q(
                Exists(matches("related_issue_id", "issue_id"))
            )
        # A stored row (B, A, blocked_by) means A blocks B.
        edges = edges.filter(relation_type=IssueRelationChoices.BLOCKED_BY)
        if name == "blocking":
            return Q(Exists(matches("related_issue_id", "issue_id")))
        return Q(Exists(matches("issue_id", "related_issue_id")))
