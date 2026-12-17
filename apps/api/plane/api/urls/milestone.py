# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.urls import path

from plane.api.views import (
    MilestoneListCreateAPIEndpoint,
    MilestoneDetailAPIEndpoint,
    MilestoneWorkItemListAPIEndpoint,
    WorkItemMilestoneAPIEndpoint,
)

urlpatterns = [
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/milestones/",
        MilestoneListCreateAPIEndpoint.as_view(http_method_names=["get", "post"]),
        name="api-milestones",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/milestones/<uuid:pk>/",
        MilestoneDetailAPIEndpoint.as_view(http_method_names=["get", "patch", "delete"]),
        name="api-milestone-detail",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/milestones/<uuid:milestone_id>/work-items/",
        MilestoneWorkItemListAPIEndpoint.as_view(http_method_names=["get"]),
        name="api-milestone-work-items",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/work-items/<uuid:issue_id>/milestone/",
        WorkItemMilestoneAPIEndpoint.as_view(http_method_names=["get", "put"]),
        name="api-work-item-milestone",
    ),
]
