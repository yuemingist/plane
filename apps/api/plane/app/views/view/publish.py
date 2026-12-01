# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.db import transaction
from django.shortcuts import get_object_or_404
from rest_framework import status
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response

from plane.app.permissions import ROLE
from plane.app.views.base import BaseAPIView
from plane.db.models import IssueView
from plane.utils.filters import IssueFilterSet
from plane.utils.view_policy import active_project_members
from plane.utils.view_publication import (
    PublicationConflict,
    active_publications,
    create_publication,
    revoke_view_publication,
)


class ViewPublicationEndpoint(BaseAPIView):
    filterset_class = IssueFilterSet

    def view(self, request, slug, project_id, view_id, *, lock=False):
        membership = (
            active_project_members()
            .filter(
                workspace__slug=slug,
                workspace__deleted_at__isnull=True,
                project_id=project_id,
                member=request.user,
                role=ROLE.ADMIN.value,
            )
            .first()
        )
        if not membership:
            raise PermissionDenied("Only a project admin can publish views.")
        queryset = IssueView.objects.filter(
            workspace_id=membership.workspace_id,
            project_id=project_id,
            archived_at__isnull=True,
        ).select_related("project")
        if lock:
            queryset = queryset.select_for_update(of=("self",))
        return get_object_or_404(queryset, pk=view_id)

    @staticmethod
    def publication_status(publication):
        return {
            "published": publication is not None,
            "anchor": publication.anchor if publication else None,
            "published_at": publication.created_at if publication else None,
        }

    def get(self, request, slug, project_id, view_id):
        view = self.view(request, slug, project_id, view_id)
        return Response(self.publication_status(active_publications().filter(view=view).first()))

    @transaction.atomic
    def post(self, request, slug, project_id, view_id):
        view = self.view(request, slug, project_id, view_id, lock=True)
        if view.access != IssueView.Access.PROJECT:
            raise PublicationConflict(
                {"code": "view_not_project_visible", "detail": "Private views cannot be published."}
            )
        publication = active_publications().filter(view=view).first()
        if publication:
            return Response(self.publication_status(publication))
        return Response(
            self.publication_status(create_publication(view, request, self)), status=status.HTTP_201_CREATED
        )

    @transaction.atomic
    def delete(self, request, slug, project_id, view_id):
        view = self.view(request, slug, project_id, view_id, lock=True)
        revoke_view_publication(view)
        return Response(status=status.HTTP_204_NO_CONTENT)

    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        response["Cache-Control"] = "no-store"
        return response
