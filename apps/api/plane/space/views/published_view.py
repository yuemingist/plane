# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.shortcuts import get_object_or_404
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from plane.utils.paginator import BasePaginator
from plane.utils.view_publication import active_publications, public_snapshot_items


class PublishedViewEndpoint(APIView, BasePaginator):
    """A view anchor never grants any of a project board's routes or operations."""

    authentication_classes = []
    permission_classes = [AllowAny]
    use_read_replica = False  # Immediate revoke, including anonymous reads.

    def get_publication(self, anchor):
        return get_object_or_404(active_publications().select_related("view"), anchor=anchor)

    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        response["Cache-Control"] = "no-store"
        response["Referrer-Policy"] = "no-referrer"
        response["X-Robots-Tag"] = "noindex, nofollow"
        return response


class PublishedViewMetaEndpoint(PublishedViewEndpoint):
    def get(self, request, anchor):
        publication = self.get_publication(anchor)
        return Response(
            {
                **publication.metadata,
                "published_at": publication.created_at,
                "read_only": True,
            }
        )


class PublishedViewItemsEndpoint(PublishedViewEndpoint):
    def get(self, request, anchor):
        items = public_snapshot_items(self.get_publication(anchor))
        return self.paginate(
            request,
            queryset=items,
            default_per_page=50,
            max_per_page=100,
            on_results=lambda rows: [row.snapshot for row in rows],
        )
