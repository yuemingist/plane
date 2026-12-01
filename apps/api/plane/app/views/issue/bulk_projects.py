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
from plane.db.models import DeployBoard, Project, ProjectMember
from plane.utils.bulk_issue_projects import (
    BulkItemRejected,
    ProjectItemMapping,
    lock_project_for_sequence,
    locked_tree,
    scoped_issues,
)
from plane.utils.exception_logger import log_exception
from plane.utils.project_issue_lock import exclusive_project_issue_scope


class BulkCopyInput(serializers.Serializer):
    issue_ids = serializers.ListField(child=serializers.UUIDField(), allow_empty=False, max_length=MAX_BULK_ISSUES)
    target_project_id = serializers.UUIDField(required=False)


class BulkTransferInput(BulkCopyInput):
    target_project_id = serializers.UUIDField()


class BulkProjectIssuesEndpoint(BaseAPIView):
    is_transfer = False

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
        serializer = (BulkTransferInput if self.is_transfer else BulkCopyInput)(data=request.data)
        serializer.is_valid(raise_exception=True)
        target_id = serializer.validated_data.get("target_project_id", project_id)
        source, target = self.projects(slug, project_id, target_id)
        if self.is_transfer and source.id == target.id:
            raise serializers.ValidationError({"target_project_id": "Choose a different project."})
        if source.id != target.id and self.is_published(target):
            raise PermissionDenied("Cannot copy or transfer work items into a published project.")

        issue_ids = list(dict.fromkeys(serializer.validated_data["issue_ids"]))
        source_issues = scoped_issues(source)
        parents = dict(source_issues.filter(id__in=issue_ids).values_list("id", "parent_id"))
        copy_mapping = None if self.is_transfer else ProjectItemMapping(source, target, request.user)
        created, failed, transferred_ids = [], {}, set()
        for issue_id in issue_ids:
            if issue_id not in parents:
                failed[issue_id] = "not_found"
                continue
            if self.is_transfer and parents[issue_id] is not None:
                # Process roots first, regardless of the ordering of the input.
                continue
            try:
                with write_scope(source.id, target.id, self.is_transfer):
                    lock_project_for_sequence(target.id)
                    if self.is_transfer:
                        # Authorization may have changed while waiting for the exclusive lock.
                        self.projects(slug, source.id, target.id)
                    if source.id != target.id:
                        # A concurrent publish binds to the target via its foreign key.
                        if not Project.objects.select_for_update().filter(pk=target.id, archived_at=None).exists():
                            raise BulkItemRejected("target_unavailable")
                        if self.is_published(target):
                            raise BulkItemRejected("target_published")
                    item = (
                        source_issues.select_for_update(of=("self",))
                        .select_related("state")
                        .filter(id=issue_id)
                        .first()
                    )
                    if not item:
                        raise BulkItemRejected("not_found")
                    if self.is_transfer:
                        if item.parent_id:
                            raise BulkItemRejected("parent_not_selected")
                        tree = locked_tree(item, source)
                        ProjectItemMapping(source, target, request.user).transfer(tree)
                    else:
                        clone = copy_mapping.copy(item)
                if self.is_transfer:
                    transferred_ids.update(item.id for item in tree)
                else:
                    created.append({"source_id": issue_id, "new_issue_id": clone.id, "sequence_id": clone.sequence_id})
            except PermissionDenied:
                failed[issue_id] = "forbidden"
            except BulkItemRejected as exc:
                failed[issue_id] = str(exc)
            except DatabaseError as exc:
                log_exception(exc)
                failed[issue_id] = "transfer_failed" if self.is_transfer else "copy_failed"

        if self.is_transfer:
            for issue_id in issue_ids:
                if issue_id in transferred_ids:
                    failed.pop(issue_id, None)
                elif parents.get(issue_id) is not None:
                    failed[issue_id] = (
                        "parent_not_transferred" if parents[issue_id] in parents else "parent_not_selected"
                    )
        response = {"transferred": len(transferred_ids)} if self.is_transfer else {"created": created}
        response["failed"] = [
            {"issue_id": issue_id, "reason": failed[issue_id]} for issue_id in issue_ids if issue_id in failed
        ]
        return Response(response)


class BulkCopyIssuesEndpoint(BulkProjectIssuesEndpoint):
    pass


class BulkTransferIssuesEndpoint(BulkProjectIssuesEndpoint):
    is_transfer = True
    lock_project_scope = False


def write_scope(source_id, target_id, transfer):
    if transfer:
        return exclusive_project_issue_scope(source_id, target_id)
    return transaction.atomic()
