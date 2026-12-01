# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.db import transaction
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import serializers, status
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response

from plane.app.permissions import ROLE
from plane.app.views.base import BaseAPIView
from plane.db.models import Milestone, Issue
from plane.utils.project_issue_summary import progress_counts, project_membership, visible_project_issues


class MilestoneSerializer(serializers.ModelSerializer):
    progress = serializers.DictField(read_only=True)

    class Meta:
        model = Milestone
        fields = ("id", "name", "description", "status", "start_date", "target_date", "progress")

    def validate(self, data):
        start_date = data.get("start_date", self.instance.start_date if self.instance else None)
        target_date = data.get("target_date", self.instance.target_date if self.instance else None)
        if start_date and target_date and start_date > target_date:
            raise serializers.ValidationError({"target_date": "Target date cannot precede start date."})
        return data


class MilestoneAssociationInput(serializers.Serializer):
    milestone_id = serializers.UUIDField(allow_null=True)


class ProjectMilestoneEndpoint(BaseAPIView):
    def scope(self, request, slug, project_id, *, write=False):
        membership = project_membership(request.user, slug, project_id)
        if write and membership.role == ROLE.GUEST.value:
            raise PermissionDenied("Only a project admin or member can manage milestones.")
        milestones = Milestone.objects.filter(project_id=project_id, workspace_id=membership.workspace_id)
        return membership, milestones

    @staticmethod
    def serialize(membership, milestones, *, many=False):
        rows = list(milestones) if many else [milestones]
        counts = progress_counts()
        grouped = visible_project_issues(membership).filter(milestone_id__in=[row.id for row in rows]).order_by()
        by_id = {row.pop("milestone_id"): row for row in grouped.values("milestone_id").annotate(**counts)}
        zero = dict.fromkeys(counts, 0)
        for row in rows:
            row.progress = by_id.get(row.id, zero)
        return MilestoneSerializer(rows if many else milestones, many=many).data


class MilestoneCollectionEndpoint(ProjectMilestoneEndpoint):
    def get(self, request, slug, project_id):
        membership, milestones = self.scope(request, slug, project_id)
        return Response(self.serialize(membership, milestones, many=True))

    def post(self, request, slug, project_id):
        membership, _ = self.scope(request, slug, project_id, write=True)
        serializer = MilestoneSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        milestone = serializer.save(project=membership.project, created_by_id=request.user.id)
        return Response(self.serialize(membership, milestone), status=status.HTTP_201_CREATED)


class MilestoneDetailEndpoint(ProjectMilestoneEndpoint):
    def get(self, request, slug, project_id, milestone_id):
        membership, milestones = self.scope(request, slug, project_id)
        return Response(self.serialize(membership, get_object_or_404(milestones, pk=milestone_id)))

    @transaction.atomic
    def patch(self, request, slug, project_id, milestone_id):
        membership, milestones = self.scope(request, slug, project_id, write=True)
        milestone = get_object_or_404(milestones.select_for_update(of=("self",)), pk=milestone_id)
        serializer = MilestoneSerializer(milestone, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        return Response(self.serialize(membership, serializer.save()))

    @transaction.atomic
    def delete(self, request, slug, project_id, milestone_id):
        membership, milestones = self.scope(request, slug, project_id, write=True)
        milestone = get_object_or_404(milestones.select_for_update(of=("self",)), pk=milestone_id)
        # Keep the work items (including archived ones) and clear their FK synchronously.
        Issue.all_objects.filter(
            milestone=milestone, project_id=project_id, workspace_id=membership.workspace_id
        ).update(
            milestone=None,
        )
        milestones.filter(pk=milestone.id).delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class IssueMilestoneEndpoint(ProjectMilestoneEndpoint):
    def get(self, request, slug, project_id, issue_id):
        membership, milestones = self.scope(request, slug, project_id)
        issue = get_object_or_404(visible_project_issues(membership, include_archived=True), pk=issue_id)
        milestone_id = issue.milestone_id if milestones.filter(id=issue.milestone_id).exists() else None
        return Response({"milestone_id": milestone_id})

    @transaction.atomic
    def put(self, request, slug, project_id, issue_id):
        membership, milestones = self.scope(request, slug, project_id, write=True)
        serializer = MilestoneAssociationInput(data=request.data)
        serializer.is_valid(raise_exception=True)
        milestone_id = serializer.validated_data["milestone_id"]
        # Same lock order as deletion: milestone, then issue.
        if milestone_id is not None:
            get_object_or_404(milestones.select_for_update(of=("self",)), pk=milestone_id)
        issues = visible_project_issues(membership)
        issue = get_object_or_404(issues.select_for_update(of=("self",)), pk=issue_id)
        if issue.milestone_id != milestone_id:
            issues.filter(pk=issue.id).update(
                milestone_id=milestone_id, updated_at=timezone.now(), updated_by=request.user
            )
        return Response({"milestone_id": milestone_id})
