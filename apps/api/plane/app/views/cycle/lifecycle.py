# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import serializers
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response

from plane.app.permissions import ROLE
from plane.app.views.base import BaseAPIView
from plane.db.models import Cycle, Project
from plane.utils.cycle_schedule import (
    COMPLETED,
    CURRENT,
    UPCOMING,
    CycleConflict,
    cycle_status,
    rollover_payload,
    status_queryset,
    validate_no_overlap,
)
from plane.utils.cycle_transfer_issues import build_cycle_progress_snapshot, move_incomplete_cycle_items
from plane.utils.host import base_host
from plane.utils.project_issue_lock import exclusive_project_issue_scope
from plane.utils.project_issue_summary import project_membership


class CompletionInput(serializers.Serializer):
    rollover = serializers.BooleanField(default=False)
    target_cycle_id = serializers.UUIDField(required=False, allow_null=True)

    def validate(self, attrs):
        if attrs.get("target_cycle_id") and not attrs["rollover"]:
            raise serializers.ValidationError({"target_cycle_id": "Enable rollover to choose a destination."})
        return attrs


class LifecycleEndpoint(BaseAPIView):
    lock_project_scope = False  # Acquire the exclusive scope before interacting with cycles.

    @staticmethod
    def scope(request, slug, project_id):
        membership = project_membership(request.user, slug, project_id)
        if membership.role == ROLE.GUEST.value:
            raise PermissionDenied("Only a project admin or member can start or complete cycles.")
        project = get_object_or_404(
            Project.objects.select_for_update(of=("self",)),
            pk=project_id,
            workspace_id=membership.workspace_id,
            archived_at__isnull=True,
        )
        cycles = Cycle.objects.filter(project=project, workspace_id=membership.workspace_id, archived_at__isnull=True)
        return project, cycles.select_for_update(of=("self",))

    @staticmethod
    def data(cycle, now):
        return {
            "id": cycle.id,
            "status": cycle_status(cycle, now),
            "manual_started_at": cycle.manual_started_at,
            "manual_completed_at": cycle.manual_completed_at,
            "rollover": rollover_payload(cycle),
        }


class CycleStartEndpoint(LifecycleEndpoint):
    def post(self, request, slug, project_id, cycle_id):
        with exclusive_project_issue_scope(project_id):
            project, cycles = self.scope(request, slug, project_id)
            cycle = get_object_or_404(cycles, pk=cycle_id)
            now = timezone.now()
            status = cycle_status(cycle, now)
            if not cycle.start_date or not cycle.end_date or status == COMPLETED:
                raise CycleConflict(
                    {
                        "code": "cycle_not_startable",
                        "detail": "Only non-completed cycles with both planned dates can start.",
                    }
                )
            if status != CURRENT:
                validate_no_overlap(project, now, cycle.end_date, exclude_id=cycle.id)
                cycle.manual_started_at = now
                cycle.save(update_fields=["manual_started_at", "updated_at", "updated_by"])
            return Response(self.data(cycle, now))


class CycleCompleteEndpoint(LifecycleEndpoint):
    def post(self, request, slug, project_id, cycle_id):
        serializer = CompletionInput(data=request.data)
        serializer.is_valid(raise_exception=True)
        rollover = serializer.validated_data["rollover"]
        target_id = serializer.validated_data.get("target_cycle_id")
        with exclusive_project_issue_scope(project_id):
            project, cycles = self.scope(request, slug, project_id)
            cycle = get_object_or_404(cycles, pk=cycle_id)
            now = timezone.now()
            current_status = cycle_status(cycle, now)
            if not cycle.start_date or not cycle.end_date or current_status not in (CURRENT, COMPLETED):
                raise CycleConflict(
                    {"code": "cycle_not_completable", "detail": "Start the dated cycle before completing it."}
                )
            if cycle.rolled_at is not None:
                if rollover and target_id and target_id != cycle.rollover_target_id:
                    raise CycleConflict(
                        {
                            "code": "cycle_already_rolled",
                            "detail": "The cycle already rolled to a different destination.",
                        }
                    )
                return Response(self.data(cycle, now))
            if rollover:
                target = self.resolve_destination(project, cycles.exclude(pk=cycle.id), target_id, now)
                if not target:
                    raise CycleConflict(
                        {
                            "code": "cycle_rollover_target_unavailable",
                            "detail": "No eligible destination cycle was found.",
                        }
                    )
                if current_status == CURRENT:
                    cycle.manual_completed_at = now
                cycle.rolled_count = move_incomplete_cycle_items(
                    cycle,
                    target,
                    actor_id=request.user.id,
                    origin=base_host(request=request, is_app=True),
                )
                cycle.rollover_target_id, cycle.rolled_at = target.id, now
            elif current_status == CURRENT:
                cycle.manual_completed_at = now
            if not cycle.progress_snapshot:
                cycle.progress_snapshot = build_cycle_progress_snapshot(cycle)
            cycle.save(
                update_fields=[
                    "manual_completed_at",
                    "progress_snapshot",
                    "rolled_count",
                    "rolled_at",
                    "rollover_target_id",
                    "updated_at",
                    "updated_by",
                ]
            )
            return Response(self.data(cycle, now))

    @staticmethod
    def resolve_destination(project, cycles, target_id, now):
        candidates = status_queryset(cycles.filter(start_date__isnull=False, end_date__isnull=False), now)
        if target_id is not None:
            statuses = (UPCOMING, CURRENT) if project.is_parallel_cycles_enabled else (UPCOMING,)
            return candidates.filter(id=target_id, status__in=statuses).first()
        return (
            candidates.filter(
                status__in=(UPCOMING, CURRENT),
                start_date__gte=now,
                manual_started_at__isnull=True,
            )
            .order_by("start_date", "id")
            .first()
        )
