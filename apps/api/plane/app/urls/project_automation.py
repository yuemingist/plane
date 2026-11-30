# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.urls import path

from plane.app.views.project_automation import ProjectAutomationDetail, ProjectAutomationList, ProjectAutomationRuns

BASE = "workspaces/<str:slug>/projects/<uuid:project_id>/automations/"

urlpatterns = [
    path(BASE, ProjectAutomationList.as_view(), name="project-automations"),
    path(f"{BASE}<uuid:rule_id>/", ProjectAutomationDetail.as_view(), name="project-automation"),
    path(f"{BASE}<uuid:rule_id>/runs/", ProjectAutomationRuns.as_view(), name="project-automation-runs"),
]
