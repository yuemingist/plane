# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""S5 v1 API bridges: Search, Saved Views & Space snapshots; strict-2.6-safe Page/Wiki metadata reads & W06 templates; Notifications, Reminders & Preferences."""

from plane.api.views.base import APIKeyBridgeMixin
from plane.app.views import (
    AdvancedSearchEndpoint,
    GlobalSearchEndpoint,
    IssueSearchEndpoint,
    IssueViewFavoriteViewSet,
    IssueViewViewSet,
    MarkAllReadNotificationViewSet,
    NotificationInboxPreferenceEndpoint,
    NotificationInboxPreferenceResetEndpoint,
    NotificationViewSet,
    PageViewSet,
    ProfileEndpoint,
    UnreadNotificationEndpoint,
    UserEndpoint as AppUserEndpoint,
    UserNotificationPreferenceEndpoint,
    WorkspaceViewIssuesViewSet,
    WorkspaceViewViewSet,
)
from plane.app.views.page.collaboration import WorkspaceWikiCollections, WorkspaceWikiPages
from plane.app.views.project.due_date_reminder import ProjectDueDateReminderSettingEndpoint
from plane.app.views.template import (
    ProjectPageTemplateDetailEndpoint,
    ProjectPageTemplateInstantiateEndpoint,
    ProjectPageTemplateListCreateEndpoint,
    WorkspacePageTemplateDetailEndpoint,
    WorkspacePageTemplateInstantiateEndpoint,
    WorkspacePageTemplateListCreateEndpoint,
    WorkspaceProjectTemplateDetailEndpoint,
    WorkspaceProjectTemplateInstantiateEndpoint,
    WorkspaceProjectTemplateListCreateEndpoint,
)
from plane.app.views.view.members import ViewMembersEndpoint
from plane.app.views.view.publish import ViewPublicationEndpoint
from plane.app.views.wiki import WikiCollection, WikiCollectionList, WikiTree
from plane.space.views.published_view import PublishedViewItemsEndpoint, PublishedViewMetaEndpoint


class V1AdvancedSearchEndpoint(APIKeyBridgeMixin, AdvancedSearchEndpoint):
    pass


class V1GlobalSearchEndpoint(APIKeyBridgeMixin, GlobalSearchEndpoint):
    pass


class V1ProjectSearchEndpoint(APIKeyBridgeMixin, IssueSearchEndpoint):
    pass


class V1IssueViewViewSet(APIKeyBridgeMixin, IssueViewViewSet):
    pass


class V1WorkspaceViewViewSet(APIKeyBridgeMixin, WorkspaceViewViewSet):
    pass


class V1WorkspaceViewIssuesViewSet(APIKeyBridgeMixin, WorkspaceViewIssuesViewSet):
    pass


class V1IssueViewFavoriteViewSet(APIKeyBridgeMixin, IssueViewFavoriteViewSet):
    pass


class V1ViewMembersEndpoint(APIKeyBridgeMixin, ViewMembersEndpoint):
    pass


class V1ViewPublicationEndpoint(APIKeyBridgeMixin, ViewPublicationEndpoint):
    pass


class V1PublishedViewMetaEndpoint(PublishedViewMetaEndpoint):
    pass


class V1PublishedViewItemsEndpoint(PublishedViewItemsEndpoint):
    pass


# S5.2: Strict 2.6 gate — read-only metadata / collections / tree + W06 templates
class V1PageViewSet(APIKeyBridgeMixin, PageViewSet):
    http_method_names = ["get", "head", "options"]


class V1WorkspaceWikiPages(APIKeyBridgeMixin, WorkspaceWikiPages):
    http_method_names = ["get", "head", "options"]


class V1WorkspaceWikiCollections(APIKeyBridgeMixin, WorkspaceWikiCollections):
    http_method_names = ["get", "head", "options"]


class V1WikiCollectionList(APIKeyBridgeMixin, WikiCollectionList):
    http_method_names = ["get", "head", "options"]


class V1WikiCollection(APIKeyBridgeMixin, WikiCollection):
    http_method_names = ["get", "head", "options"]


class V1WikiTree(APIKeyBridgeMixin, WikiTree):
    http_method_names = ["get", "head", "options"]


class V1WorkspacePageTemplateListCreateEndpoint(APIKeyBridgeMixin, WorkspacePageTemplateListCreateEndpoint):
    pass


class V1WorkspacePageTemplateDetailEndpoint(APIKeyBridgeMixin, WorkspacePageTemplateDetailEndpoint):
    pass


class V1WorkspacePageTemplateInstantiateEndpoint(APIKeyBridgeMixin, WorkspacePageTemplateInstantiateEndpoint):
    pass


class V1ProjectPageTemplateListCreateEndpoint(APIKeyBridgeMixin, ProjectPageTemplateListCreateEndpoint):
    pass


class V1ProjectPageTemplateDetailEndpoint(APIKeyBridgeMixin, ProjectPageTemplateDetailEndpoint):
    pass


class V1ProjectPageTemplateInstantiateEndpoint(APIKeyBridgeMixin, ProjectPageTemplateInstantiateEndpoint):
    pass


class V1WorkspaceProjectTemplateListCreateEndpoint(APIKeyBridgeMixin, WorkspaceProjectTemplateListCreateEndpoint):
    pass


class V1WorkspaceProjectTemplateDetailEndpoint(APIKeyBridgeMixin, WorkspaceProjectTemplateDetailEndpoint):
    pass


class V1WorkspaceProjectTemplateInstantiateEndpoint(APIKeyBridgeMixin, WorkspaceProjectTemplateInstantiateEndpoint):
    pass


# S5.3: Notifications, Inbox Defaults, Reminders & User Settings
class V1NotificationViewSet(APIKeyBridgeMixin, NotificationViewSet):
    pass


class V1UnreadNotificationEndpoint(APIKeyBridgeMixin, UnreadNotificationEndpoint):
    pass


class V1MarkAllReadNotificationViewSet(APIKeyBridgeMixin, MarkAllReadNotificationViewSet):
    pass


class V1NotificationInboxPreferenceEndpoint(APIKeyBridgeMixin, NotificationInboxPreferenceEndpoint):
    pass


class V1NotificationInboxPreferenceResetEndpoint(APIKeyBridgeMixin, NotificationInboxPreferenceResetEndpoint):
    pass


class V1UserNotificationPreferenceEndpoint(APIKeyBridgeMixin, UserNotificationPreferenceEndpoint):
    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        if getattr(request, "user", None) and request.user.is_authenticated:
            from plane.db.models import UserNotificationPreference

            UserNotificationPreference.objects.get_or_create(user=request.user)


class V1ProjectDueDateReminderSettingEndpoint(APIKeyBridgeMixin, ProjectDueDateReminderSettingEndpoint):
    pass


class V1AppUserEndpoint(APIKeyBridgeMixin, AppUserEndpoint):
    def retrieve_user_settings(self, request):
        from plane.db.models import Profile

        Profile.objects.get_or_create(user=request.user)
        return super().retrieve_user_settings(request)


class V1ProfileEndpoint(APIKeyBridgeMixin, ProfileEndpoint):
    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        if getattr(request, "user", None) and request.user.is_authenticated:
            from plane.db.models import Profile

            Profile.objects.get_or_create(user=request.user)
