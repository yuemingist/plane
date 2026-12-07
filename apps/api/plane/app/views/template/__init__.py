# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from .page import (
    ProjectPageTemplateDetailEndpoint,
    ProjectPageTemplateInstantiateEndpoint,
    ProjectPageTemplateListCreateEndpoint,
    WorkspacePageTemplateDetailEndpoint,
    WorkspacePageTemplateInstantiateEndpoint,
    WorkspacePageTemplateListCreateEndpoint,
)
from .project import (
    WorkspaceProjectTemplateDetailEndpoint,
    WorkspaceProjectTemplateInstantiateEndpoint,
    WorkspaceProjectTemplateListCreateEndpoint,
)

__all__ = [
    "ProjectPageTemplateDetailEndpoint",
    "ProjectPageTemplateInstantiateEndpoint",
    "ProjectPageTemplateListCreateEndpoint",
    "WorkspacePageTemplateDetailEndpoint",
    "WorkspacePageTemplateInstantiateEndpoint",
    "WorkspacePageTemplateListCreateEndpoint",
    "WorkspaceProjectTemplateDetailEndpoint",
    "WorkspaceProjectTemplateInstantiateEndpoint",
    "WorkspaceProjectTemplateListCreateEndpoint",
]
