# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.db import transaction
from rest_framework.response import Response

from plane.app.views.base import BaseAPIView
from plane.app.views.page.collaboration import capabilities, page_actor, page_context, project_for, result, slice_cursor
from plane.app.views.page.protocol import no_store
from plane.db.models import PageSubscription, ProjectMember
from plane.utils.page_access_fence import PageFenceError
from plane.utils.page_notifications import subscription_scope


class PageSubscriptionEndpoint(BaseAPIView):
    def get(self, request, slug, page_id):
        _, page = page_context(request, slug, page_id)
        enabled = subscription_scope(request.user, page.workspace_id).filter(page_id=page_id).exists()
        subscribed = enabled and PageSubscription.objects.filter(page=page, user=request.user).exists()
        return no_store(Response({"subscribed": subscribed}))

    @transaction.atomic
    def put(self, request, slug, page_id):
        _, page = page_context(request, slug, page_id, write=True)
        if page.archived_at or not subscription_scope(request.user, page.workspace_id).filter(page_id=page_id).exists():
            raise PageFenceError(403, "page_action_forbidden")
        entries = PageSubscription.objects.filter(page=page)
        if not entries.filter(user=request.user).exists():
            if entries.count() >= 1000:
                raise PageFenceError(409, "page_subscriber_limit")
            entries.create(page=page, workspace_id=page.workspace_id, user=request.user)
        return no_store(Response({"subscribed": True}))

    @transaction.atomic
    def delete(self, request, slug, page_id):
        _, page = page_context(request, slug, page_id, write=True)
        PageSubscription.objects.filter(page=page, user=request.user).delete()
        return no_store(Response({"subscribed": False}))


def manager_scope(request, slug, page_id, *, write=False):
    fence, page = page_context(request, slug, page_id, write=write)
    project = project_for(request.user, page)
    admin = ProjectMember.objects.filter(project_id=project, member=request.user, is_active=True, role=20).exists()
    if not admin and not capabilities(request.user, page, project)["can_share"]:
        raise PageFenceError(403, "page_action_forbidden")
    return fence, page


class PageSubscriberEndpoint(BaseAPIView):
    def get(self, request, slug, page_id):
        fence, page = manager_scope(request, slug, page_id)
        entries = PageSubscription.objects.filter(page=page, user__is_active=True, user__is_bot=False).select_related(
            "user", "user__avatar_asset"
        )
        # A revocation transaction normally cleans the ledger; still re-test each returned principal.
        allowed = [
            row.user_id
            for row in entries
            if subscription_scope(row.user, page.workspace_id).filter(page_id=page.pk).exists()
        ]
        rows, cursor = slice_cursor(request, fence, entries.filter(user_id__in=allowed))
        return result([{**page_actor(row.user), "subscribed_at": row.created_at} for row in rows], cursor)

    @transaction.atomic
    def delete(self, request, slug, page_id, user_id):
        _, page = manager_scope(request, slug, page_id, write=True)
        PageSubscription.objects.filter(page=page, user_id=user_id).delete()
        return Response(status=204)
