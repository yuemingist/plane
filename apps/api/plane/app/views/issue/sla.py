# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.db import transaction
from django.shortcuts import get_object_or_404
from rest_framework import serializers
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response

from plane.app.permissions import ROLE
from plane.app.views.base import BaseAPIView
from plane.db.models import Issue, Project, ProjectSLAPolicy
from plane.utils.issue_sla import serialize_issue_sla
from plane.utils.project_issue_summary import project_membership, visible_project_issues

PRIORITIES = frozenset(dict(Issue.PRIORITY_CHOICES))
HOUR_FIELDS = {"response_hours", "resolution_hours"}


class PolicyInput(serializers.Serializer):
    enabled = serializers.BooleanField()
    targets = serializers.DictField()

    def validate_targets(self, targets):
        if set(targets) - PRIORITIES:
            raise serializers.ValidationError("Unknown priority in SLA targets.")
        for priority, values in targets.items():
            if not isinstance(values, dict) or set(values) != HOUR_FIELDS:
                raise serializers.ValidationError(
                    {priority: "Set response_hours and resolution_hours for this priority."}
                )
            for name, hours in values.items():
                if hours is not None and (type(hours) is not int or not 1 <= hours <= 8760):
                    raise serializers.ValidationError({priority: {name: "Use null or an integer from 1 to 8760."}})
        return targets


class ProjectSLAPolicyEndpoint(BaseAPIView):
    @staticmethod
    def data(policy):
        if not policy:
            return {"enabled": False, "targets": {}, "revision": 0}
        return {"enabled": policy.enabled, "targets": policy.targets, "revision": policy.revision}

    def get(self, request, slug, project_id):
        membership = project_membership(request.user, slug, project_id)
        return Response(
            self.data(
                ProjectSLAPolicy.objects.filter(
                    project_id=project_id,
                    workspace_id=membership.workspace_id,
                ).first()
            )
        )

    @transaction.atomic
    def put(self, request, slug, project_id):
        membership = project_membership(request.user, slug, project_id)
        if membership.role != ROLE.ADMIN.value:
            raise PermissionDenied("Only a project admin can change SLA settings.")
        serializer = PolicyInput(data=request.data)
        serializer.is_valid(raise_exception=True)
        project = get_object_or_404(
            Project.objects.select_for_update(of=("self",)),
            pk=project_id,
            workspace_id=membership.workspace_id,
            archived_at__isnull=True,
        )
        values = serializer.validated_data
        policy = ProjectSLAPolicy.objects.filter(project=project, workspace_id=membership.workspace_id).first()
        if not policy:
            policy = ProjectSLAPolicy.objects.create(project=project, **values)
        elif policy.enabled != values["enabled"] or policy.targets != values["targets"]:
            policy.enabled = values["enabled"]
            policy.targets = values["targets"]
            policy.revision += 1
            policy.save(update_fields=["enabled", "targets", "revision", "updated_at", "updated_by"])
        return Response(self.data(policy))


class IssueSLAEndpoint(BaseAPIView):
    def get(self, request, slug, project_id, issue_id):
        membership = project_membership(request.user, slug, project_id)
        issue = get_object_or_404(
            visible_project_issues(membership, include_archived=True).select_related("sla_record"), pk=issue_id
        )
        return Response({"sla": serialize_issue_sla(issue)})
