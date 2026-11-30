# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from collections import defaultdict, Counter

from django.db.models import Count, Exists, F, OuterRef, Sum, Value
from django.db.models.functions import Coalesce
from rest_framework import serializers
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response

from plane.app.permissions import ROLE
from plane.app.serializers.issue_time_log import DateRangeSerializer
from plane.app.views.base import BaseAPIView
from plane.db.models import (
    Issue,
    IssueProperty,
    IssuePropertyType,
    IssuePropertyValue,
    IssueTimeLog,
    IssueTypeIssueProperty,
    Project,
    ProjectMember,
    StateGroup,
    WorkspaceMember,
)

REPORT_ROLES = (ROLE.ADMIN.value, ROLE.MEMBER.value)


class ReportQuerySerializer(DateRangeSerializer):
    project_id = serializers.UUIDField(required=False)


def dropdown_breakdown(issues, projects):
    definitions = {}
    properties = IssueProperty.objects.filter(
        project_id__in=projects,
        project__is_issue_type_enabled=True,
        property_type=IssuePropertyType.OPTION,
        is_active=True,
    ).order_by("name", "id")
    for prop in properties.values("id", "name", "settings"):
        options = {
            str(option["id"]): option["name"]
            for option in (prop["settings"] or {}).get("options", [])
            if isinstance(option, dict) and option.get("id") is not None and option.get("name")
        }
        if options:
            definitions[prop["id"]] = (prop["name"], options)
    if not definitions:
        return []

    binding = IssueTypeIssueProperty.objects.filter(
        issue_type_id=OuterRef("issue__type_id"), issue_property_id=OuterRef("issue_property_id")
    )
    option_counts = (
        IssuePropertyValue.objects.filter(
            issue_id__in=issues.values("pk"),
            issue_property_id__in=definitions,
            issue_property__project_id=F("issue__project_id"),
        )
        .filter(Exists(binding))
        .order_by()
        .values("issue_property_id", "value")
        .annotate(count=Count("id"))
    )
    counts_by_property = defaultdict(Counter)
    # Aggregate equal JSON values in SQL first. Expand a multi-select only here,
    # checking each known option once per issue (duplicate array values are possible).
    for row in option_counts.iterator(chunk_size=500):
        prop_id, value = row["issue_property_id"], row["value"]
        known = definitions[prop_id][1]
        selected = value if isinstance(value, list) else [value]
        for choice in {str(option) for option in selected if type(option) in (str, int)} & known.keys():
            counts_by_property[prop_id][choice] += row["count"]

    return [
        {
            "property_id": prop_id,
            "property_name": name,
            "options": [
                {"option_name": option, "count": counts_by_property[prop_id][key]} for key, option in options.items()
            ],
        }
        for prop_id, (name, options) in definitions.items()
    ]


class M2ReportSummary(BaseAPIView):
    def get(self, request, slug):
        workspace_id = (
            WorkspaceMember.objects.filter(
                workspace__slug=slug, member=request.user, is_active=True, role__in=REPORT_ROLES
            )
            .values_list("workspace_id", flat=True)
            .first()
        )
        if not workspace_id:
            raise PermissionDenied()

        params = ReportQuerySerializer(data=request.query_params)
        params.is_valid(raise_exception=True)
        memberships = ProjectMember.objects.filter(
            workspace_id=workspace_id, member=request.user, is_active=True, role__in=REPORT_ROLES
        )
        projects = Project.objects.filter(
            workspace_id=workspace_id, archived_at__isnull=True, id__in=memberships.values("project_id")
        )
        if project_id := params.validated_data.get("project_id"):
            projects = projects.filter(pk=project_id)
            if not projects.exists():
                raise PermissionDenied()

        project_ids = projects.order_by().values("pk")
        # Include archived work items in historical reports, but not intake, drafts or deleted rows.
        scoped_issues = (
            Issue.objects.filter(workspace_id=workspace_id, project_id__in=project_ids, is_draft=False)
            .exclude(state__group=StateGroup.TRIAGE)
            .order_by()
        )
        issues = params.filter_dates(scoped_issues, field="created_at__date")
        timelogs = params.filter_dates(
            IssueTimeLog.objects.filter(
                workspace_id=workspace_id,
                issue_id__in=scoped_issues.values("pk"),
                project_id=F("issue__project_id"),
            )
        )

        return Response(
            {
                "issues_by_type": list(
                    issues.values("type_id", type_name=F("type__name"))
                    .annotate(count=Count("pk"))
                    .order_by("type_name", "type_id")
                ),
                "issues_by_state_group": list(
                    issues.values(group=Coalesce("state__group", Value("unassigned")))
                    .annotate(count=Count("pk"))
                    .order_by("group")
                ),
                "property_breakdown": dropdown_breakdown(issues, project_ids),
                "timelog_by_type": list(
                    timelogs.values(type_id=F("issue__type_id"), type_name=F("issue__type__name"))
                    .annotate(total_minutes=Sum("duration_minutes"))
                    .order_by("type_name", "type_id")
                ),
                "timelog_by_day": list(
                    timelogs.values("date").annotate(total_minutes=Sum("duration_minutes")).order_by("date")
                ),
            }
        )
