# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.db import transaction
from django.shortcuts import get_object_or_404
from rest_framework import status
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response

from plane.app.permissions import ROLE, issue_hidden_from_guest
from plane.app.serializers.issue_recurrence import GeneratedIssueSerializer, IssueRecurrenceSerializer
from plane.app.views.base import BaseAPIView
from plane.db.models import Issue, IssueRecurrence, IssueRecurrenceOccurrence, ProjectMember, StateGroup
from plane.utils.issue_recurrence import next_occurrence, recurrence_today


class IssueRecurrenceBase(BaseAPIView):
    def initial(self, request, *args, **kwargs):
        super().initial(request, *args, **kwargs)
        slug, project_id, issue_id = (kwargs[key] for key in ("slug", "project_id", "issue_id"))
        member = (
            ProjectMember.objects.select_related("project")
            .filter(
                workspace__slug=slug,
                project_id=project_id,
                project__archived_at__isnull=True,
                project__deleted_at__isnull=True,
                member=request.user,
                is_active=True,
                role__in=[role.value for role in ROLE],
            )
            .first()
        )
        if not member:
            raise PermissionDenied()
        if issue_hidden_from_guest(request, slug, project_id, issue_id):
            raise PermissionDenied("You are not allowed to view this work item.")
        self.role = member.role
        self.project = member.project
        self.template = get_object_or_404(
            Issue.issue_objects, pk=issue_id, project_id=project_id, workspace_id=member.workspace_id
        )

    def check_can_configure(self):
        if self.role == ROLE.GUEST.value:
            raise PermissionDenied()

    def rules(self):
        return IssueRecurrence.objects.filter(template_issue=self.template)

    def generated(self):
        queryset = (
            IssueRecurrenceOccurrence.objects.filter(
                recurrence__template_issue=self.template,
                issue__project_id=self.template.project_id,
                issue__workspace_id=self.template.workspace_id,
                issue__deleted_at__isnull=True,
                issue__is_draft=False,
            )
            .exclude(issue__state__group=StateGroup.TRIAGE)
            .select_related("issue")
        )
        if self.role == ROLE.GUEST.value and not self.project.guest_view_all_features:
            queryset = queryset.filter(issue__created_by=self.request.user)
        return queryset


class IssueRecurrenceConfig(IssueRecurrenceBase):
    def rule_response(self, rule):
        rule.generated_count = self.generated().count()
        return Response(IssueRecurrenceSerializer(rule).data)

    def get(self, request, **kwargs):
        return self.rule_response(get_object_or_404(self.rules()))

    def put(self, request, **kwargs):
        self.check_can_configure()
        serializer = IssueRecurrenceSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        today = recurrence_today()
        with transaction.atomic():
            # Serializes two first-time PUTs even before a rule row exists.
            template = get_object_or_404(Issue.issue_objects.select_for_update(of=("self",)), pk=self.template.pk)
            rule = self.rules().select_for_update().first()
            if rule is None:
                rule = IssueRecurrence(template_issue=template, anchor_date=today, **data)
                rule.next_run_date = next_occurrence(rule, today)
                rule.save(created_by_id=request.user.pk)
            else:
                timing_changed = any(
                    getattr(rule, field) != data[field]
                    for field in ("frequency", "interval", "weekly_by_days", "monthly_by_date")
                )
                end_changed = rule.end_date != data["end_date"]
                resumed = rule.paused and not data["paused"]
                old_next = rule.next_run_date
                for field, value in data.items():
                    setattr(rule, field, value)
                if timing_changed:
                    rule.anchor_date = today
                    rule.next_run_date = next_occurrence(rule, today)
                elif end_changed or (resumed and (not old_next or old_next < today)):
                    rule.next_run_date = next_occurrence(rule, max(today, old_next) if old_next else today)
                rule.updated_by = request.user
                rule.save(disable_auto_set_user=True)
        return self.rule_response(rule)

    def delete(self, request, **kwargs):
        self.check_can_configure()
        # The occurrence ledger (including its unique dates) and generated work items survive cancellation.
        self.rules().delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class IssueRecurrenceGenerated(IssueRecurrenceBase):
    def get(self, request, **kwargs):
        return Response(GeneratedIssueSerializer(self.generated()[:20], many=True).data)
