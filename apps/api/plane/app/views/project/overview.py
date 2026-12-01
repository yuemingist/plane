# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from zoneinfo import ZoneInfo

from django.db.models import F
from django.utils import timezone
from rest_framework import serializers
from rest_framework.response import Response

from plane.app.views.base import BaseAPIView
from plane.db.models import IssueActivity, StateGroup
from plane.utils.project_issue_summary import progress_counts, project_membership, visible_project_issues


class ProjectOverviewQuery(serializers.Serializer):
    limit = serializers.IntegerField(min_value=1, max_value=20, default=10)


def recent_updates(membership, issues, limit):
    events = (
        IssueActivity.objects.filter(
            workspace_id=membership.workspace_id,
            project_id=membership.project_id,
            issue_id__in=issues.order_by().values("id"),
        )
        .exclude(field__in=("comment", "vote", "reaction", "draft"))
        .select_related("issue", "actor__avatar_asset")
        .order_by("-created_at", "-id")[:limit]
    )
    return [
        {
            "id": event.id,
            "issue_id": event.issue_id,
            "issue_name": event.issue.name,
            "sequence_id": event.issue.sequence_id,
            "actor": {
                "id": event.actor_id,
                "display_name": event.actor.display_name,
                "avatar_url": event.actor.avatar_url,
            }
            if event.actor
            else None,
            "field": event.field,
            "verb": event.verb,
            "created_at": event.created_at,
        }
        for event in events
    ]


class ProjectOverviewEndpoint(BaseAPIView):
    def get(self, request, slug, project_id):
        membership = project_membership(request.user, slug, project_id)
        query = ProjectOverviewQuery(data=request.query_params)
        query.is_valid(raise_exception=True)
        limit = query.validated_data["limit"]
        project = membership.project
        issues = visible_project_issues(membership)
        today = timezone.localdate(timezone=ZoneInfo(project.timezone))
        upcoming = list(
            issues.filter(target_date__gte=today)
            .exclude(state__group__in=(StateGroup.COMPLETED, StateGroup.CANCELLED))
            .order_by("target_date", "sequence_id", "id")
            .values("id", "name", "sequence_id", "state_id", "priority", "target_date", state_group=F("state__group"))[
                :limit
            ]
        )
        return Response(
            {
                "project": {
                    "id": project.id,
                    "name": project.name,
                    "identifier": project.identifier,
                    "description": project.description,
                    "description_html": project.description_html,
                    "cover_image": project.cover_image,
                    "cover_image_url": project.cover_image_url,
                },
                "progress": issues.aggregate(**progress_counts()),
                "recent_updates": recent_updates(membership, issues, limit),
                "upcoming_issues": upcoming,
            }
        )
