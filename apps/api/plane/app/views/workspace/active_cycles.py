# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.db.models import Count, Exists, F, OuterRef, Q, Sum
from django.utils import timezone
from rest_framework import serializers

from plane.app.permissions import ROLE, WorkspaceViewerPermission
from plane.app.serializers.cycle import CycleSerializer
from plane.app.views.base import BaseAPIView
from plane.db.models import Cycle, CycleIssue, ProjectMember, StateGroup, UserFavorite
from plane.utils.estimate import estimate_value_as_float
from plane.utils.cycle_schedule import CURRENT, status_queryset

ACTIVE_GROUPS = (
    StateGroup.BACKLOG,
    StateGroup.UNSTARTED,
    StateGroup.STARTED,
    StateGroup.COMPLETED,
    StateGroup.CANCELLED,
)
ESTIMATE_FILTER = Q(issue__estimate_point__estimate__type="points")


class ActiveCycleSerializer(CycleSerializer):
    project_detail = serializers.SerializerMethodField()
    archived_at = serializers.DateTimeField(read_only=True)
    version = serializers.IntegerField(read_only=True)

    class Meta(CycleSerializer.Meta):
        fields = [*CycleSerializer.Meta.fields, "project_detail", "archived_at", "version"]

    def get_project_detail(self, cycle):
        return {
            "id": str(cycle.project_id),
            "name": cycle.project.name,
            "identifier": cycle.project.identifier,
            "logo_props": cycle.project.logo_props,
        }

    def to_representation(self, cycle):
        data = super().to_representation(cycle)
        for key, value in cycle.progress_snapshot.items():
            if key.endswith("_estimate_points"):
                data[key] = value
        return data


def cycle_progress(cycle_ids, user):
    """Compute live counters in one query, excluding rows the caller cannot read."""
    restricted_guest = Q(project__guest_view_all_features=False) & Exists(
        ProjectMember.objects.filter(
            project_id=OuterRef("project_id"),
            workspace_id=OuterRef("workspace_id"),
            member=user,
            is_active=True,
            role=ROLE.GUEST.value,
        )
    )
    counts = {f"{group}_issues": Count("issue_id", filter=Q(issue__state__group=group)) for group in ACTIVE_GROUPS}
    sums = {
        f"{group}_estimate_points": Sum(
            "point_value", filter=ESTIMATE_FILTER & Q(issue__state__group=group), default=0.0
        )
        for group in ACTIVE_GROUPS
    }
    rows = (
        CycleIssue.objects.filter(
            cycle_id__in=cycle_ids,
            project_id=F("cycle__project_id"),
            workspace_id=F("cycle__workspace_id"),
            issue__workspace_id=F("workspace_id"),
            issue__project_id=F("project_id"),
            issue__archived_at__isnull=True,
            issue__deleted_at__isnull=True,
            issue__is_draft=False,
        )
        .exclude(issue__state__group=StateGroup.TRIAGE)
        .filter(~restricted_guest | Q(issue__created_by=user))
        .annotate(point_value=estimate_value_as_float("issue__estimate_point__value"))
        .order_by()
        .values("cycle_id")
        .annotate(
            total_issues=Count("issue_id"),
            total_estimate_points=Sum("point_value", filter=ESTIMATE_FILTER, default=0.0),
            **counts,
            **sums,
        )
    )
    return {row.pop("cycle_id"): row for row in rows}


class WorkspaceActiveCyclesEndpoint(BaseAPIView):
    permission_classes = [WorkspaceViewerPermission]

    def get(self, request, slug):
        now = timezone.now()
        membership = ProjectMember.objects.filter(
            project_id=OuterRef("project_id"),
            workspace_id=OuterRef("workspace_id"),
            member=request.user,
            is_active=True,
            role__in=[role.value for role in ROLE],
        )
        favorite = UserFavorite.objects.filter(
            project_id=OuterRef("project_id"),
            workspace_id=OuterRef("workspace_id"),
            user=request.user,
            entity_identifier=OuterRef("id"),
            entity_type="cycle",
        )
        cycles = (
            status_queryset(
                Cycle.objects.filter(
                    workspace__slug=slug,
                    project__workspace_id=F("workspace_id"),
                    project__deleted_at__isnull=True,
                    project__archived_at__isnull=True,
                    archived_at__isnull=True,
                )
                .filter(Exists(membership))
                .select_related("project")
                .annotate(is_favorite=Exists(favorite)),
                now,
            )
            .filter(status=CURRENT)
            .order_by("end_date", "project_id", "id")
        )
        return self.paginate(
            request, queryset=cycles, on_results=self.serialize_page, default_per_page=30, max_per_page=100
        )

    def serialize_page(self, cycles):
        cycles = list(cycles)
        progress = cycle_progress([cycle.id for cycle in cycles], self.request.user)
        zero = {"total_issues": 0, "total_estimate_points": 0.0}
        for group in ACTIVE_GROUPS:
            zero[f"{group}_issues"] = 0
            zero[f"{group}_estimate_points"] = 0.0
        for cycle in cycles:
            cycle.progress_snapshot = progress.get(cycle.id, zero)
            for key, value in cycle.progress_snapshot.items():
                if key.endswith("_issues"):
                    setattr(cycle, key, value)
        return ActiveCycleSerializer(cycles, many=True).data
