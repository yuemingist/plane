# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.http import Http404
from rest_framework.permissions import SAFE_METHODS, BasePermission

from plane.db.models import WorkspaceMember
from plane.utils.page_access_fence import PageFenceError, workspace_fence

from plane.utils.page_policy import ROLE_EDITOR, accessible_page_links, active_page_project_members


class ProjectPagePermission(BasePermission):
    """Authorize the URL project and page using the same policy as Wiki reads."""

    def has_permission(self, request, view):
        if not request.user.is_authenticated:
            return False

        slug = view.kwargs.get("slug")
        project_id = view.kwargs.get("project_id")
        page_id = view.kwargs.get("page_id")
        if not slug or not project_id:
            return False

        fence = workspace_fence(slug)
        if fence and fence.pending_operation:
            if WorkspaceMember.objects.filter(
                workspace_id=fence.workspace_id, member=request.user, is_active=True
            ).exists():
                raise PageFenceError(503, "page_acl_pending")
            raise Http404
        if page_id:
            if (
                fence
                and fence.protocol_enabled
                and not accessible_page_links(request.user, slug=slug, project_id=project_id)
                .filter(page_id=page_id)
                .exists()
            ):
                raise Http404
            intent = "view" if request.method in SAFE_METHODS else ("delete" if request.method == "DELETE" else "edit")
            return (
                accessible_page_links(request.user, slug=slug, project_id=project_id, intent=intent)
                .filter(page_id=page_id)
                .exists()
            )

        members = active_page_project_members(request.user, slug=slug, project_id=project_id)
        if request.method in SAFE_METHODS:
            return members.exists()
        return request.method == "POST" and members.filter(role__in=ROLE_EDITOR).exists()
