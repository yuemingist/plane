# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from datetime import UTC, datetime, time
from zoneinfo import ZoneInfo

from django.db import transaction
from django.db.models import Case, CharField, F, JSONField, Value, When
from django.db.models.functions import Coalesce, JSONObject
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework.exceptions import APIException, ValidationError

from plane.db.models import Cycle, Project, ProjectMember

CURRENT = "CURRENT"
UPCOMING = "UPCOMING"
COMPLETED = "COMPLETED"
DRAFT = "DRAFT"
DATE_FIELDS = {"start_date", "end_date"}
LIFECYCLE_FIELDS = ("status", "manual_started_at", "manual_completed_at", "rollover")


class CycleConflict(APIException):
    status_code = 409


def is_restricted_cycle_reader(user, slug, project_id):
    return ProjectMember.objects.filter(
        member=user,
        workspace__slug=slug,
        project_id=project_id,
        is_active=True,
        role=5,
        project__guest_view_all_features=False,
    ).exists()


def effective_start(cycle):
    return cycle.manual_started_at or cycle.start_date


def cycle_status(cycle, now=None):
    now = now or timezone.now()
    start, end = effective_start(cycle), cycle.end_date
    if cycle.manual_completed_at or (end and end < now):
        return COMPLETED
    if start and end and start <= now <= end:
        return CURRENT
    if start and start > now:
        return UPCOMING
    return DRAFT


def status_queryset(queryset, now=None):
    now = now or timezone.now()
    return queryset.alias(effective_start=Coalesce("manual_started_at", "start_date")).annotate(
        status=Case(
            When(manual_completed_at__isnull=False, then=Value(COMPLETED)),
            When(end_date__lt=now, then=Value(COMPLETED)),
            When(effective_start__lte=now, end_date__gte=now, then=Value(CURRENT)),
            When(effective_start__gt=now, then=Value(UPCOMING)),
            default=Value(DRAFT),
            output_field=CharField(),
        ),
        rollover=Case(
            When(
                rolled_at__isnull=False,
                then=JSONObject(target_cycle_id=F("rollover_target_id"), moved_count=F("rolled_count")),
            ),
            default=Value(None),
            output_field=JSONField(),
        ),
    )


def scheduled_cycles(project):
    return Cycle.objects.filter(
        project_id=project.id,
        workspace_id=project.workspace_id,
        archived_at__isnull=True,
        manual_completed_at__isnull=True,
        start_date__isnull=False,
        end_date__isnull=False,
    ).alias(effective_start=Coalesce("manual_started_at", "start_date"))


def has_schedule_overlap(project, start, end, *, exclude_id=None):
    return (
        scheduled_cycles(project).exclude(pk=exclude_id).filter(effective_start__lte=end, end_date__gte=start).exists()
    )


def validate_no_overlap(project, start, end, *, exclude_id=None):
    if (
        start
        and end
        and not project.is_parallel_cycles_enabled
        and has_schedule_overlap(
            project,
            start,
            end,
            exclude_id=exclude_id,
        )
    ):
        raise CycleConflict({"code": "cycle_date_overlap", "detail": "The dates overlap another cycle."})


def validate_parallel_toggle(project, enabled):
    if not project.is_parallel_cycles_enabled or enabled:
        return
    previous_end = None
    windows = scheduled_cycles(project).filter(end_date__gte=timezone.now()).order_by("effective_start", "id")
    # Alias cannot be selected directly; promote it for the sweep.
    for start, end in windows.annotate(window_start=F("effective_start")).values_list("window_start", "end_date"):
        if previous_end is not None and start <= previous_end:
            raise CycleConflict(
                {
                    "code": "cycle_date_overlap",
                    "detail": "Resolve overlapping active or future cycles before disabling parallel cycles.",
                }
            )
        previous_end = end


def normalize_cycle_dates(data, project, cycle=None):
    tz = ZoneInfo(project.timezone)
    now = timezone.now()
    for key in DATE_FIELDS & data.keys():
        if data[key] is None:
            continue
        day = data[key].date()
        previous = getattr(cycle, key, None)
        if previous and previous.astimezone(tz).date() == day:
            data[key] = previous
        elif key == "start_date" and day == now.astimezone(tz).date():
            data[key] = now
        else:
            boundary = time(0, 0, 1) if key == "start_date" else time(23, 59)
            data[key] = datetime.combine(day, boundary, tzinfo=tz).astimezone(UTC)
    return data


def validate_cycle_schedule(project, data, cycle=None):
    if not DATE_FIELDS.intersection(data):
        return
    start = data.get("start_date", cycle.start_date if cycle else None)
    end = data.get("end_date", cycle.end_date if cycle else None)
    if cycle and (start, end) == (cycle.start_date, cycle.end_date):
        return  # Never require existing schedules to be repaired on an unrelated edit.
    if (start is None) != (end is None) or (start and start > end):
        raise ValidationError({"end_date": "Supply both dates, with end on or after start, or clear both."})
    if cycle and cycle.manual_started_at:
        if not start or end < cycle.manual_started_at:
            raise ValidationError({"end_date": "A started cycle must retain an end at or after its actual start."})
        start = cycle.manual_started_at
    validate_no_overlap(project, start, end, exclude_id=cycle.id if cycle else None)


class CycleScheduleWriteMixin:
    # Serialize persistence with toggle/start/complete, not only the UI's preflight.
    @transaction.atomic
    def create(self, validated_data):
        project = get_object_or_404(
            Project.objects.select_for_update(of=("self",)), pk=validated_data["project_id"], archived_at__isnull=True
        )
        normalize_cycle_dates(validated_data, project)
        validate_cycle_schedule(project, validated_data)
        return super().create(validated_data)

    @transaction.atomic
    def update(self, instance, validated_data):
        project = get_object_or_404(
            Project.objects.select_for_update(of=("self",)), pk=instance.project_id, archived_at__isnull=True
        )
        current = get_object_or_404(
            Cycle.objects.select_for_update(of=("self",)),
            pk=instance.pk,
            project=project,
            workspace_id=project.workspace_id,
        )
        if current.archived_at:
            raise ValidationError({"detail": "Archived cycle cannot be updated."})
        if cycle_status(current) == COMPLETED and set(validated_data) - {"sort_order"}:
            raise ValidationError({"detail": "Completed cycles cannot be edited."})
        normalize_cycle_dates(validated_data, project, current)
        validate_cycle_schedule(project, validated_data, current)
        return super().update(current, validated_data)


class ProjectCycleFlagUpdateMixin:
    @transaction.atomic
    def update(self, instance, validated_data):
        # Refresh under the same project lock even on unrelated edits; an old serializer
        # instance must never write back a stale value of the schedule setting.
        instance = get_object_or_404(Project.objects.select_for_update(of=("self",)), pk=instance.pk)
        if "is_parallel_cycles_enabled" in validated_data:
            validate_parallel_toggle(instance, validated_data["is_parallel_cycles_enabled"])
        return super().update(instance, validated_data)


def rollover_payload(cycle):
    if cycle.rolled_at is None:
        return None
    return {"target_cycle_id": str(cycle.rollover_target_id), "moved_count": cycle.rolled_count}
