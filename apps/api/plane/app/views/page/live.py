# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from rest_framework import status
from rest_framework.response import Response

from plane.app.views.base import BaseAPIView
from plane.utils.page_access_fence import workspace_fence
from plane.utils.page_policy import accessible_page_links


class PageLiveAccessEndpoint(BaseAPIView):
    """Authorize each new socket by the session user, not by the first room loader."""

    def get(self, request, slug, page_id):
        fence = workspace_fence(slug)
        if fence and fence.protocol_enabled:
            return Response({"error": "Page not found"}, status=status.HTTP_404_NOT_FOUND)
        action = request.query_params.get("action")
        if action not in ("view", "edit"):
            return Response({"error": "action must be view or edit"}, status=status.HTTP_400_BAD_REQUEST)

        def project_for(intent):
            return (
                accessible_page_links(request.user, slug=slug, intent=intent)
                .filter(page_id=page_id)
                .order_by("project_id")
                .values_list("project_id", flat=True)
                .first()
            )

        if project_id := project_for("edit"):
            data = {"project_id": str(project_id)}
            if action == "view":
                data["read_only"] = False
            return Response(data)
        if action == "view" and (project_id := project_for("view")):
            return Response({"project_id": str(project_id), "read_only": True})
        return Response({"error": "Page not found"}, status=status.HTTP_404_NOT_FOUND)
