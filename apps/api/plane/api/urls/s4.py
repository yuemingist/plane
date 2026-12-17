# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.urls import path

from plane.api.views.s4 import (
    V1BulkArchiveIssuesEndpoint,
    V1BulkCopyIssuesEndpoint,
    V1BulkDeleteIssuesEndpoint,
    V1BulkEditIssuesEndpoint,
    V1BulkTransferIssuesEndpoint,
    V1EpicSubIssuesEndpoint,
    V1EpicViewSet,
    V1IssuePropertyValueViewSet,
    V1IssuePropertyViewSet,
    V1IssueSLAEndpoint,
    V1IssueTypePropertyViewSet,
    V1IssueVoteEndpoint,
    V1ProjectIssueTypeViewSet,
    V1ProjectOverviewEndpoint,
    V1ProjectSLAPolicyEndpoint,
    V1WorkItemTypeViewSet,
    V1WorkflowViewSet,
    WorkItemBranchNameAPIEndpoint,
)

urlpatterns = [
    # S4.1: Work item types, Epics & Workflows
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/work-item-types/enable/",
        V1WorkItemTypeViewSet.as_view({"post": "enable"}),
        name="v1-project-work-item-types-enable",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/work-item-types/",
        V1WorkItemTypeViewSet.as_view({"get": "list", "post": "create"}),
        name="v1-project-work-item-types",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/work-item-types/<uuid:pk>/",
        V1WorkItemTypeViewSet.as_view({"get": "retrieve", "patch": "partial_update", "delete": "destroy"}),
        name="v1-project-work-item-type",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/work-item-types/<uuid:pk>/mark-default/",
        V1WorkItemTypeViewSet.as_view({"post": "mark_default"}),
        name="v1-project-work-item-type-mark-default",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/work-item-types/<uuid:pk>/states/",
        V1WorkItemTypeViewSet.as_view({"get": "states", "put": "replace_states"}),
        name="v1-project-work-item-type-states",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/project-issue-types/",
        V1ProjectIssueTypeViewSet.as_view({"get": "list", "post": "create"}),
        name="v1-project-issue-types",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/project-issue-types/<uuid:pk>/",
        V1ProjectIssueTypeViewSet.as_view({"get": "retrieve", "patch": "partial_update", "delete": "destroy"}),
        name="v1-project-issue-type",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/epics/",
        V1EpicViewSet.as_view({"get": "list", "post": "create"}),
        name="v1-project-epics",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/epics/<uuid:pk>/",
        V1EpicViewSet.as_view({"get": "retrieve", "patch": "partial_update", "delete": "destroy"}),
        name="v1-project-epic",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/epics/<uuid:issue_id>/issues/",
        V1EpicSubIssuesEndpoint.as_view(),
        name="v1-project-epic-sub-issues",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/workflows/",
        V1WorkflowViewSet.as_view({"get": "list", "post": "create"}),
        name="v1-project-workflows",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/workflows/<uuid:pk>/",
        V1WorkflowViewSet.as_view({"get": "retrieve"}),
        name="v1-project-workflow",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/workflows/<uuid:pk>/disable/",
        V1WorkflowViewSet.as_view({"post": "disable"}),
        name="v1-project-workflow-disable",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/workflows/<uuid:pk>/enable/",
        V1WorkflowViewSet.as_view({"post": "enable"}),
        name="v1-project-workflow-enable",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/workflows/<uuid:pk>/change-history/",
        V1WorkflowViewSet.as_view({"get": "change_history"}),
        name="v1-project-workflow-change-history",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/workflows/<uuid:pk>/transitions/",
        V1WorkflowViewSet.as_view({"get": "transitions", "put": "replace_transitions"}),
        name="v1-project-workflow-transitions",
    ),
    # S4.2: Custom properties, type bindings & values
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/issue-properties/",
        V1IssuePropertyViewSet.as_view({"get": "list", "post": "create"}),
        name="v1-project-issue-properties",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/issue-properties/<uuid:pk>/",
        V1IssuePropertyViewSet.as_view({"get": "retrieve", "patch": "partial_update", "delete": "destroy"}),
        name="v1-project-issue-property",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/work-item-types/<uuid:type_id>/properties/",
        V1IssueTypePropertyViewSet.as_view({"get": "list", "post": "create"}),
        name="v1-project-work-item-type-properties",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/work-item-types/<uuid:type_id>/properties/<uuid:property_id>/",
        V1IssueTypePropertyViewSet.as_view({"delete": "destroy"}),
        name="v1-project-work-item-type-property-unbind",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/work-items/<uuid:issue_id>/issue-property-values/",
        V1IssuePropertyValueViewSet.as_view({"get": "list", "post": "create"}),
        name="v1-project-issue-property-values",
    ),
    # S4.3: Bulk ops, vote, branch-name, overview & SLA
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/work-items/bulk-edit/",
        V1BulkEditIssuesEndpoint.as_view(),
        name="v1-project-work-items-bulk-edit",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/work-items/bulk-archive/",
        V1BulkArchiveIssuesEndpoint.as_view(),
        name="v1-project-work-items-bulk-archive",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/work-items/bulk-delete/",
        V1BulkDeleteIssuesEndpoint.as_view(),
        name="v1-project-work-items-bulk-delete",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/work-items/bulk-copy/",
        V1BulkCopyIssuesEndpoint.as_view(),
        name="v1-project-work-items-bulk-copy",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/work-items/bulk-transfer/",
        V1BulkTransferIssuesEndpoint.as_view(),
        name="v1-project-work-items-bulk-transfer",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/work-items/<uuid:issue_id>/vote/",
        V1IssueVoteEndpoint.as_view(),
        name="v1-project-work-item-vote",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/work-items/<uuid:issue_id>/branch-name/",
        WorkItemBranchNameAPIEndpoint.as_view(),
        name="v1-project-work-item-branch-name",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/overview/",
        V1ProjectOverviewEndpoint.as_view(),
        name="v1-project-overview",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/sla/",
        V1ProjectSLAPolicyEndpoint.as_view(),
        name="v1-project-sla-policy",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/work-items/<uuid:issue_id>/sla/",
        V1IssueSLAEndpoint.as_view(),
        name="v1-project-work-item-sla",
    ),
]
