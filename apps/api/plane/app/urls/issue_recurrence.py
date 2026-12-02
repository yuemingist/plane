# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.urls import path

from plane.app.views.issue_recurrence import IssueRecurrenceConfig, IssueRecurrenceGenerated, ProjectRecurrenceList

PROJECT = "workspaces/<str:slug>/projects/<uuid:project_id>/"
BASE = f"{PROJECT}issues/<uuid:issue_id>/recurrence/"

urlpatterns = [
    path(f"{PROJECT}recurring-work-items/", ProjectRecurrenceList.as_view(), name="project-recurring-work-items"),
    path(BASE, IssueRecurrenceConfig.as_view(), name="issue-recurrence"),
    path(f"{BASE}generated/", IssueRecurrenceGenerated.as_view(), name="issue-recurrence-generated"),
]
