# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.db.models import Q
from rest_framework import serializers

from plane.db.models import (
    AutomationAction,
    AutomationRun,
    AutomationTrigger,
    Issue,
    IssueProperty,
    IssuePropertyType,
    Label,
    ProjectAutomationRule,
    ProjectIssueType,
    State,
)


class TriggerSerializer(serializers.Serializer):
    type = serializers.ChoiceField(source="trigger_type", choices=AutomationTrigger.choices, required=False)
    state_id = serializers.UUIDField(source="trigger_state_id", required=False)

    def validate(self, attrs):
        trigger_type = attrs.get("trigger_type", AutomationTrigger.STATE_CHANGED)
        state_id = attrs.get("trigger_state_id")
        if (trigger_type == AutomationTrigger.STATE_CHANGED) != (state_id is not None):
            raise serializers.ValidationError({"state_id": "Only state_changed requires a state_id."})
        return {"trigger_type": trigger_type, "trigger_state_id": state_id}

    def to_representation(self, instance):
        result = super().to_representation(instance)
        if result["type"] != AutomationTrigger.STATE_CHANGED:
            result.pop("state_id", None)
        return result


class ConditionSerializer(serializers.Serializer):
    issue_type_id = serializers.UUIDField(source="condition_issue_type_id", allow_null=True, required=False)
    priority = serializers.ChoiceField(
        source="condition_priority", choices=Issue.PRIORITY_CHOICES, allow_null=True, required=False
    )

    def validate(self, attrs):
        # A supplied condition replaces the previous AND expression; {} clears it.
        return {
            "condition_issue_type_id": attrs.get("condition_issue_type_id"),
            "condition_priority": attrs.get("condition_priority"),
        }

    def to_representation(self, instance):
        result = super().to_representation(instance)
        if result.get("priority") is None:
            result.pop("priority", None)
        return result


class ActionSerializer(serializers.Serializer):
    type = serializers.ChoiceField(choices=AutomationAction.choices)
    property_id = serializers.UUIDField(required=False)
    # Dropdown options are JSON-defined IDs, not foreign keys; existing IDs need not be UUIDs.
    option_id = serializers.CharField(required=False, trim_whitespace=False)
    label_id = serializers.UUIDField(required=False)

    def validate(self, attrs):
        if "type" not in attrs:
            raise serializers.ValidationError({"type": "This field is required."})
        required = {
            AutomationAction.SET_PROPERTY: {"property_id", "option_id"},
            AutomationAction.ADD_LABEL: {"label_id"},
            AutomationAction.NOTIFY_ASSIGNEES: set(),
        }[attrs["type"]]
        if set(attrs) - {"type"} != required:
            raise serializers.ValidationError("Action fields must match the action type.")
        return attrs


class ProjectAutomationRuleSerializer(serializers.ModelSerializer):
    trigger = TriggerSerializer(source="*")
    condition = ConditionSerializer(source="*", required=False)
    actions = ActionSerializer(many=True, allow_empty=False, max_length=20)

    class Meta:
        model = ProjectAutomationRule
        fields = ("id", "name", "enabled", "trigger", "condition", "actions", "created_at")
        read_only_fields = ("id", "created_at")

    def to_internal_value(self, data):
        attrs = super().to_internal_value(data)
        if "actions" in attrs:
            attrs["actions"] = [self.fields["actions"].child.to_representation(action) for action in attrs["actions"]]
        return attrs

    def validate(self, attrs):
        project = self.context["project"]
        if (state_id := attrs.get("trigger_state_id")) and not State.objects.filter(
            pk=state_id, project=project
        ).exists():
            raise serializers.ValidationError({"trigger": "State must belong to this project."})

        if (issue_type_id := attrs.get("condition_issue_type_id")) and not ProjectIssueType.objects.filter(
            project=project,
            issue_type_id=issue_type_id,
            issue_type__deleted_at__isnull=True,
            issue_type__is_active=True,
        ).exists():
            raise serializers.ValidationError({"condition": "Work item type must belong to this project."})

        if "actions" in attrs:
            self._validate_action_targets(attrs["actions"], project)
        return attrs

    @staticmethod
    def _validate_action_targets(actions, project):
        label_ids = {action["label_id"] for action in actions if action["type"] == AutomationAction.ADD_LABEL}
        if label_ids and Label.objects.filter(workspace_id=project.workspace_id, pk__in=label_ids).filter(
            Q(project=project) | Q(project__isnull=True)
        ).count() != len(label_ids):
            raise serializers.ValidationError({"actions": "Labels must belong to this project or its workspace."})

        property_actions = [action for action in actions if action["type"] == AutomationAction.SET_PROPERTY]
        if not property_actions:
            return
        properties = {
            str(prop.pk): prop
            for prop in IssueProperty.objects.filter(
                pk__in={action["property_id"] for action in property_actions},
                project=project,
                property_type=IssuePropertyType.OPTION,
                is_active=True,
            )
        }
        for action in property_actions:
            prop = properties.get(action["property_id"])
            if not prop or not any(
                option["id"] == action["option_id"] for option in (prop.settings or {}).get("options", [])
            ):
                raise serializers.ValidationError({"actions": "Select an option of an active project dropdown."})

    def create(self, validated_data):
        author_id = validated_data.pop("author_id")
        rule = ProjectAutomationRule(**validated_data)
        rule.save(created_by_id=author_id)
        return rule

    def update(self, instance, validated_data):
        author_id = validated_data.pop("author_id")
        if not validated_data:
            return instance
        for field, value in validated_data.items():
            setattr(instance, field, value)
        instance.updated_by_id = author_id
        instance.save(disable_auto_set_user=True, update_fields=[*validated_data, "updated_by", "updated_at"])
        return instance


class AutomationStatsSerializer(serializers.Serializer):
    run_count = serializers.IntegerField()
    success_count = serializers.IntegerField()
    failure_count = serializers.IntegerField()
    success_rate = serializers.FloatField(allow_null=True)
    failure_rate = serializers.FloatField(allow_null=True)
    avg_duration_ms = serializers.FloatField(allow_null=True)
    last_run_status = serializers.CharField(allow_null=True)
    last_run_at = serializers.DateTimeField(allow_null=True)


class ProjectAutomationListSerializer(ProjectAutomationRuleSerializer):
    stats = AutomationStatsSerializer(read_only=True)

    class Meta(ProjectAutomationRuleSerializer.Meta):
        fields = (*ProjectAutomationRuleSerializer.Meta.fields, "stats")


class AutomationRunSerializer(serializers.ModelSerializer):
    class Meta:
        model = AutomationRun
        fields = (
            "id",
            "issue_id",
            "issue_name",
            "actions_applied",
            "status",
            "created_at",
            "finished_at",
            "duration_ms",
        )
        read_only_fields = fields
