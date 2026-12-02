# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.urls import path

from plane.app.views.issue_time_log import IssueTimeLogDetail, IssueTimeLogList, IssueTimeLogSummary, ScopedTimeLogs

WORKSPACE = "workspaces/<str:slug>/"
PROJECT = f"{WORKSPACE}projects/<uuid:project_id>/"
BASE = f"{PROJECT}work-items/<uuid:issue_id>/issue-time-logs/"

urlpatterns = [
    path(BASE, IssueTimeLogList.as_view(), name="issue-time-logs"),
    path(f"{BASE}<uuid:time_log_id>/", IssueTimeLogDetail.as_view(), name="issue-time-log"),
    path(f"{BASE}summary/", IssueTimeLogSummary.as_view(), name="issue-time-log-summary"),
    path(f"{WORKSPACE}issue-time-logs/", ScopedTimeLogs.as_view(), name="workspace-time-logs"),
    path(
        f"{WORKSPACE}issue-time-logs/summary/", ScopedTimeLogs.as_view(summary=True), name="workspace-time-log-summary"
    ),
    path(f"{PROJECT}issue-time-logs/", ScopedTimeLogs.as_view(), name="project-time-logs"),
    path(f"{PROJECT}issue-time-logs/summary/", ScopedTimeLogs.as_view(summary=True), name="project-time-log-summary"),
]
