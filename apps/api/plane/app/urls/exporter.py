# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.urls import path

from plane.app.views.exporter.base import ExportDownloadEndpoint, ExportIssuesEndpoint, ExportWorklogsEndpoint
from plane.utils.report_exports import WORKLOGS


urlpatterns = [
    path(
        "workspaces/<str:slug>/export-issues/",
        ExportIssuesEndpoint.as_view(),
        name="export-issues",
    ),
    path(
        "workspaces/<str:slug>/export-issues/<uuid:export_id>/download/",
        ExportDownloadEndpoint.as_view(),
        name="issue-export-download",
    ),
    path("workspaces/<str:slug>/issue-time-logs/exports/", ExportWorklogsEndpoint.as_view(), name="export-worklogs"),
    path(
        "workspaces/<str:slug>/issue-time-logs/exports/<uuid:export_id>/download/",
        ExportDownloadEndpoint.as_view(kind=WORKLOGS),
        name="worklog-export-download",
    ),
]
