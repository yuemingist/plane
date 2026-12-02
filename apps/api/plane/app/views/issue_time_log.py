# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.db.models import Count, F, Sum
from django.shortcuts import get_object_or_404
from rest_framework import status
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response

from plane.app.permissions import ROLE
from plane.app.serializers.issue_time_log import IssueTimeLogSerializer
from plane.app.views.base import BaseAPIView
from plane.db.models import Issue, IssueTimeLog
from plane.utils.reporting import (
    ALL_ROLES,
    PAGE_FIELDS,
    TIME_FIELDS,
    Keyset,
    ReportErrorsMixin,
    apply_time_filters,
    choice,
    issue_base,
    params_object,
    project_memberships,
    projects_for,
    query_budget,
    time_filters,
    time_log_scope,
    workspace_membership,
)


class IssueTimeLogBase(BaseAPIView):
    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        slug, project_id, issue_id = (kwargs[key] for key in ("slug", "project_id", "issue_id"))
        workspace_member = workspace_membership(request.user, slug, ALL_ROLES)
        member = (
            project_memberships(workspace_member.workspace_id, request.user.pk, ALL_ROLES)
            .select_related("project")
            .filter(project_id=project_id)
            .first()
        )
        if not member:
            raise PermissionDenied()
        if not member.project.is_time_tracking_enabled:
            raise PermissionDenied("Time tracking is disabled for this project.")
        self.role = min(member.role, ROLE.GUEST.value) if workspace_member.role == ROLE.GUEST.value else member.role
        issues = Issue.objects.filter(pk=issue_id, project_id=project_id, workspace_id=workspace_member.workspace_id)
        if self.role == ROLE.GUEST.value and not member.project.guest_view_all_features:
            self.issue = issues.filter(created_by=request.user).first()
            if self.issue is None:
                raise PermissionDenied("You are not allowed to view this work item.")
        else:
            self.issue = get_object_or_404(issues)
        self.project = member.project

    def get_queryset(self):
        return IssueTimeLog.objects.filter(
            issue_id=self.issue.pk, project_id=self.issue.project_id, workspace_id=self.issue.workspace_id
        )

    def filtered_queryset(self, request):
        filters = time_filters(params_object(request.query_params, TIME_FIELDS))
        return apply_time_filters(self.get_queryset(), filters)

    def check_can_write(self, entry=None):
        if self.role == ROLE.GUEST.value:
            raise PermissionDenied()
        if entry is not None and self.role != ROLE.ADMIN.value and entry.created_by_id != self.request.user.pk:
            raise PermissionDenied()


class IssueTimeLogList(IssueTimeLogBase):
    def get(self, request, **kwargs):
        return Response(IssueTimeLogSerializer(self.filtered_queryset(request), many=True).data)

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
        logs = self.filtered_queryset(request)
        by_day = list(logs.values("date").annotate(total_minutes=Sum("duration_minutes")).order_by("date"))
        by_member = list(
            logs.values(member_id=F("created_by_id"), display_name=F("created_by__display_name"))
            .annotate(total_minutes=Sum("duration_minutes"))
            .order_by("display_name", "member_id")
        )
        return Response(
            {"total_minutes": sum(row["total_minutes"] for row in by_day), "by_day": by_day, "by_member": by_member}
        )


WORKLOG_GROUPS = {
    "project": ("project_id", "project__name"),
    "member": ("created_by_id", "created_by__display_name"),
    "day": ("date", "date"),
    "issue": ("issue_id", "issue__name"),
}


def log_row(row):
    return dict(IssueTimeLogSerializer(row).data) | {
        "project_id": row.project_id,
        "project_name": row.project.name,
        "issue_id": row.issue_id,
        "issue_identifier": f"{row.project.identifier}-{row.issue.sequence_id}",
        "issue_name": row.issue.name,
        "created_by_display_name": row.created_by.display_name if row.created_by_id else None,
    }


class ScopedTimeLogs(ReportErrorsMixin, BaseAPIView):
    summary = False

    def get(self, request, slug, project_id=None):
        member = workspace_membership(request.user, slug)
        fields = TIME_FIELDS | PAGE_FIELDS
        if project_id is None:
            fields |= {"project_ids"}
        if self.summary:
            fields |= {"group_by"}
        params = params_object(request.query_params, fields)
        filters = time_filters(params)
        group = choice(params.get("group_by", "member"), WORKLOG_GROUPS, "group_by") if self.summary else None
        page = Keyset(params, [request.path, member.workspace_id, member.member_id, filters, group])
        with query_budget():
            projects = projects_for(member, [str(project_id)] if project_id else filters.get("project_ids"))
            issues = issue_base(member.workspace_id, projects.values("pk"))
            logs = apply_time_filters(time_log_scope(member.workspace_id, issues), filters)
            if not self.summary:
                return Response(
                    page.queryset(
                        logs.select_related("project", "issue", "created_by"),
                        [("date", True), ("created_at", True), ("id", True)],
                        lambda row: (row.date, row.created_at, row.id),
                        log_row,
                    )
                )
            totals = logs.aggregate(total_minutes=Sum("duration_minutes", default=0), total_entries=Count("pk"))
            field, label = WORKLOG_GROUPS[group]
            buckets = logs.values(bucket_key=F(field), bucket_label=F(label)).annotate(
                total_minutes=Sum("duration_minutes"), entry_count=Count("pk")
            )
            return Response(
                totals
                | {
                    "group_by": group,
                    "buckets": page.queryset(
                        buckets,
                        [("bucket_key", False)],
                        lambda row: [row["bucket_key"]],
                        lambda row: {
                            "bucket": {"key": row["bucket_key"], "label": row["bucket_label"]},
                            "total_minutes": row["total_minutes"],
                            "entry_count": row["entry_count"],
                        },
                    ),
                }
            )
