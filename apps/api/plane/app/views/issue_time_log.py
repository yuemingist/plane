# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.db.models import F, Sum
from django.shortcuts import get_object_or_404
from rest_framework import status
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response

from plane.app.permissions import ROLE, issue_hidden_from_guest
from plane.app.serializers.issue_time_log import DateRangeSerializer, IssueTimeLogSerializer
from plane.app.views.base import BaseAPIView
from plane.db.models import Issue, IssueTimeLog, ProjectMember


class IssueTimeLogBase(BaseAPIView):
    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        slug, project_id, issue_id = (kwargs[key] for key in ("slug", "project_id", "issue_id"))
        member = (
            ProjectMember.objects.select_related("project")
            .filter(
                workspace__slug=slug,
                project_id=project_id,
                project__archived_at__isnull=True,
                member=request.user,
                is_active=True,
                role__in=[role.value for role in ROLE],
            )
            .first()
        )
        if not member:
            raise PermissionDenied()
        if not member.project.is_time_tracking_enabled:
            raise PermissionDenied("Time tracking is disabled for this project.")
        if issue_hidden_from_guest(request, slug, project_id, issue_id):
            raise PermissionDenied("You are not allowed to view this work item.")
        self.role = member.role
        self.issue = get_object_or_404(Issue.objects, pk=issue_id, project_id=project_id, workspace__slug=slug)
        self.project = member.project

    def get_queryset(self):
        return IssueTimeLog.objects.filter(
            issue_id=self.issue.pk, project_id=self.issue.project_id, workspace_id=self.issue.workspace_id
        )

    def check_can_write(self, entry=None):
        if self.role == ROLE.GUEST.value:
            raise PermissionDenied()
        if entry is not None and self.role != ROLE.ADMIN.value and entry.created_by_id != self.request.user.pk:
            raise PermissionDenied()


class IssueTimeLogList(IssueTimeLogBase):
    def get(self, request, **kwargs):
        return Response(IssueTimeLogSerializer(self.get_queryset(), many=True).data)

    def post(self, request, **kwargs):
        self.check_can_write()
        serializer = IssueTimeLogSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        entry = IssueTimeLog(issue=self.issue, project=self.project, **serializer.validated_data)
        entry.save(created_by_id=request.user.pk)
        return Response(IssueTimeLogSerializer(entry).data, status=status.HTTP_201_CREATED)


class IssueTimeLogDetail(IssueTimeLogBase):
    def patch(self, request, time_log_id, **kwargs):
        self.check_can_write()
        entry = get_object_or_404(self.get_queryset(), pk=time_log_id)
        self.check_can_write(entry)
        serializer = IssueTimeLogSerializer(entry, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        for key, value in serializer.validated_data.items():
            setattr(entry, key, value)
        if serializer.validated_data:
            entry.updated_by = request.user
            entry.save(
                disable_auto_set_user=True,
                update_fields=[*serializer.validated_data, "updated_by", "updated_at"],
            )
        return Response(IssueTimeLogSerializer(entry).data)

    def delete(self, request, time_log_id, **kwargs):
        self.check_can_write()
        entry = get_object_or_404(self.get_queryset(), pk=time_log_id)
        self.check_can_write(entry)
        # No children to cascade. Restrict the soft-delete to this scoped row.
        self.get_queryset().filter(pk=entry.pk).delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class IssueTimeLogSummary(IssueTimeLogBase):
    def get(self, request, **kwargs):
        params = DateRangeSerializer(data=request.query_params)
        params.is_valid(raise_exception=True)
        logs = params.filter_dates(self.get_queryset())
        by_day = list(logs.values("date").annotate(total_minutes=Sum("duration_minutes")).order_by("date"))
        by_member = list(
            logs.values(member_id=F("created_by_id"), display_name=F("created_by__display_name"))
            .annotate(total_minutes=Sum("duration_minutes"))
            .order_by("display_name", "member_id")
        )
        return Response(
            {"total_minutes": sum(row["total_minutes"] for row in by_day), "by_day": by_day, "by_member": by_member}
        )
