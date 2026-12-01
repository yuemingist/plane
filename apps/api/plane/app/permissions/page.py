# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from rest_framework.permissions import SAFE_METHODS, BasePermission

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

        if page_id:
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
