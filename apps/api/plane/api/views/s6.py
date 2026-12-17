# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""S6 v1 API bridges: Worklogs, M2 Reports, Analytics, Custom Dashboards, Exporters, Automations, Recurrence & Webhooks."""

from plane.api.views.base import APIKeyBridgeMixin
from plane.app.views import (
    AnalyticsEndpoint,
    AnalyticViewViewset,
    DefaultAnalyticsEndpoint,
    ProjectAdvanceAnalyticsChartEndpoint,
    ProjectAdvanceAnalyticsEndpoint,
    ProjectAdvanceAnalyticsStatsEndpoint,
    ProjectStatsEndpoint,
    SavedAnalyticEndpoint,
    WebhookEndpoint,
    WebhookLogsEndpoint,
    WebhookSecretRegenerateEndpoint,
)
from plane.app.views.custom_dashboard import (
    DashboardClone,
    DashboardCollection,
    DashboardDetail,
    DashboardLayout,
    DashboardShares,
    DashboardWidgetCollection,
    DashboardWidgetData,
    DashboardWidgetDetail,
)
from plane.app.views.exporter.base import ExportDownloadEndpoint, ExportIssuesEndpoint, ExportWorklogsEndpoint
from plane.app.views.issue_recurrence import IssueRecurrenceConfig, IssueRecurrenceGenerated, ProjectRecurrenceList
from plane.app.views.issue_time_log import IssueTimeLogDetail, IssueTimeLogList, IssueTimeLogSummary, ScopedTimeLogs
from plane.app.views.m2_reports import M2ReportDetails, M2ReportSummary
from plane.app.views.project_automation import ProjectAutomationDetail, ProjectAutomationList, ProjectAutomationRuns


# S6.1: Worklogs, Reports, Analytics, Custom Dashboards & Exporters
class V1IssueTimeLogList(APIKeyBridgeMixin, IssueTimeLogList):
    pass


class V1IssueTimeLogDetail(APIKeyBridgeMixin, IssueTimeLogDetail):
    pass


class V1IssueTimeLogSummary(APIKeyBridgeMixin, IssueTimeLogSummary):
    pass


class V1ScopedTimeLogs(APIKeyBridgeMixin, ScopedTimeLogs):
    pass


class V1M2ReportSummary(APIKeyBridgeMixin, M2ReportSummary):
    pass


class V1M2ReportDetails(APIKeyBridgeMixin, M2ReportDetails):
    pass


class V1AnalyticsEndpoint(APIKeyBridgeMixin, AnalyticsEndpoint):
    pass


class V1AnalyticViewViewset(APIKeyBridgeMixin, AnalyticViewViewset):
    pass


class V1SavedAnalyticEndpoint(APIKeyBridgeMixin, SavedAnalyticEndpoint):
    pass


class V1DefaultAnalyticsEndpoint(APIKeyBridgeMixin, DefaultAnalyticsEndpoint):
    pass


class V1ProjectStatsEndpoint(APIKeyBridgeMixin, ProjectStatsEndpoint):
    pass


class V1ProjectAdvanceAnalyticsEndpoint(APIKeyBridgeMixin, ProjectAdvanceAnalyticsEndpoint):
    pass


class V1ProjectAdvanceAnalyticsStatsEndpoint(APIKeyBridgeMixin, ProjectAdvanceAnalyticsStatsEndpoint):
    pass


class V1ProjectAdvanceAnalyticsChartEndpoint(APIKeyBridgeMixin, ProjectAdvanceAnalyticsChartEndpoint):
    pass


class V1DashboardCollection(APIKeyBridgeMixin, DashboardCollection):
    pass


class V1DashboardDetail(APIKeyBridgeMixin, DashboardDetail):
    pass


class V1DashboardClone(APIKeyBridgeMixin, DashboardClone):
    pass


class V1DashboardLayout(APIKeyBridgeMixin, DashboardLayout):
    pass


class V1DashboardShares(APIKeyBridgeMixin, DashboardShares):
    pass


class V1DashboardWidgetCollection(APIKeyBridgeMixin, DashboardWidgetCollection):
    pass


class V1DashboardWidgetDetail(APIKeyBridgeMixin, DashboardWidgetDetail):
    pass


class V1DashboardWidgetData(APIKeyBridgeMixin, DashboardWidgetData):
    pass


class V1ExportIssuesEndpoint(APIKeyBridgeMixin, ExportIssuesEndpoint):
    pass


class V1ExportWorklogsEndpoint(APIKeyBridgeMixin, ExportWorklogsEndpoint):
    pass


class V1ExportDownloadEndpoint(APIKeyBridgeMixin, ExportDownloadEndpoint):
    pass


# S6.2: Project Automations, Recurring Work Items & Webhooks
class V1ProjectAutomationList(APIKeyBridgeMixin, ProjectAutomationList):
    pass


class V1ProjectAutomationDetail(APIKeyBridgeMixin, ProjectAutomationDetail):
    pass


class V1ProjectAutomationRuns(APIKeyBridgeMixin, ProjectAutomationRuns):
    pass


class V1ProjectRecurrenceList(APIKeyBridgeMixin, ProjectRecurrenceList):
    pass


class V1IssueRecurrenceConfig(APIKeyBridgeMixin, IssueRecurrenceConfig):
    pass


class V1IssueRecurrenceGenerated(APIKeyBridgeMixin, IssueRecurrenceGenerated):
    pass


class V1WebhookEndpoint(APIKeyBridgeMixin, WebhookEndpoint):
    pass


class V1WebhookSecretRegenerateEndpoint(APIKeyBridgeMixin, WebhookSecretRegenerateEndpoint):
    pass


class V1WebhookLogsEndpoint(APIKeyBridgeMixin, WebhookLogsEndpoint):
    pass
