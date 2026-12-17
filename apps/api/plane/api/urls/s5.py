# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.urls import path

from plane.api.views.s5 import (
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

urlpatterns = [
    # S5.1: Search, Views & Published View Snapshots (W16)
    path("workspaces/<str:slug>/search/results/", V1AdvancedSearchEndpoint.as_view(), name="v1-advanced-search"),
    path("workspaces/<str:slug>/search/", V1GlobalSearchEndpoint.as_view(), name="v1-global-search"),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/search-issues/",
        V1ProjectSearchEndpoint.as_view(),
        name="v1-project-issue-search",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/views/",
        V1IssueViewViewSet.as_view({"get": "list", "post": "create"}),
        name="v1-project-views",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/views/<uuid:pk>/",
        V1IssueViewViewSet.as_view({"get": "retrieve", "patch": "partial_update", "delete": "destroy"}),
        name="v1-project-view",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/views/<uuid:view_id>/members/",
        V1ViewMembersEndpoint.as_view(),
        name="v1-project-view-members",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/views/<uuid:view_id>/publish/",
        V1ViewPublicationEndpoint.as_view(),
        name="v1-project-view-publish",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/user-favorite-views/",
        V1IssueViewFavoriteViewSet.as_view({"get": "list", "post": "create"}),
        name="v1-user-favorite-views",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/user-favorite-views/<uuid:view_id>/",
        V1IssueViewFavoriteViewSet.as_view({"delete": "destroy"}),
        name="v1-user-favorite-view",
    ),
    path(
        "workspaces/<str:slug>/views/",
        V1WorkspaceViewViewSet.as_view({"get": "list", "post": "create"}),
        name="v1-workspace-views",
    ),
    path(
        "workspaces/<str:slug>/views/<uuid:pk>/",
        V1WorkspaceViewViewSet.as_view({"get": "retrieve", "patch": "partial_update", "delete": "destroy"}),
        name="v1-workspace-view",
    ),
    path(
        "workspaces/<str:slug>/issues/",
        V1WorkspaceViewIssuesViewSet.as_view({"get": "list"}),
        name="v1-workspace-view-issues",
    ),
    path("public/anchor/<str:anchor>/view/meta/", V1PublishedViewMetaEndpoint.as_view(), name="v1-published-view-meta"),
    path(
        "public/anchor/<str:anchor>/view/issues/",
        V1PublishedViewItemsEndpoint.as_view(),
        name="v1-published-view-issues",
    ),
    # S5.2: Read-only Pages/Wiki metadata & W06 Templates (strictly respects 2.6 fences)
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/pages-summary/",
        V1PageViewSet.as_view({"get": "summary"}),
        name="v1-project-pages-summary",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/pages/",
        V1PageViewSet.as_view({"get": "list"}),
        name="v1-project-pages",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/pages/<uuid:page_id>/",
        V1PageViewSet.as_view({"get": "retrieve"}),
        name="v1-project-page",
    ),
    path("workspaces/<str:slug>/wiki/pages/", V1WorkspaceWikiPages.as_view(), name="v1-workspace-wiki-pages"),
    path(
        "workspaces/<str:slug>/wiki/collections/",
        V1WorkspaceWikiCollections.as_view(),
        name="v1-workspace-wiki-collections",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/wiki/collections/",
        V1WikiCollectionList.as_view(),
        name="v1-project-wiki-collections",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/wiki/collections/<uuid:collection_id>/",
        V1WikiCollection.as_view(),
        name="v1-project-wiki-collection",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/wiki/tree/",
        V1WikiTree.as_view(),
        name="v1-project-wiki-tree",
    ),
    path(
        "workspaces/<str:slug>/page-templates/",
        V1WorkspacePageTemplateListCreateEndpoint.as_view(),
        name="v1-workspace-page-templates",
    ),
    path(
        "workspaces/<str:slug>/page-templates/<uuid:template_id>/",
        V1WorkspacePageTemplateDetailEndpoint.as_view(),
        name="v1-workspace-page-template",
    ),
    path(
        "workspaces/<str:slug>/page-templates/<uuid:template_id>/instantiate/",
        V1WorkspacePageTemplateInstantiateEndpoint.as_view(),
        name="v1-workspace-page-template-instantiate",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/page-templates/",
        V1ProjectPageTemplateListCreateEndpoint.as_view(),
        name="v1-project-page-templates",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/page-templates/<uuid:template_id>/",
        V1ProjectPageTemplateDetailEndpoint.as_view(),
        name="v1-project-page-template",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/page-templates/<uuid:template_id>/instantiate/",
        V1ProjectPageTemplateInstantiateEndpoint.as_view(),
        name="v1-project-page-template-instantiate",
    ),
    path(
        "workspaces/<str:slug>/project-templates/",
        V1WorkspaceProjectTemplateListCreateEndpoint.as_view(),
        name="v1-workspace-project-templates",
    ),
    path(
        "workspaces/<str:slug>/project-templates/<uuid:template_id>/",
        V1WorkspaceProjectTemplateDetailEndpoint.as_view(),
        name="v1-workspace-project-template",
    ),
    path(
        "workspaces/<str:slug>/project-templates/<uuid:template_id>/instantiate/",
        V1WorkspaceProjectTemplateInstantiateEndpoint.as_view(),
        name="v1-workspace-project-template-instantiate",
    ),
    # S5.3: Notifications, Preferences, Reminders & User Settings
    path(
        "workspaces/<str:slug>/users/notifications/",
        V1NotificationViewSet.as_view({"get": "list"}),
        name="v1-notifications",
    ),
    path(
        "workspaces/<str:slug>/users/notifications/<uuid:pk>/",
        V1NotificationViewSet.as_view({"get": "retrieve", "patch": "partial_update", "delete": "destroy"}),
        name="v1-notification",
    ),
    path(
        "workspaces/<str:slug>/users/notifications/<uuid:pk>/read/",
        V1NotificationViewSet.as_view({"post": "mark_read", "delete": "mark_unread"}),
        name="v1-notification-read",
    ),
    path(
        "workspaces/<str:slug>/users/notifications/<uuid:pk>/archive/",
        V1NotificationViewSet.as_view({"post": "archive", "delete": "unarchive"}),
        name="v1-notification-archive",
    ),
    path(
        "workspaces/<str:slug>/users/notifications/unread/",
        V1UnreadNotificationEndpoint.as_view(),
        name="v1-unread-notifications",
    ),
    path(
        "workspaces/<str:slug>/users/notifications/mark-all-read/",
        V1MarkAllReadNotificationViewSet.as_view({"post": "create"}),
        name="v1-mark-all-read-notifications",
    ),
    path(
        "workspaces/<str:slug>/users/notifications/default-view/",
        V1NotificationInboxPreferenceEndpoint.as_view(),
        name="v1-notifications-default-view",
    ),
    path(
        "workspaces/<str:slug>/users/notifications/default-view/reset/",
        V1NotificationInboxPreferenceResetEndpoint.as_view(),
        name="v1-notifications-default-view-reset",
    ),
    path(
        "users/me/notification-preferences/",
        V1UserNotificationPreferenceEndpoint.as_view(),
        name="v1-user-notification-preferences",
    ),
    path(
        "users/me/settings/",
        V1AppUserEndpoint.as_view({"get": "retrieve_user_settings"}),
        name="v1-user-settings",
    ),
    path("users/me/profile/", V1ProfileEndpoint.as_view(), name="v1-user-profile"),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/due-date-reminder-settings/",
        V1ProjectDueDateReminderSettingEndpoint.as_view(),
        name="v1-project-due-date-reminder-settings",
    ),
]
