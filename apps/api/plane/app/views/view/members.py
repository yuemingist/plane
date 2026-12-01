# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.db import transaction
from django.shortcuts import get_object_or_404
from rest_framework import serializers
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response

from plane.app.views.base import BaseAPIView
from plane.db.models import ViewMember
from plane.utils.view_policy import eligible_view_recipients, visible_project_views


class ViewMemberInput(serializers.Serializer):
    member_ids = serializers.ListField(child=serializers.UUIDField(), allow_empty=True, max_length=200)


class ViewMembersEndpoint(BaseAPIView):
    def owned_view(self, request, slug, project_id, view_id, *, lock=False):
        queryset = visible_project_views(request.user.id).filter(workspace__slug=slug, project_id=project_id)
        if lock:
            queryset = queryset.select_for_update(of=("self",))
        view = get_object_or_404(queryset, pk=view_id)
        if view.owned_by_id != request.user.id:
            raise PermissionDenied("Only the owner can manage sharing for this view.")
        return view

    def response(self, view):
        members = ViewMember.objects.filter(view=view, member__in=eligible_view_recipients(view)).order_by(
            "member__member_id"
        )
        return Response(
            {
                "members": [
                    {"member_id": user_id, "role": role}
                    for user_id, role in members.values_list("member__member_id", "role")
                ]
            }
        )

    def get(self, request, slug, project_id, view_id):
        return self.response(self.owned_view(request, slug, project_id, view_id))

    @transaction.atomic
    def put(self, request, slug, project_id, view_id):
        view = self.owned_view(request, slug, project_id, view_id, lock=True)
        if view.is_locked:
            raise ValidationError({"detail": "View is locked."})
        serializer = ViewMemberInput(data=request.data)
        serializer.is_valid(raise_exception=True)
        member_ids = set(serializer.validated_data["member_ids"])
        recipients = dict(
            eligible_view_recipients(view).filter(member_id__in=member_ids).values_list("member_id", "id")
        )
        if set(recipients) != member_ids:
            raise ValidationError({"member_ids": "Every recipient must be an eligible active member of this project."})

        rows = ViewMember.objects.filter(view=view)
        recipient_memberships = set(recipients.values())
        rows.exclude(member_id__in=recipient_memberships).delete()
        current = set(rows.values_list("member_id", flat=True))
        ViewMember.objects.bulk_create(
            [
                ViewMember(view=view, member_id=membership_id, role=ViewMember.Role.VIEWER, created_by=request.user)
                for membership_id in recipient_memberships - current
            ]
        )
        return self.response(view)
