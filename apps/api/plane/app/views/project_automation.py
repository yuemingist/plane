# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from decimal import ROUND_HALF_UP, Decimal

from django.db.models import Avg, Count, DecimalField, F, Q, Window
from django.db.models.functions import RowNumber
from django.shortcuts import get_object_or_404
from rest_framework import status
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response

from plane.app.permissions import ROLE
from plane.app.permissions.project import ProjectSettingsSessionRequired
from plane.app.serializers.project_automation import (
    AutomationRunSerializer,
    ProjectAutomationListSerializer,
    ProjectAutomationRuleSerializer,
)
from plane.app.views.base import BaseAPIView
from plane.db.models import AutomationRun, AutomationRunStatus, ProjectAutomationRule, ProjectMember, WorkspaceMember


EMPTY_STATS = {
    "run_count": 0,
    "success_count": 0,
    "failure_count": 0,
    "success_rate": None,
    "failure_rate": None,
    "avg_duration_ms": None,
    "last_run_status": None,
    "last_run_at": None,
}


def two_decimal_places(value):
    return value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def automation_stats(rule_ids):
    partition = {"partition_by": [F("rule_id")]}
    rows = (
        AutomationRun.objects.filter(
            rule_id__in=rule_ids, status__in=(AutomationRunStatus.SUCCEEDED, AutomationRunStatus.FAILED)
        )
        .order_by()
        .annotate(
            success_count=Window(Count("id", filter=Q(status=AutomationRunStatus.SUCCEEDED)), **partition),
            failure_count=Window(Count("id", filter=Q(status=AutomationRunStatus.FAILED)), **partition),
            avg_duration_ms=Window(Avg("duration_ms", output_field=DecimalField()), **partition),
            position=Window(
                RowNumber(), order_by=[F("finished_at").desc(nulls_last=True), F("id").desc()], **partition
            ),
        )
        .filter(position=1)
        .values("rule_id", "success_count", "failure_count", "avg_duration_ms", "status", "finished_at")
    )
    result = {}
    for row in rows:
        success, failure, mean = row["success_count"], row["failure_count"], row["avg_duration_ms"]
        total = success + failure
        finished_at = row["finished_at"]
        result[row["rule_id"]] = {
            "run_count": total,
            "success_count": success,
            "failure_count": failure,
            "success_rate": two_decimal_places(Decimal(success * 100) / total),
            "failure_rate": two_decimal_places(Decimal(failure * 100) / total),
            "avg_duration_ms": two_decimal_places(mean) if mean is not None else None,
            "last_run_status": row["status"] if finished_at else None,
            "last_run_at": finished_at,
        }
    return result


class ProjectAutomationBase(BaseAPIView):
    permission_classes = [ProjectSettingsSessionRequired]

    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        member = (
            ProjectMember.objects.select_related("project")
            .filter(
                workspace__slug=kwargs["slug"],
                workspace_id=F("project__workspace_id"),
                project_id=kwargs["project_id"],
                project__archived_at__isnull=True,
                project__deleted_at__isnull=True,
                member=request.user,
                member__is_active=True,
                is_active=True,
            )
            .first()
        )
        if not member or (
            member.role != ROLE.ADMIN.value
            and not WorkspaceMember.objects.filter(
                workspace_id=member.workspace_id, member=request.user, is_active=True, role=ROLE.ADMIN.value
            ).exists()
        ):
            raise PermissionDenied()
        self.project = member.project

    def get_queryset(self):
        return ProjectAutomationRule.objects.filter(project=self.project, workspace_id=self.project.workspace_id)

    def serializer(self, *args, **kwargs):
        return ProjectAutomationRuleSerializer(*args, **kwargs, context={"project": self.project})


class ProjectAutomationList(ProjectAutomationBase):
    def get(self, request, **kwargs):
        rules = list(self.get_queryset())
        stats = automation_stats([rule.pk for rule in rules])
        for rule in rules:
            rule.stats = stats.get(rule.pk, EMPTY_STATS)
        return Response(ProjectAutomationListSerializer(rules, many=True).data)

    def post(self, request, **kwargs):
        serializer = self.serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        serializer.save(project=self.project, author_id=request.user.pk)
        return Response(serializer.data, status=status.HTTP_201_CREATED)


class ProjectAutomationDetail(ProjectAutomationBase):
    def get(self, request, rule_id, **kwargs):
        return Response(self.serializer(get_object_or_404(self.get_queryset(), pk=rule_id)).data)

    def patch(self, request, rule_id, **kwargs):
        rule = get_object_or_404(self.get_queryset(), pk=rule_id)
        serializer = self.serializer(rule, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save(author_id=request.user.pk)
        return Response(serializer.data)

    def delete(self, request, rule_id, **kwargs):
        rule = get_object_or_404(self.get_queryset(), pk=rule_id)
        # Keep execution history; pending workers cancel when the rule is no longer active.
        self.get_queryset().filter(pk=rule.pk).delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class ProjectAutomationRuns(ProjectAutomationBase):
    def get(self, request, rule_id, **kwargs):
        rule = get_object_or_404(self.get_queryset(), pk=rule_id)
        # Use the captured name from the triggering project, not the issue's current name or membership.
        runs = rule.runs.all()
        requested_status = request.query_params.getlist("status")
        if requested_status:
            if requested_status != [AutomationRunStatus.FAILED]:
                raise ValidationError({"status": ["Only a single status=failed is supported."]})
            runs = runs.filter(status=AutomationRunStatus.FAILED)
        return Response(AutomationRunSerializer(runs[:50], many=True).data)
