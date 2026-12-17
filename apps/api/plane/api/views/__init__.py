# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from .project import (
    ProjectListCreateAPIEndpoint,
    ProjectListLiteAPIEndpoint,
    ProjectDetailAPIEndpoint,
    ProjectArchiveUnarchiveAPIEndpoint,
    ProjectSummaryAPIEndpoint,
)

from .state import (
    StateListCreateAPIEndpoint,
    StateDetailAPIEndpoint,
)

from .issue import (
    WorkspaceIssueAPIEndpoint,
    IssueListCreateAPIEndpoint,
    IssueDetailAPIEndpoint,
    LabelListCreateAPIEndpoint,
    LabelDetailAPIEndpoint,
    IssueLinkListCreateAPIEndpoint,
    IssueLinkDetailAPIEndpoint,
    IssueCommentListCreateAPIEndpoint,
    IssueCommentDetailAPIEndpoint,
    IssueActivityListAPIEndpoint,
    IssueActivityDetailAPIEndpoint,
    IssueAttachmentListCreateAPIEndpoint,
    IssueAttachmentDetailAPIEndpoint,
    IssueSearchEndpoint,
    IssueRelationListCreateAPIEndpoint,
    IssueRelationRemoveAPIEndpoint,
)

from .cycle import (
    CycleListCreateAPIEndpoint,
    CycleListLiteAPIEndpoint,
    CycleDetailAPIEndpoint,
    CycleIssueListCreateAPIEndpoint,
    CycleIssueDetailAPIEndpoint,
    TransferCycleIssueAPIEndpoint,
    CycleArchiveUnarchiveAPIEndpoint,
)

from .module import (
    ModuleListCreateAPIEndpoint,
    ModuleListLiteAPIEndpoint,
    ModuleDetailAPIEndpoint,
    ModuleIssueListCreateAPIEndpoint,
    ModuleIssueDetailAPIEndpoint,
    ModuleArchiveUnarchiveAPIEndpoint,
)

from .member import (
    ProjectMemberListCreateAPIEndpoint,
    ProjectMemberDetailAPIEndpoint,
    ProjectMemberLiteAPIEndpoint,
    WorkspaceMemberAPIEndpoint,
    WorkspaceMemberLiteAPIEndpoint,
)

from .intake import (
    IntakeIssueListCreateAPIEndpoint,
    IntakeIssueDetailAPIEndpoint,
)

from .asset import UserAssetEndpoint, UserServerAssetEndpoint, GenericAssetEndpoint

from .user import UserEndpoint

from .invite import WorkspaceInvitationsViewset
from .milestone import (
    MilestoneListCreateAPIEndpoint,
    MilestoneDetailAPIEndpoint,
    MilestoneWorkItemListAPIEndpoint,
    WorkItemMilestoneAPIEndpoint,
)

from .sticky import StickyViewSet

from .s4 import (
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

from .s5 import (
    V1AdvancedSearchEndpoint,
    V1AppUserEndpoint,
    V1GlobalSearchEndpoint,
    V1IssueViewFavoriteViewSet,
    V1IssueViewViewSet,
    V1MarkAllReadNotificationViewSet,
    V1NotificationInboxPreferenceEndpoint,
    V1NotificationInboxPreferenceResetEndpoint,
    V1NotificationViewSet,
    V1PageViewSet,
    V1ProfileEndpoint,
    V1ProjectDueDateReminderSettingEndpoint,
    V1ProjectPageTemplateDetailEndpoint,
    V1ProjectPageTemplateInstantiateEndpoint,
    V1ProjectPageTemplateListCreateEndpoint,
    V1ProjectSearchEndpoint,
    V1PublishedViewItemsEndpoint,
    V1PublishedViewMetaEndpoint,
    V1UnreadNotificationEndpoint,
    V1UserNotificationPreferenceEndpoint,
    V1ViewMembersEndpoint,
    V1ViewPublicationEndpoint,
    V1WikiCollection,
    V1WikiCollectionList,
    V1WikiTree,
    V1WorkspacePageTemplateDetailEndpoint,
    V1WorkspacePageTemplateInstantiateEndpoint,
    V1WorkspacePageTemplateListCreateEndpoint,
    V1WorkspaceProjectTemplateDetailEndpoint,
    V1WorkspaceProjectTemplateInstantiateEndpoint,
    V1WorkspaceProjectTemplateListCreateEndpoint,
    V1WorkspaceViewIssuesViewSet,
    V1WorkspaceViewViewSet,
    V1WorkspaceWikiCollections,
    V1WorkspaceWikiPages,
)

from .s6 import (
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
