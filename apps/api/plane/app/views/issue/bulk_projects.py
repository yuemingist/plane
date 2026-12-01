# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.db import DatabaseError, transaction
from django.db.models import Q
from rest_framework import serializers
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response

from plane.app.permissions import ROLE
from plane.app.views.base import BaseAPIView
from plane.app.views.bulk_edit import MAX_BULK_ISSUES
from plane.db.models import DeployBoard, Issue, Project, ProjectMember
from plane.utils.bulk_issue_projects import BulkItemRejected, ProjectItemMapping, lock_project_for_sequence
from plane.utils.exception_logger import log_exception


class BulkCopyInput(serializers.Serializer):
    issue_ids = serializers.ListField(child=serializers.UUIDField(), allow_empty=False, max_length=MAX_BULK_ISSUES)
    target_project_id = serializers.UUIDField(required=False)


class BulkCopyIssuesEndpoint(BaseAPIView):
    def projects(self, slug, source_id, target_id):
        projects = {
            member.project_id: member.project
            for member in ProjectMember.objects.filter(
                workspace__slug=slug,
                project__workspace__slug=slug,
                project_id__in=[source_id, target_id],
                project__archived_at__isnull=True,
                project__deleted_at__isnull=True,
                member=self.request.user,
                is_active=True,
                role__in=[ROLE.ADMIN.value, ROLE.MEMBER.value],
            ).select_related("project")
        }
        if source_id not in projects or target_id not in projects:
            raise PermissionDenied("An active Admin or Member role is required on both projects.")
        return projects[source_id], projects[target_id]

    @staticmethod
    def is_published(target):
        return DeployBoard.objects.filter(
            Q(project_id=target.id) | Q(entity_identifier=target.id),
            workspace_id=target.workspace_id,
            entity_name="project",
        ).exists()

    def post(self, request, slug, project_id):
        serializer = BulkCopyInput(data=request.data)
        serializer.is_valid(raise_exception=True)
        target_id = serializer.validated_data.get("target_project_id", project_id)
        source, target = self.projects(slug, project_id, target_id)
        cross_project = source.id != target.id
        if cross_project and self.is_published(target):
            raise PermissionDenied("Cannot copy work items into a published project.")

        issue_ids = list(dict.fromkeys(serializer.validated_data["issue_ids"]))
        source_issues = Issue.issue_objects.filter(project_id=source.id, workspace_id=source.workspace_id)
        mapping = ProjectItemMapping(source, target, request.user)
        created, failed = [], []
        for issue_id in issue_ids:
            try:
                with transaction.atomic():
                    lock_project_for_sequence(target.id)
                    if cross_project:
                        # A concurrent publish binds to the target via its foreign key.
                        if not Project.objects.select_for_update().filter(pk=target.id, archived_at=None).exists():
                            raise BulkItemRejected("target_unavailable")
                        if self.is_published(target):
                            raise BulkItemRejected("target_published")
                    item = source_issues.select_related("state").filter(id=issue_id).first()
                    if not item:
                        raise BulkItemRejected("not_found")
                    clone = mapping.copy(item)
                created.append({"source_id": issue_id, "new_issue_id": clone.id, "sequence_id": clone.sequence_id})
            except BulkItemRejected as exc:
                failed.append({"issue_id": issue_id, "reason": str(exc)})
            except DatabaseError as exc:
                log_exception(exc)
                failed.append({"issue_id": issue_id, "reason": "copy_failed"})
        return Response({"created": created, "failed": failed})
