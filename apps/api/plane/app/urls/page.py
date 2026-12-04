# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.urls import path


from plane.app.views import (
    PageViewSet,
    PageFavoriteViewSet,
    PagesDescriptionViewSet,
    PageVersionEndpoint,
    PageDuplicateEndpoint,
    PageLiveAccessEndpoint,
)

from plane.app.views.page.protocol import InternalPageLiveEndpoint, PageAccessChangeEndpoint, PageLiveTokenEndpoint


internal_live = "internal/live/v1/"
urlpatterns = [
    path("workspaces/<str:slug>/pages/<uuid:page_id>/live-token/", PageLiveTokenEndpoint.as_view()),
    path("workspaces/<str:slug>/page-access-changes/<uuid:operation_id>/", PageAccessChangeEndpoint.as_view()),
    path(f"{internal_live}nodes/register/", InternalPageLiveEndpoint.as_view(), {"action": "register"}),
    path(f"{internal_live}nodes/retire/", InternalPageLiveEndpoint.as_view(), {"action": "retire"}),
    path(f"{internal_live}fences/check/", InternalPageLiveEndpoint.as_view(), {"action": "check"}),
    path(
        f"{internal_live}access-changes/<uuid:operation_id>/ack/", InternalPageLiveEndpoint.as_view(), {"action": "ack"}
    ),
    path(f"{internal_live}tokens/redeem/", InternalPageLiveEndpoint.as_view(), {"action": "redeem"}),
    path(f"{internal_live}pages/<uuid:page_id>/snapshot/", InternalPageLiveEndpoint.as_view(), {"action": "snapshot"}),
    path(f"{internal_live}pages/<uuid:page_id>/commits/", InternalPageLiveEndpoint.as_view(), {"action": "commit"}),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/pages-summary/",
        PageViewSet.as_view({"get": "summary"}),
        name="project-pages-summary",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/pages/",
        PageViewSet.as_view({"get": "list", "post": "create"}),
        name="project-pages",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/pages/<uuid:page_id>/",
        PageViewSet.as_view({"get": "retrieve", "patch": "partial_update", "delete": "destroy"}),
        name="project-pages",
    ),
    # favorite pages
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/favorite-pages/<uuid:page_id>/",
        PageFavoriteViewSet.as_view({"post": "create", "delete": "destroy"}),
        name="user-favorite-pages",
    ),
    # archived pages
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/pages/<uuid:page_id>/archive/",
        PageViewSet.as_view({"post": "archive", "delete": "unarchive"}),
        name="project-page-archive-unarchive",
    ),
    # lock and unlock
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/pages/<uuid:page_id>/lock/",
        PageViewSet.as_view({"post": "lock", "delete": "unlock"}),
        name="project-pages-lock-unlock",
    ),
    # private and public page
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/pages/<uuid:page_id>/access/",
        PageViewSet.as_view({"post": "access"}),
        name="project-pages-access",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/pages/<uuid:page_id>/description/",
        PagesDescriptionViewSet.as_view({"get": "retrieve", "patch": "partial_update"}),
        name="page-description",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/pages/<uuid:page_id>/versions/",
        PageVersionEndpoint.as_view(),
        name="page-versions",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/pages/<uuid:page_id>/versions/<uuid:pk>/",
        PageVersionEndpoint.as_view(),
        name="page-versions",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/pages/<uuid:page_id>/duplicate/",
        PageDuplicateEndpoint.as_view(),
        name="page-duplicate",
    ),
    # live server per-connection access check
    path(
        "workspaces/<str:slug>/pages/<uuid:page_id>/live-access/",
        PageLiveAccessEndpoint.as_view(),
        name="page-live-access",
    ),
]
