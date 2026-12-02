# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.urls import path

from plane.app.views.m2_reports import M2ReportDetails, M2ReportSummary

urlpatterns = [
    path("workspaces/<str:slug>/m2-reports/summary/", M2ReportSummary.as_view(), name="m2-report-summary"),
    path("workspaces/<str:slug>/m2-reports/breakdown/", M2ReportDetails.as_view(), name="m2-report-breakdown"),
    path(
        "workspaces/<str:slug>/m2-reports/work-items/", M2ReportDetails.as_view(drill=True), name="m2-report-work-items"
    ),
]
