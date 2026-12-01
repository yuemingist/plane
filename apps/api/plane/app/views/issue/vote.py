# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.db import transaction
from django.db.models import Count, Max, Q
from django.shortcuts import get_object_or_404
from rest_framework import serializers
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response

from plane.app.permissions import ROLE, issue_hidden_from_guest
from plane.app.views.base import BaseAPIView
from plane.db.models import Issue, IssueVote, ProjectMember


class VoteInput(serializers.Serializer):
    vote = serializers.ChoiceField(choices=(-1, 1))

    def validate_vote(self, value):
        if type(self.initial_data["vote"]) is not int:
            raise serializers.ValidationError("Vote must be the integer 1 or -1.")
        return value


class IssueVoteEndpoint(BaseAPIView):
    def issue(self, slug, project_id, issue_id, *, lock=False):
        if not ProjectMember.objects.filter(
            workspace__slug=slug,
            project_id=project_id,
            project__workspace__slug=slug,
            project__archived_at__isnull=True,
            project__deleted_at__isnull=True,
            member=self.request.user,
            is_active=True,
            role__in=[role.value for role in ROLE],
        ).exists():
            raise PermissionDenied()
        if issue_hidden_from_guest(self.request, slug, project_id, issue_id):
            raise PermissionDenied("You are not allowed to view this work item.")
        queryset = Issue.issue_objects.filter(
            workspace__slug=slug, project_id=project_id, project__workspace__slug=slug
        )
        if lock:
            queryset = queryset.select_for_update(of=("self",))
        return get_object_or_404(queryset, pk=issue_id)

    @staticmethod
    def votes(issue):
        return IssueVote.objects.filter(
            issue_id=issue.pk,
            project_id=issue.project_id,
            workspace_id=issue.workspace_id,
            scope=IssueVote.Scope.PROJECT,
        )

    def summary(self, issue):
        return Response(
            self.votes(issue).aggregate(
                upvotes=Count("pk", filter=Q(vote=1)),
                downvotes=Count("pk", filter=Q(vote=-1)),
                my_vote=Max("vote", filter=Q(actor_id=self.request.user.id)),
            )
        )

    def get(self, request, slug, project_id, issue_id):
        return self.summary(self.issue(slug, project_id, issue_id))

    @transaction.atomic
    def post(self, request, slug, project_id, issue_id):
        issue = self.issue(slug, project_id, issue_id, lock=True)
        serializer = VoteInput(data=request.data)
        serializer.is_valid(raise_exception=True)
        choice = serializer.validated_data["vote"]
        vote, created = self.votes(issue).get_or_create(
            issue=issue,
            project_id=issue.project_id,
            workspace_id=issue.workspace_id,
            actor=request.user,
            scope=IssueVote.Scope.PROJECT,
            defaults={"vote": choice},
        )
        if not created and vote.vote != choice:
            vote.vote = choice
            vote.updated_by = request.user
            vote.save(disable_auto_set_user=True, update_fields=("vote", "updated_at", "updated_by"))
        return self.summary(issue)

    @transaction.atomic
    def delete(self, request, slug, project_id, issue_id):
        issue = self.issue(slug, project_id, issue_id, lock=True)
        self.votes(issue).filter(actor=request.user).delete()
        return self.summary(issue)
