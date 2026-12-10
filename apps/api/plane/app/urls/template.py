# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.urls import path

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

urlpatterns = [
    path(
        "workspaces/<str:slug>/page-templates/",
        WorkspacePageTemplateListCreateEndpoint.as_view(),
        name="workspace-page-templates",
    ),
    path(
        "workspaces/<str:slug>/page-templates/<uuid:template_id>/",
        WorkspacePageTemplateDetailEndpoint.as_view(),
        name="workspace-page-template",
    ),
    path(
        "workspaces/<str:slug>/page-templates/<uuid:template_id>/instantiate/",
        WorkspacePageTemplateInstantiateEndpoint.as_view(),
        name="workspace-page-template-instantiate",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/page-templates/",
        ProjectPageTemplateListCreateEndpoint.as_view(),
        name="project-page-templates",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/page-templates/<uuid:template_id>/",
        ProjectPageTemplateDetailEndpoint.as_view(),
        name="project-page-template",
    ),
    path(
        "workspaces/<str:slug>/projects/<uuid:project_id>/page-templates/<uuid:template_id>/instantiate/",
        ProjectPageTemplateInstantiateEndpoint.as_view(),
        name="project-page-template-instantiate",
    ),
    path(
        "workspaces/<str:slug>/project-templates/",
        WorkspaceProjectTemplateListCreateEndpoint.as_view(),
        name="workspace-project-templates",
    ),
    path(
        "workspaces/<str:slug>/project-templates/<uuid:template_id>/",
        WorkspaceProjectTemplateDetailEndpoint.as_view(),
        name="workspace-project-template",
    ),
    path(
        "workspaces/<str:slug>/project-templates/<uuid:template_id>/instantiate/",
        WorkspaceProjectTemplateInstantiateEndpoint.as_view(),
        name="workspace-project-template-instantiate",
    ),
]
