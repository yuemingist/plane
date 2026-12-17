# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.urls import path

from plane.api.views.s6 import (
    V1AnalyticViewViewset,
    V1AnalyticsEndpoint,
    V1DashboardClone,
    V1DashboardCollection,
    V1DashboardDetail,
    V1DashboardLayout,
    V1DashboardShares,
    V1DashboardWidgetCollection,
    V1DashboardWidgetData,
    V1DashboardWidgetDetail,
    V1DefaultAnalyticsEndpoint,
    V1ExportDownloadEndpoint,
    V1ExportIssuesEndpoint,
    V1ExportWorklogsEndpoint,
    V1IssueRecurrenceConfig,
    V1IssueRecurrenceGenerated,
    V1IssueTimeLogDetail,
    V1IssueTimeLogList,
    V1IssueTimeLogSummary,
    V1M2ReportDetails,
    V1M2ReportSummary,
    V1ProjectAdvanceAnalyticsChartEndpoint,
    V1ProjectAdvanceAnalyticsEndpoint,
    V1ProjectAdvanceAnalyticsStatsEndpoint,
    V1ProjectAutomationDetail,
    V1ProjectAutomationList,
    V1ProjectAutomationRuns,
    V1ProjectRecurrenceList,
    V1ProjectStatsEndpoint,
    V1SavedAnalyticEndpoint,
    V1ScopedTimeLogs,
    V1WebhookEndpoint,
    V1WebhookLogsEndpoint,
    V1WebhookSecretRegenerateEndpoint,
)
from plane.utils.report_exports import WORKLOGS

urlpatterns = [
    # S6.1: Worklogs, Reports, Analytics, Custom Dashboards & Exporters
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/work-items/<uuid:issue_id>/issue-time-logs/",
        V1IssueTimeLogList.as_view(),
        name="v1-issue-time-logs",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/work-items/<uuid:issue_id>/issue-time-logs/<uuid:time_log_id>/",
        V1IssueTimeLogDetail.as_view(),
        name="v1-issue-time-log",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/work-items/<uuid:issue_id>/issue-time-logs/summary/",
        V1IssueTimeLogSummary.as_view(),
        name="v1-issue-time-log-summary",
    ),
    path(
        "workspaces/<str:slug>/issue-time-logs/",
        V1ScopedTimeLogs.as_view(),
        name="v1-workspace-time-logs",
    ),
    path(
        "workspaces/<str:slug>/issue-time-logs/summary/",
        V1ScopedTimeLogs.as_view(summary=True),
        name="v1-workspace-time-log-summary",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/issue-time-logs/",
        V1ScopedTimeLogs.as_view(),
        name="v1-project-time-logs",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/issue-time-logs/summary/",
        V1ScopedTimeLogs.as_view(summary=True),
        name="v1-project-time-log-summary",
    ),
    path("workspaces/<str:slug>/m2-reports/summary/", V1M2ReportSummary.as_view(), name="v1-m2-report-summary"),
    path("workspaces/<str:slug>/m2-reports/breakdown/", V1M2ReportDetails.as_view(), name="v1-m2-report-breakdown"),
    path(
        "workspaces/<str:slug>/m2-reports/work-items/",
        V1M2ReportDetails.as_view(drill=True),
        name="v1-m2-report-work-items",
    ),
    path("workspaces/<str:slug>/analytics/", V1AnalyticsEndpoint.as_view(), name="v1-analytics"),
    path(
        "workspaces/<str:slug>/analytic-view/",
        V1AnalyticViewViewset.as_view({"get": "list", "post": "create"}),
        name="v1-analytic-views",
    ),
    path(
        "workspaces/<str:slug>/analytic-view/<uuid:pk>/",
        V1AnalyticViewViewset.as_view({"get": "retrieve", "patch": "partial_update", "delete": "destroy"}),
        name="v1-analytic-view",
    ),
    path(
        "workspaces/<str:slug>/saved-analytic-view/<uuid:analytic_id>/",
        V1SavedAnalyticEndpoint.as_view(),
        name="v1-saved-analytic-view",
    ),
    path("workspaces/<str:slug>/default-analytics/", V1DefaultAnalyticsEndpoint.as_view(), name="v1-default-analytics"),
    path("workspaces/<str:slug>/project-stats/", V1ProjectStatsEndpoint.as_view(), name="v1-project-stats"),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/advance-analytics/",
        V1ProjectAdvanceAnalyticsEndpoint.as_view(),
        name="v1-project-advance-analytics",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/advance-analytics-stats/",
        V1ProjectAdvanceAnalyticsStatsEndpoint.as_view(),
        name="v1-project-advance-analytics-stats",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/advance-analytics-charts/",
        V1ProjectAdvanceAnalyticsChartEndpoint.as_view(),
        name="v1-project-advance-analytics-chart",
    ),
    path("workspaces/<str:slug>/custom-dashboards/", V1DashboardCollection.as_view(), name="v1-custom-dashboards"),
    path(
        "workspaces/<str:slug>/custom-dashboards/<uuid:dashboard_id>/",
        V1DashboardDetail.as_view(),
        name="v1-custom-dashboard",
    ),
    path(
        "workspaces/<str:slug>/custom-dashboards/<uuid:dashboard_id>/clone/",
        V1DashboardClone.as_view(),
        name="v1-custom-dashboard-clone",
    ),
    path(
        "workspaces/<str:slug>/custom-dashboards/<uuid:dashboard_id>/layout/",
        V1DashboardLayout.as_view(),
        name="v1-custom-dashboard-layout",
    ),
    path(
        "workspaces/<str:slug>/custom-dashboards/<uuid:dashboard_id>/shares/",
        V1DashboardShares.as_view(),
        name="v1-custom-dashboard-shares",
    ),
    path(
        "workspaces/<str:slug>/custom-dashboards/<uuid:dashboard_id>/widgets/",
        V1DashboardWidgetCollection.as_view(),
        name="v1-custom-dashboard-widgets",
    ),
    path(
        "workspaces/<str:slug>/custom-dashboards/<uuid:dashboard_id>/widgets/<uuid:widget_id>/",
        V1DashboardWidgetDetail.as_view(),
        name="v1-custom-dashboard-widget",
    ),
    path(
        "workspaces/<str:slug>/custom-dashboards/<uuid:dashboard_id>/widgets/<uuid:widget_id>/data/",
        V1DashboardWidgetData.as_view(),
        name="v1-custom-dashboard-widget-data",
    ),
    path("workspaces/<str:slug>/export-issues/", V1ExportIssuesEndpoint.as_view(), name="v1-export-issues"),
    path(
        "workspaces/<str:slug>/export-issues/<uuid:export_id>/download/",
        V1ExportDownloadEndpoint.as_view(),
        name="v1-export-issues-download",
    ),
    path(
        "workspaces/<str:slug>/issue-time-logs/exports/",
        V1ExportWorklogsEndpoint.as_view(),
        name="v1-export-worklogs",
    ),
    path(
        "workspaces/<str:slug>/issue-time-logs/exports/<uuid:export_id>/download/",
        V1ExportDownloadEndpoint.as_view(kind=WORKLOGS),
        name="v1-export-worklogs-download",
    ),
    # S6.2: Automations, Recurring Work Items & Webhooks
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/automations/",
        V1ProjectAutomationList.as_view(),
        name="v1-project-automations",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/automations/<uuid:rule_id>/",
        V1ProjectAutomationDetail.as_view(),
        name="v1-project-automation",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/automations/<uuid:rule_id>/runs/",
        V1ProjectAutomationRuns.as_view(),
        name="v1-project-automation-runs",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/recurring-work-items/",
        V1ProjectRecurrenceList.as_view(),
        name="v1-project-recurring-work-items",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/work-items/<uuid:issue_id>/recurrence/",
        V1IssueRecurrenceConfig.as_view(),
        name="v1-issue-recurrence",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/work-items/<uuid:issue_id>/recurrence/generated/",
        V1IssueRecurrenceGenerated.as_view(),
        name="v1-issue-recurrence-generated",
    ),
    path(
        "workspaces/<str:slug>/webhooks/",
        V1WebhookEndpoint.as_view(http_method_names=["get", "post", "head", "options"]),
        name="v1-webhooks",
    ),
    path(
        "workspaces/<str:slug>/webhooks/<uuid:pk>/",
        V1WebhookEndpoint.as_view(http_method_names=["get", "patch", "delete", "head", "options"]),
        name="v1-webhook",
    ),
    path(
        "workspaces/<str:slug>/webhooks/<uuid:pk>/regenerate/",
        V1WebhookSecretRegenerateEndpoint.as_view(),
        name="v1-webhook-regenerate",
    ),
    path(
        "workspaces/<str:slug>/webhook-logs/<uuid:webhook_id>/",
        V1WebhookLogsEndpoint.as_view(),
        name="v1-webhook-logs",
    ),
]
