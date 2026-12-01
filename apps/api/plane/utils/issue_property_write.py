# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from collections.abc import Mapping
from uuid import UUID

from django.core.exceptions import ValidationError as DjangoValidationError
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from plane.db.models import IssueProperty, IssuePropertyValue


def bound_active_properties(project, type_id):
    if not type_id or not project.is_issue_type_enabled:
        return IssueProperty.objects.none()
    return IssueProperty.objects.filter(
        project_id=project.id,
        workspace_id=project.workspace_id,
        is_active=True,
        issue_type_bindings__issue_type_id=type_id,
        issue_type_bindings__issue_type__workspace_id=project.workspace_id,
        issue_type_bindings__issue_type__deleted_at__isnull=True,
        issue_type_bindings__deleted_at__isnull=True,
    )


def normalize_property_values(project, type_id, values, field="issue_property_values"):
    from plane.app.serializers.issue_property import validate_property_value

    if not isinstance(values, Mapping) or len(values) > 100:
        raise ValidationError({field: "Expected an object with up to 100 property IDs and values."})
    if not values:
        return {}
    if not type_id or not project.is_issue_type_enabled:
        raise ValidationError({field: "An enabled project work item type is required."})
    try:
        values = {str(UUID(key)): value for key, value in values.items()}
    except (ValueError, AttributeError, TypeError) as exc:
        raise ValidationError({field: "Property IDs must be UUIDs."}) from exc
    properties = {str(prop.id): prop for prop in bound_active_properties(project, type_id).filter(pk__in=values)}
    if set(properties) != set(values):
        raise ValidationError({field: "All properties must be active and bound to the type."})

    normalized = {}
    for key, value in values.items():
        try:
            normalized[key] = validate_property_value(properties[key], value, project.id)
        except (ValidationError, DjangoValidationError, TypeError, ValueError) as exc:
            raise ValidationError({field: {key: getattr(exc, "detail", "Invalid value.")}}) from exc
    return normalized


def validate_required_properties(project, type_id, values, *, issue=None, only_explicit=False):
    """Check the merged value set, or only explicit clears on the independent value endpoint."""
    from plane.app.serializers.issue_property import validate_property_value

    required = bound_active_properties(project, type_id).filter(is_required=True).order_by("sort_order", "id")
    if only_explicit:
        required = required.filter(pk__in=[key for key, value in values.items() if value is None])
    properties = list(required)
    if not properties:
        return
    stored = {}
    if issue is not None and not only_explicit:
        stored = {
            str(prop_id): value
            for prop_id, value in IssuePropertyValue.objects.filter(
                issue=issue,
                issue_property_id__in=[prop.id for prop in properties if str(prop.id) not in values],
            ).values_list("issue_property_id", "value")
        }
    missing = []
    for prop in properties:
        key = str(prop.id)
        if key in values:
            effective = values[key]  # Already normalized and validated against the effective type.
        else:
            try:
                effective = validate_property_value(prop, stored.get(key), project.id)
            except (ValidationError, DjangoValidationError, TypeError, ValueError):
                effective = None
        if effective is None:
            missing.append({"id": key, "name": prop.name})
    if missing:
        raise ValidationError({"error": "Required properties missing", "properties": missing})


def write_issue_property_values(issue, values, actor_id):
    """Write previously checked values inside the caller's issue lock / creation transaction."""
    if not values:
        return
    rows = {
        str(row.issue_property_id): row
        for row in IssuePropertyValue.objects.filter(
            issue=issue,
            issue_property_id__in=values,
        )
    }
    to_create, to_update, to_clear = [], [], []
    for property_id, value in values.items():
        row = rows.get(property_id)
        if value is None:
            if row:
                to_clear.append(row.pk)
        elif row is None:
            to_create.append(
                IssuePropertyValue(issue=issue, issue_property_id=property_id, value=value, created_by_id=actor_id)
            )
        elif type(row.value) is not type(value) or row.value != value:
            row.value = value
            row.updated_by_id = actor_id
            to_update.append(row)
    if to_clear:
        IssuePropertyValue.objects.filter(pk__in=to_clear).delete()
    if to_create:
        IssuePropertyValue.objects.bulk_create(to_create)
    if to_update:
        now = timezone.now()
        for row in to_update:
            row.updated_at = now
        IssuePropertyValue.objects.bulk_update(to_update, ["value", "updated_by", "updated_at"])
