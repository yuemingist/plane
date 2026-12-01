# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.urls import path

from plane.app.views.wiki import (
    WikiCollection,
    WikiCollectionList,
    WikiCollectionOrder,
    WikiPageCreate,
    WikiPageMove,
    WikiTree,
)

BASE = "workspaces/<str:slug>/projects/<uuid:project_id>/wiki/"

urlpatterns = [
    path(f"{BASE}collections/", WikiCollectionList.as_view(), name="wiki-collections"),
    path(f"{BASE}collections/order/", WikiCollectionOrder.as_view(), name="wiki-collection-order"),
    path(f"{BASE}collections/<uuid:collection_id>/", WikiCollection.as_view(), name="wiki-collection"),
    path(f"{BASE}tree/", WikiTree.as_view(), name="wiki-tree"),
    path(f"{BASE}pages/", WikiPageCreate.as_view(), name="wiki-pages"),
    path(f"{BASE}pages/<uuid:page_id>/move/", WikiPageMove.as_view(), name="wiki-page-move"),
]
