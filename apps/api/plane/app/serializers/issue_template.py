# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from uuid import UUID
from collections.abc import Mapping

from django.core.validators import MaxLengthValidator
from rest_framework import serializers

from plane.app.permissions import ROLE
from plane.app.serializers.issue_property import validate_property_value
from plane.db.models import (
    Issue,
    IssueProperty,
    IssuePropertyType,
    IssueTemplate,
    Label,
    ProjectIssueType,
    ProjectMember,
    State,
)
from plane.utils.content_validator import validate_html_content


def normalize_property_values(project, type_id, values):
    if not values:
        return {}
    if not type_id or not project.is_issue_type_enabled:
        raise serializers.ValidationError({"issue_property_values": "An enabled project work item type is required."})

    try:
        values = {str(UUID(key)): value for key, value in values.items()}
    except (ValueError, AttributeError, TypeError) as exc:
        raise serializers.ValidationError({"issue_property_values": "Property IDs must be UUIDs."}) from exc

    allowed = IssueProperty.objects.filter(
        project_id=project.id,
        workspace_id=project.workspace_id,
        id__in=values.keys(),
        is_active=True,
        issue_type_bindings__issue_type_id=type_id,
        issue_type_bindings__deleted_at__isnull=True,
    )
    properties = {str(prop.id): prop for prop in allowed}
    if set(properties) != set(values):
        raise serializers.ValidationError(
            {"issue_property_values": "All properties must be active and bound to the type."}
        )

    normalized = {}
    for key, value in values.items():
        try:
            prop = properties[key]
            value = validate_property_value(prop, value, project.id)
            if value and prop.property_type == IssuePropertyType.RICH_TEXT:
                value = normalize_html(value)
            normalized[key] = value
        except (serializers.ValidationError, TypeError, ValueError) as exc:
            raise serializers.ValidationError(
                {"issue_property_values": {key: getattr(exc, "detail", "Invalid value.")}}
            ) from exc
    return normalized


def normalize_html(html):
    ok, _, cleaned = validate_html_content(html)
    if not ok:
        raise serializers.ValidationError("Invalid HTML.")
    return cleaned if cleaned is not None else html


class IssueTemplatePrefillSerializer(serializers.Serializer):
    name = serializers.CharField(max_length=255, required=False)
    description_html = serializers.CharField(max_length=100_000, allow_blank=True, required=False)
    type_id = serializers.UUIDField(allow_null=True, required=False)
    state_id = serializers.UUIDField(allow_null=True, required=False)
    priority = serializers.ChoiceField(choices=Issue.PRIORITY_CHOICES, required=False)
    label_ids = serializers.ListField(child=serializers.UUIDField(), max_length=200, required=False)
    assignee_ids = serializers.ListField(child=serializers.UUIDField(), max_length=200, required=False)
    issue_property_values = serializers.DictField(validators=[MaxLengthValidator(100)], required=False)

    def to_internal_value(self, data):
        if isinstance(data, Mapping) and (set(data) - set(self.fields)):
            raise serializers.ValidationError({"non_field_errors": ["Unknown prefill fields."]})
        return super().to_internal_value(data)

    def validate_description_html(self, value):
        return normalize_html(value) if value else value

    def validate(self, attrs):
        project = self.context["project"]
        scope = {"project_id": project.id, "workspace_id": project.workspace_id}
        type_id, state_id = attrs.get("type_id"), attrs.get("state_id")
        binding = None
        if type_id:
            binding = ProjectIssueType.objects.filter(
                **scope,
                issue_type_id=type_id,
                issue_type__workspace_id=project.workspace_id,
                issue_type__is_active=True,
                issue_type__deleted_at__isnull=True,
            ).first()
            if binding is None or not project.is_issue_type_enabled:
                raise serializers.ValidationError({"type_id": "Work item type is not enabled for this project."})
        if state_id:
            if not State.objects.filter(**scope, id=state_id, is_triage=False).exists():
                raise serializers.ValidationError({"state_id": "State must be an active state of this project."})
        if binding and binding.states.exists():
            # The effective target of a missing state is the project's normal creation default.
            default_state = (
                State.objects.filter(**scope, is_triage=False, default=True).first() if not state_id else None
            )
            fallback = (
                State.objects.filter(**scope, is_triage=False).first() if not (state_id or default_state) else None
            )
            effective = state_id or getattr(default_state or fallback, "id", None)
            if not binding.states.filter(pk=effective).exists():
                raise serializers.ValidationError({"state_id": "State is not available for this work item type."})
        if "label_ids" in attrs:
            label_ids = list(dict.fromkeys(attrs["label_ids"]))
            if Label.objects.filter(**scope, pk__in=label_ids).count() != len(label_ids):
                raise serializers.ValidationError({"label_ids": "Every label must belong to this project."})
            attrs["label_ids"] = label_ids
        if "assignee_ids" in attrs:
            assignees = list(dict.fromkeys(attrs["assignee_ids"]))
            count = ProjectMember.objects.filter(
                **scope,
                member_id__in=assignees,
                is_active=True,
                role__in=[ROLE.ADMIN.value, ROLE.MEMBER.value],
            ).count()
            if count != len(assignees):
                raise serializers.ValidationError({"assignee_ids": "Every assignee must be an active admin or member."})
            attrs["assignee_ids"] = assignees
        if "issue_property_values" in attrs:
            attrs["issue_property_values"] = normalize_property_values(project, type_id, attrs["issue_property_values"])
        return attrs

    @classmethod
    def normalized(cls, data, project):
        serializer = cls(data=data, context={"project": project})
        serializer.is_valid(raise_exception=True)
        # Nullable fields omitted by the author must remain absent, not become overrides.
        return {key: serializer.data[key] for key in serializer.validated_data}


class IssueTemplateSerializer(serializers.ModelSerializer):
    class Meta:
        model = IssueTemplate
        fields = ("id", "name", "description", "prefill", "is_default")

    def validate_prefill(self, prefill):
        return IssueTemplatePrefillSerializer.normalized(prefill, self.context["project"])
