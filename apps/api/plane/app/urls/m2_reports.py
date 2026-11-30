# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.urls import path

from plane.app.views.m2_reports import M2ReportSummary

urlpatterns = [
    path("workspaces/<str:slug>/m2-reports/summary/", M2ReportSummary.as_view(), name="m2-report-summary"),
]
