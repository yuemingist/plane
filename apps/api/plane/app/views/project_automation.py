# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.shortcuts import get_object_or_404
from rest_framework import status
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response

from plane.app.permissions import ROLE
from plane.app.serializers.project_automation import AutomationRunSerializer, ProjectAutomationRuleSerializer
from plane.app.views.base import BaseAPIView
from plane.db.models import ProjectAutomationRule, ProjectMember, WorkspaceMember


class ProjectAutomationBase(BaseAPIView):
    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        member = (
            ProjectMember.objects.select_related("project")
            .filter(
                workspace__slug=kwargs["slug"],
                project_id=kwargs["project_id"],
                project__archived_at__isnull=True,
                member=request.user,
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
        return Response(self.serializer(self.get_queryset(), many=True).data)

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
        runs = rule.runs.all()[:50]
        return Response(AutomationRunSerializer(runs, many=True).data)
