# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.urls import path

from plane.app.views.page.collaboration import (
    CollectionMembers,
    GrantMember,
    PageComments,
    PageSharing,
    PageThreads,
    WikiPageLabelAssignments,
    WikiPageLabels,
    WorkspacePageDetail,
    WorkspaceWikiCollections,
    WorkspaceWikiPages,
)
from plane.app.views.page.exports import PageExportDownload, PageExportEndpoint
from plane.app.views.page.references import (
    PageEmbedRegistration,
    PageEmbedResolution,
    PageWorkItemLinks,
    WorkItemFromSelection,
    WorkItemPageLinks,
)
from plane.app.views.page.subscriptions import PageSubscriberEndpoint, PageSubscriptionEndpoint
from plane.app.views.page.versions_v2 import PageVersionDiffV2, PageVersionRestoreV2, PageVersionsV2
from plane.app.views.wiki import (
    WikiCollection,
    WikiCollectionList,
    WikiCollectionOrder,
    WikiPageCreate,
    WikiPageMove,
    WikiTree,
)

BASE = "workspaces/<str:slug>/projects/<uuid:project_id>/wiki/"

W = "workspaces/<str:slug>/"
D = f"{W}pages/<uuid:page_id>/"
THREAD = f"{D}comment-threads/<uuid:thread_id>/"
MEMBERS = "members/<uuid:project_member_id>/"
COLLECTION = f"{BASE}collections/<uuid:collection_id>/"

urlpatterns = [
    path(f"{W}wiki/pages/", WorkspaceWikiPages.as_view()),
    path(f"{W}wiki/collections/", WorkspaceWikiCollections.as_view()),
    path(f"{W}wiki/page-labels/", WikiPageLabels.as_view(http_method_names=["get", "post", "head", "options"])),
    path(
        f"{W}wiki/page-labels/<uuid:label_id>/",
        WikiPageLabels.as_view(http_method_names=["patch", "delete", "options"]),
    ),
    path(D, WorkspacePageDetail.as_view()),
    path(f"{D}work-item-links/", PageWorkItemLinks.as_view(http_method_names=["get", "post", "head", "options"])),
    path(f"{D}work-item-links/<uuid:issue_id>/", PageWorkItemLinks.as_view(http_method_names=["delete", "options"])),
    path(f"{W}projects/<uuid:project_id>/issues/<uuid:issue_id>/page-links/", WorkItemPageLinks.as_view()),
    path(f"{D}embed-refs/", PageEmbedRegistration.as_view()),
    path(f"{D}embed-refs/resolve/", PageEmbedResolution.as_view()),
    path(f"{D}work-items/from-selection/", WorkItemFromSelection.as_view()),
    path(f"{D}versions/", PageVersionsV2.as_view()),
    path(f"{D}versions/<uuid:version_id>/", PageVersionsV2.as_view()),
    path(f"{D}versions/<uuid:version_id>/restore/", PageVersionRestoreV2.as_view()),
    path(
        f"{W}projects/<uuid:project_id>/pages/<uuid:page_id>/versions/<uuid:version_id>/restore/",
        PageVersionRestoreV2.as_view(),
    ),
    path(f"{D}version-diff/", PageVersionDiffV2.as_view()),
    path(f"{D}subscription/", PageSubscriptionEndpoint.as_view()),
    path(f"{D}subscribers/", PageSubscriberEndpoint.as_view(http_method_names=["get", "head", "options"])),
    path(f"{D}subscribers/<uuid:user_id>/", PageSubscriberEndpoint.as_view(http_method_names=["delete", "options"])),
    path(f"{W}wiki/exports/", PageExportEndpoint.as_view(http_method_names=["post", "options"])),
    path(
        f"{W}wiki/exports/<uuid:export_id>/", PageExportEndpoint.as_view(http_method_names=["get", "head", "options"])
    ),
    path(f"{W}wiki/exports/<uuid:export_id>/download/", PageExportDownload.as_view()),
    path(f"{D}labels/", WikiPageLabelAssignments.as_view()),
    path(f"{D}sharing/", PageSharing.as_view()),
    path(f"{D}sharing/{MEMBERS}", GrantMember.as_view()),
    path(f"{COLLECTION}members/", CollectionMembers.as_view()),
    path(f"{COLLECTION}{MEMBERS}", GrantMember.as_view()),
    path(f"{D}comment-threads/", PageThreads.as_view(http_method_names=["get", "post", "head", "options"])),
    path(THREAD, PageThreads.as_view(http_method_names=["patch", "delete", "options"])),
    path(f"{THREAD}comments/", PageComments.as_view(http_method_names=["get", "post", "head", "options"])),
    path(
        f"{THREAD}comments/<uuid:comment_id>/", PageComments.as_view(http_method_names=["patch", "delete", "options"])
    ),
    path(f"{BASE}collections/", WikiCollectionList.as_view(), name="wiki-collections"),
    path(f"{BASE}collections/order/", WikiCollectionOrder.as_view(), name="wiki-collection-order"),
    path(f"{BASE}collections/<uuid:collection_id>/", WikiCollection.as_view(), name="wiki-collection"),
    path(f"{BASE}tree/", WikiTree.as_view(), name="wiki-tree"),
    path(f"{BASE}pages/", WikiPageCreate.as_view(), name="wiki-pages"),
    path(f"{BASE}pages/<uuid:page_id>/move/", WikiPageMove.as_view(), name="wiki-page-move"),
]
