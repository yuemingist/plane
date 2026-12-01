# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

# Third party frameworks
from django.db import transaction
from rest_framework import serializers
from django.utils import timezone

# Module imports
from .base import BaseSerializer
from .issue import IssueIntakeSerializer, LabelLiteSerializer, IssueDetailSerializer
from .project import ProjectLiteSerializer
from .state import StateLiteSerializer
from .user import UserLiteSerializer
from plane.db.models import Intake, IntakeIssue, Issue, StateGroup, State
from plane.utils.timezone_converter import snooze_day_start
from plane.utils.issue_sla import enroll_issue_sla


class IntakeSerializer(BaseSerializer):
    project_detail = ProjectLiteSerializer(source="project", read_only=True)
    pending_issue_count = serializers.IntegerField(read_only=True)

    class Meta:
        model = Intake
        fields = "__all__"
        read_only_fields = ["project", "workspace"]


class IntakeIssueSerializer(BaseSerializer):
    issue = IssueIntakeSerializer(read_only=True)

    class Meta:
        model = IntakeIssue
        fields = [
            "id",
            "status",
            "duplicate_to",
            "snoozed_till",
            "source",
            "issue",
            "created_by",
        ]
        read_only_fields = ["project", "workspace"]

    def validate_duplicate_to(self, value):
        # A duplicate can only be a work item of the intake's own project
        if value and value.project_id != self.instance.project_id:
            raise serializers.ValidationError("Work item must belong to the same project")
        return value

    def validate(self, attrs):
        """
        Validate that if status is being changed to accepted (1),
        the project has a default state to transition to.
        """

        if attrs.get("snoozed_till"):
            attrs["snoozed_till"] = (
                snooze_day_start(self.initial_data.get("snoozed_till"), self.instance.project_id)
                or attrs["snoozed_till"]
            )

        # Check if status is being updated to accepted
        if attrs.get("status") == 1:
            intake_issue = self.instance
            issue = intake_issue.issue

            # Check if issue is in TRIAGE state
            if issue.state and issue.state.group == StateGroup.TRIAGE.value:
                # Verify default state exists before allowing the update
                default_state = State.objects.filter(
                    workspace=intake_issue.workspace, project=intake_issue.project, default=True
                ).first()

                if not default_state:
                    raise serializers.ValidationError(
                        {"status": "Cannot accept intake issue: No default state found for the project"}
                    )

        return attrs

    @transaction.atomic
    def update(self, instance, validated_data):
        accepting = validated_data.get("status") == 1
        was_accepted = False
        if accepting:
            status = IntakeIssue.objects.select_for_update().values_list("status", flat=True).get(pk=instance.pk)
            was_accepted = status == 1
        instance = super().update(instance, validated_data)
        if accepting:
            issue = (
                Issue.objects.select_for_update(of=("self",))
                .select_related("state")
                .get(pk=instance.issue_id, project_id=instance.project_id, workspace_id=instance.workspace_id)
            )
            if issue.state and issue.state.group == StateGroup.TRIAGE:
                default_state = State.objects.filter(
                    workspace_id=instance.workspace_id, project_id=instance.project_id, default=True
                ).first()
                if not default_state:
                    raise serializers.ValidationError({"status": "Cannot accept intake issue: No default state found"})
                issue.state = default_state
                issue.save(update_fields=["state", "updated_at", "updated_by"])
            if not was_accepted:
                enroll_issue_sla(issue, timezone.now())
        return instance

    def to_representation(self, instance):
        # Pass the annotated fields to the Issue instance if they exist
        if hasattr(instance, "label_ids"):
            instance.issue.label_ids = instance.label_ids
        return super().to_representation(instance)


class IntakeIssueDetailSerializer(BaseSerializer):
    issue = IssueDetailSerializer(read_only=True)
    duplicate_issue_detail = IssueIntakeSerializer(read_only=True, source="duplicate_to")

    class Meta:
        model = IntakeIssue
        fields = [
            "id",
            "status",
            "duplicate_to",
            "snoozed_till",
            "duplicate_issue_detail",
            "source",
            "issue",
        ]
        read_only_fields = ["project", "workspace"]

    def to_representation(self, instance):
        # Pass the annotated fields to the Issue instance if they exist
        if hasattr(instance, "assignee_ids"):
            instance.issue.assignee_ids = instance.assignee_ids
        if hasattr(instance, "label_ids"):
            instance.issue.label_ids = instance.label_ids

        return super().to_representation(instance)


class IntakeIssueLiteSerializer(BaseSerializer):
    class Meta:
        model = IntakeIssue
        fields = ["id", "status", "duplicate_to", "snoozed_till", "source"]
        read_only_fields = fields


class IssueStateIntakeSerializer(BaseSerializer):
    state_detail = StateLiteSerializer(read_only=True, source="state")
    project_detail = ProjectLiteSerializer(read_only=True, source="project")
    label_details = LabelLiteSerializer(read_only=True, source="labels", many=True)
    assignee_details = UserLiteSerializer(read_only=True, source="assignees", many=True)
    sub_issues_count = serializers.IntegerField(read_only=True)
    issue_intake = IntakeIssueLiteSerializer(read_only=True, many=True)

    class Meta:
        model = Issue
        fields = "__all__"
        read_only_fields = ["milestone"]
