# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.db import transaction
from django.db.models import Func, F, OuterRef
from django.shortcuts import get_object_or_404
from django.utils import timezone
from drf_spectacular.utils import OpenApiRequest, OpenApiResponse, extend_schema
from rest_framework import serializers, status
from rest_framework.response import Response

from plane.api.serializers import IssueSerializer
from plane.api.views.base import BaseAPIView
from plane.app.permissions import ProjectEntityPermission
from plane.db.models import Issue, Milestone, Project
from plane.utils.openapi import DELETED_RESPONSE, INVALID_REQUEST_RESPONSE, PROJECT_ID_PARAMETER, WORKSPACE_SLUG_PARAMETER


class MilestoneAPISerializer(serializers.ModelSerializer):
    name = serializers.CharField(required=False)
    title = serializers.CharField(required=False, write_only=True)

    class Meta:
        model = Milestone
        fields = [
            "id",
            "name",
            "title",
            "description",
            "status",
            "start_date",
            "target_date",
            "project",
            "workspace",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["id", "project", "workspace", "created_at", "updated_at"]

    def validate(self, data):
        title = data.pop("title", None)
        if title and not data.get("name"):
            data["name"] = title
        if self.instance is None and not data.get("name"):
            raise serializers.ValidationError({"name": "Milestone name or title is required."})
        start_date = data.get("start_date", self.instance.start_date if self.instance else None)
        target_date = data.get("target_date", self.instance.target_date if self.instance else None)
        if start_date and target_date and start_date > target_date:
            raise serializers.ValidationError({"target_date": "Target date cannot precede start date."})
        return data

    def to_representation(self, instance):
        rep = super().to_representation(instance)
        rep["title"] = instance.name
        return rep


class WorkItemMilestoneLinkSerializer(serializers.Serializer):
    milestone_id = serializers.UUIDField(allow_null=True)


class MilestoneListCreateAPIEndpoint(BaseAPIView):
    """List paginated milestones or create a milestone in a project."""

    permission_classes = [ProjectEntityPermission]
    model = Milestone
    serializer_class = MilestoneAPISerializer
    use_read_replica = True

    def get_queryset(self):
        return (
            Milestone.objects.filter(
                workspace__slug=self.kwargs.get("slug"),
                project_id=self.kwargs.get("project_id"),
            )
            .order_by("-created_at")
        )

    @extend_schema(
        operation_id="list_milestones",
        summary="List milestones",
        tags=["Milestones"],
        parameters=[WORKSPACE_SLUG_PARAMETER, PROJECT_ID_PARAMETER],
        responses={200: OpenApiResponse(description="Milestones", response=MilestoneAPISerializer(many=True))},
    )
    def get(self, request, slug, project_id):
        return self.paginate(
            request=request,
            queryset=self.get_queryset(),
            on_results=lambda rows: MilestoneAPISerializer(rows, many=True).data,
        )

    @extend_schema(
        operation_id="create_milestone",
        summary="Create milestone",
        tags=["Milestones"],
        parameters=[WORKSPACE_SLUG_PARAMETER, PROJECT_ID_PARAMETER],
        request=OpenApiRequest(request=MilestoneAPISerializer),
        responses={201: MilestoneAPISerializer, 400: INVALID_REQUEST_RESPONSE},
    )
    def post(self, request, slug, project_id):
        project = get_object_or_404(Project, pk=project_id, workspace__slug=slug)
        serializer = MilestoneAPISerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        milestone = serializer.save(
            project_id=project.id,
            workspace_id=project.workspace_id,
            created_by_id=request.user.id,
            updated_by_id=request.user.id,
        )
        return Response(MilestoneAPISerializer(milestone).data, status=status.HTTP_201_CREATED)


class MilestoneDetailAPIEndpoint(BaseAPIView):
    """Retrieve, update, or delete a milestone in a project."""

    permission_classes = [ProjectEntityPermission]
    model = Milestone
    serializer_class = MilestoneAPISerializer
    use_read_replica = True

    def get_queryset(self):
        return Milestone.objects.filter(
            workspace__slug=self.kwargs.get("slug"),
            project_id=self.kwargs.get("project_id"),
        )

    @extend_schema(
        operation_id="retrieve_milestone",
        summary="Retrieve milestone",
        tags=["Milestones"],
        responses={200: MilestoneAPISerializer},
    )
    def get(self, request, slug, project_id, pk):
        milestone = get_object_or_404(self.get_queryset(), pk=pk)
        return Response(MilestoneAPISerializer(milestone).data, status=status.HTTP_200_OK)

    @extend_schema(
        operation_id="update_milestone",
        summary="Update milestone",
        tags=["Milestones"],
        request=OpenApiRequest(request=MilestoneAPISerializer),
        responses={200: MilestoneAPISerializer, 400: INVALID_REQUEST_RESPONSE},
    )
    @transaction.atomic
    def patch(self, request, slug, project_id, pk):
        milestone = get_object_or_404(self.get_queryset().select_for_update(of=("self",)), pk=pk)
        serializer = MilestoneAPISerializer(milestone, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save(updated_by_id=request.user.id)
        return Response(serializer.data, status=status.HTTP_200_OK)

    @extend_schema(
        operation_id="delete_milestone",
        summary="Delete milestone",
        tags=["Milestones"],
        responses={204: DELETED_RESPONSE},
    )
    @transaction.atomic
    def delete(self, request, slug, project_id, pk):
        milestone = get_object_or_404(self.get_queryset().select_for_update(of=("self",)), pk=pk)
        Issue.all_objects.filter(
            milestone=milestone,
            project_id=project_id,
            workspace__slug=slug,
        ).update(milestone=None)
        milestone.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class MilestoneWorkItemListAPIEndpoint(BaseAPIView):
    """List work items attached to a milestone."""

    permission_classes = [ProjectEntityPermission]
    use_read_replica = True

    @extend_schema(
        operation_id="list_milestone_work_items",
        summary="List milestone work items",
        tags=["Milestones"],
        responses={200: IssueSerializer(many=True)},
    )
    def get(self, request, slug, project_id, milestone_id):
        get_object_or_404(Milestone, pk=milestone_id, workspace__slug=slug, project_id=project_id)
        queryset = (
            Issue.issue_objects.annotate(
                sub_issues_count=Issue.issue_objects.filter(parent=OuterRef("id"))
                .order_by()
                .annotate(count=Func(F("id"), function="Count"))
                .values("count")
            )
            .filter(workspace__slug=slug, project_id=project_id, milestone_id=milestone_id)
            .select_related("project", "workspace", "state", "parent")
            .prefetch_related("assignees", "labels")
            .order_by("-created_at")
        )
        return self.paginate(
            request=request,
            queryset=queryset,
            on_results=lambda rows: IssueSerializer(rows, many=True, context={"request": request}).data,
        )


class WorkItemMilestoneAPIEndpoint(BaseAPIView):
    """Read or set milestone association on a work item."""

    permission_classes = [ProjectEntityPermission]

    def get(self, request, slug, project_id, issue_id):
        issue = get_object_or_404(Issue.issue_objects, pk=issue_id, workspace__slug=slug, project_id=project_id)
        return Response({"issue_id": str(issue.id), "milestone_id": str(issue.milestone_id) if issue.milestone_id else None})

    @transaction.atomic
    def put(self, request, slug, project_id, issue_id):
        serializer = WorkItemMilestoneLinkSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        milestone_id = serializer.validated_data["milestone_id"]
        if milestone_id is not None:
            get_object_or_404(
                Milestone.objects.select_for_update(of=("self",)),
                pk=milestone_id,
                workspace__slug=slug,
                project_id=project_id,
            )
        issue = get_object_or_404(
            Issue.issue_objects.select_for_update(of=("self",)),
            pk=issue_id,
            workspace__slug=slug,
            project_id=project_id,
        )
        if issue.milestone_id != milestone_id:
            Issue.issue_objects.filter(pk=issue.id).update(
                milestone_id=milestone_id,
                updated_at=timezone.now(),
                updated_by=request.user,
            )
        return Response({"issue_id": str(issue.id), "milestone_id": str(milestone_id) if milestone_id else None})
