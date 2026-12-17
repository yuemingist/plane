# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""S4 v1 API bridges for work item types, epics, workflows, custom properties, bulk ops, vote, branch, overview & SLA."""

from django.shortcuts import get_object_or_404
from django.utils.text import slugify
from rest_framework import status
from rest_framework.response import Response

from plane.api.views.base import APIKeyBridgeMixin, BaseAPIView
from plane.app.views import (
    BulkArchiveIssuesEndpoint,
    BulkDeleteIssuesEndpoint,
    BulkEditIssuesEndpoint,
    EpicSubIssuesEndpoint,
    EpicViewSet,
    IssuePropertyValueViewSet,
    IssuePropertyViewSet,
    IssueTypePropertyViewSet,
    ProjectIssueTypeViewSet,
    WorkItemTypeViewSet,
    WorkflowViewSet,
)
from plane.app.views.issue.bulk_projects import BulkCopyIssuesEndpoint, BulkTransferIssuesEndpoint
from plane.app.views.issue.sla import IssueSLAEndpoint, ProjectSLAPolicyEndpoint
from plane.app.views.issue.vote import IssueVoteEndpoint
from plane.app.views.project.overview import ProjectOverviewEndpoint
from plane.utils.project_issue_summary import project_membership, visible_project_issues


class V1WorkItemTypeViewSet(APIKeyBridgeMixin, WorkItemTypeViewSet):
    pass


class V1ProjectIssueTypeViewSet(APIKeyBridgeMixin, ProjectIssueTypeViewSet):
    pass


class V1EpicViewSet(APIKeyBridgeMixin, EpicViewSet):
    pass


class V1EpicSubIssuesEndpoint(APIKeyBridgeMixin, EpicSubIssuesEndpoint):
    pass


class V1WorkflowViewSet(APIKeyBridgeMixin, WorkflowViewSet):
    pass


class V1IssuePropertyViewSet(APIKeyBridgeMixin, IssuePropertyViewSet):
    pass


class V1IssueTypePropertyViewSet(APIKeyBridgeMixin, IssueTypePropertyViewSet):
    pass


class V1IssuePropertyValueViewSet(APIKeyBridgeMixin, IssuePropertyValueViewSet):
    pass


class V1BulkEditIssuesEndpoint(APIKeyBridgeMixin, BulkEditIssuesEndpoint):
    pass


class V1BulkArchiveIssuesEndpoint(APIKeyBridgeMixin, BulkArchiveIssuesEndpoint):
    pass


class V1BulkDeleteIssuesEndpoint(APIKeyBridgeMixin, BulkDeleteIssuesEndpoint):
    pass


class V1BulkCopyIssuesEndpoint(APIKeyBridgeMixin, BulkCopyIssuesEndpoint):
    pass


class V1BulkTransferIssuesEndpoint(APIKeyBridgeMixin, BulkTransferIssuesEndpoint):
    pass


class V1IssueVoteEndpoint(APIKeyBridgeMixin, IssueVoteEndpoint):
    pass


class V1ProjectOverviewEndpoint(APIKeyBridgeMixin, ProjectOverviewEndpoint):
    pass


class V1ProjectSLAPolicyEndpoint(APIKeyBridgeMixin, ProjectSLAPolicyEndpoint):
    pass


class V1IssueSLAEndpoint(APIKeyBridgeMixin, IssueSLAEndpoint):
    pass


class WorkItemBranchNameAPIEndpoint(BaseAPIView):
    """Suggest a safe Git branch name for a visible work item."""

    def get(self, request, slug, project_id, issue_id):
        membership = project_membership(request.user, slug, project_id)
        issue = get_object_or_404(visible_project_issues(membership, include_archived=True), pk=issue_id)
        prefix = f"{membership.project.identifier.lower()}-{issue.sequence_id}"
        title_slug = slugify(issue.name or "")[:40].strip("-")
        branch_name = f"{prefix}-{title_slug}" if title_slug else prefix
        return Response(
            {
                "id": str(issue.id),
                "project_id": str(issue.project_id),
                "project_identifier": membership.project.identifier,
                "sequence_id": issue.sequence_id,
                "branch_name": branch_name,
            },
            status=status.HTTP_200_OK,
        )
