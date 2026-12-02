# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from rest_framework import serializers

from plane.db.models.issue_recurrence import IssueRecurrence, IssueRecurrenceOccurrence, RecurrenceFrequency
from plane.utils.issue_recurrence import recurrence_today


class IssueRecurrenceSerializer(serializers.ModelSerializer):
    enabled = serializers.BooleanField()
    frequency = serializers.ChoiceField(choices=RecurrenceFrequency.choices)
    interval = serializers.IntegerField(min_value=1, max_value=2_147_483_647)
    paused = serializers.BooleanField(default=False)
    weekly_by_days = serializers.ListField(
        child=serializers.IntegerField(min_value=0, max_value=6), max_length=7, default=list
    )
    monthly_by_date = serializers.IntegerField(min_value=1, max_value=31, default=None, allow_null=True)
    end_date = serializers.DateField(default=None, allow_null=True)
    next_run_date = serializers.SerializerMethodField()
    generated_count = serializers.IntegerField(read_only=True)

    class Meta:
        model = IssueRecurrence
        fields = (
            "id",
            "enabled",
            "paused",
            "frequency",
            "interval",
            "weekly_by_days",
            "monthly_by_date",
            "end_date",
            "next_run_date",
            "generated_count",
        )
        read_only_fields = ("id",)

    def validate(self, attrs):
        if not attrs["enabled"]:
            raise serializers.ValidationError({"enabled": "Use paused to pause or DELETE to cancel the rule."})
        attrs["weekly_by_days"] = (
            sorted(set(attrs["weekly_by_days"])) if attrs["frequency"] == RecurrenceFrequency.WEEKLY else []
        )
        if attrs["frequency"] != RecurrenceFrequency.MONTHLY:
            attrs["monthly_by_date"] = None
        return attrs

    def get_next_run_date(self, rule):
        if rule.end_date and rule.end_date < recurrence_today():
            return None
        return rule.next_run_date.isoformat() if rule.next_run_date else None


class TemplateIssueSerializer(serializers.Serializer):
    id = serializers.UUIDField(read_only=True)
    name = serializers.CharField(read_only=True)
    sequence_id = serializers.IntegerField(read_only=True)


class IssueRecurrenceListSerializer(IssueRecurrenceSerializer):
    template_issue = TemplateIssueSerializer(read_only=True)

    class Meta(IssueRecurrenceSerializer.Meta):
        fields = (*IssueRecurrenceSerializer.Meta.fields, "template_issue")


class GeneratedIssueSerializer(serializers.ModelSerializer):
    issue_id = serializers.UUIDField(read_only=True)
    name = serializers.CharField(source="issue.name", read_only=True)
    sequence_id = serializers.IntegerField(source="issue.sequence_id", read_only=True)

    class Meta:
        model = IssueRecurrenceOccurrence
        fields = ("issue_id", "name", "sequence_id", "scheduled_date")
        read_only_fields = fields
