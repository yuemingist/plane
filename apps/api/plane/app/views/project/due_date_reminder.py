# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.db import transaction
from django.shortcuts import get_object_or_404
from rest_framework import status
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response

from plane.app.permissions import ROLE
from plane.app.serializers.due_date_reminder import ProjectDueDateReminderSettingSerializer
from plane.app.views.base import BaseAPIView
from plane.db.models import Project, ProjectDueDateReminderSetting
from plane.utils.project_issue_summary import active_issue_project_members

DEFAULT_SETTING_PAYLOAD = {
    "enabled": False,
    "lead_days": 1,
    "in_app_enabled": True,
    "email_enabled": False,
}


class ProjectDueDateReminderSettingEndpoint(BaseAPIView):
    def _get_direct_admin_project(self, request, slug, project_id, *, lock=False):
        membership = (
            active_issue_project_members(
                request.user,
                slug=slug,
                project_id=project_id,
                roles=(ROLE.ADMIN.value,),
            )
            .select_related("project")
            .first()
        )
        if not membership:
            raise PermissionDenied("Only a direct project admin can manage due date reminder settings.")
        if not lock:
            return membership.project
        return get_object_or_404(
            Project.objects.using("default").select_for_update(of=("self",)),
            pk=project_id,
            workspace_id=membership.workspace_id,
            archived_at__isnull=True,
            deleted_at__isnull=True,
        )

    def get(self, request, slug, project_id):
        project = self._get_direct_admin_project(request, slug, project_id)
        setting = (
            ProjectDueDateReminderSetting.objects.using("default")
            .filter(
                project=project,
                workspace_id=project.workspace_id,
                deleted_at__isnull=True,
            )
            .first()
        )
        if setting is None:
            return Response(dict(DEFAULT_SETTING_PAYLOAD), status=status.HTTP_200_OK)
        return Response(ProjectDueDateReminderSettingSerializer(setting).data, status=status.HTTP_200_OK)

    @transaction.atomic
    def patch(self, request, slug, project_id):
        project = self._get_direct_admin_project(request, slug, project_id, lock=True)
        setting, _ = ProjectDueDateReminderSetting.objects.select_for_update().get_or_create(
            project=project,
            defaults={
                "workspace_id": project.workspace_id,
                "created_by_id": request.user.id,
                "updated_by_id": request.user.id,
            },
        )
        serializer = ProjectDueDateReminderSettingSerializer(setting, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save(updated_by_id=request.user.id)
        return Response(serializer.data, status=status.HTTP_200_OK)
