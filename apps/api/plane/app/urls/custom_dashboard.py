# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.urls import path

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

COLLECTION = "workspaces/<str:slug>/custom-dashboards/"
BOARD = COLLECTION + "<uuid:dashboard_id>/"
WIDGET = BOARD + "widgets/<uuid:widget_id>/"

urlpatterns = [
    path(COLLECTION, DashboardCollection.as_view(), name="custom-dashboards"),
    path(BOARD, DashboardDetail.as_view(), name="custom-dashboard"),
    path(BOARD + "clone/", DashboardClone.as_view(), name="custom-dashboard-clone"),
    path(BOARD + "layout/", DashboardLayout.as_view(), name="custom-dashboard-layout"),
    path(BOARD + "shares/", DashboardShares.as_view(), name="custom-dashboard-shares"),
    path(BOARD + "widgets/", DashboardWidgetCollection.as_view(), name="custom-dashboard-widgets"),
    path(WIDGET, DashboardWidgetDetail.as_view(), name="custom-dashboard-widget"),
    path(WIDGET + "data/", DashboardWidgetData.as_view(), name="custom-dashboard-widget-data"),
]
