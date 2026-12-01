# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

# Python imports
import json

# Django imports
from django.db.models import (
    Case,
    Count,
    F,
    Q,
    Sum,
    Value,
    When,
)
from copy import copy
from django.db import models, transaction
from django.db.models.functions import Cast, Concat
from django.utils import timezone

# Module imports
from plane.db.models import (
    Cycle,
    CycleIssue,
    Issue,
    Project,
)
from plane.utils.analytics_plot import burndown_plot
from plane.utils.estimate import estimate_value_as_float
from plane.bgtasks.issue_activities_task import issue_activity
from plane.utils.host import base_host
from plane.utils.cycle_schedule import COMPLETED, cycle_status, effective_start
from plane.utils.project_issue_lock import exclusive_project_issue_scope
from plane.utils.project_issue_summary import progress_counts, project_membership


def build_cycle_progress_snapshot(cycle):
    """Capture historical counts and chart data before removing any source links."""
    slug, project_id, cycle_id = cycle.workspace.slug, cycle.project_id, cycle.id
    scope = {"project_id": project_id, "workspace_id": cycle.workspace_id}
    active_links = CycleIssue.objects.filter(**scope, cycle_id=cycle_id).order_by().values("issue_id")
    # Serialize with issue-state workers as well as HTTP cycle writers. Keep state and
    # counts stable for the whole snapshot/rollover transaction.
    items = Issue.issue_objects.filter(**scope, pk__in=active_links)
    list(items.select_for_update(of=("self",)).order_by("id").values_list("id", flat=True))
    old_cycle = copy(cycle)
    for name, value in items.aggregate(**progress_counts()).items():
        setattr(old_cycle, name, value)
    old_cycle.start_date = effective_start(cycle)
    if cycle.manual_completed_at and old_cycle.end_date:
        old_cycle.end_date = min(old_cycle.end_date, cycle.manual_completed_at)

    # Check if project uses estimates
    estimate_type = Project.objects.filter(
        workspace__slug=slug,
        pk=project_id,
        estimate__isnull=False,
        estimate__type="points",
    ).exists()

    # Initialize estimate distribution variables
    assignee_estimate_distribution = []
    label_estimate_distribution = []
    estimate_completion_chart = {}

    if estimate_type:
        assignee_estimate_data = (
            Issue.issue_objects.filter(
                issue_cycle__cycle_id=cycle_id,
                issue_cycle__deleted_at__isnull=True,
                workspace__slug=slug,
                project_id=project_id,
            )
            .annotate(display_name=F("assignees__display_name"))
            .annotate(assignee_id=F("assignees__id"))
            .annotate(
                avatar_url=Case(
                    # If `avatar_asset` exists, use it to generate the asset URL
                    When(
                        assignees__avatar_asset__isnull=False,
                        then=Concat(
                            Value("/api/assets/v2/static/"),
                            Cast("assignees__avatar_asset", models.CharField()),
                            Value("/"),
                        ),
                    ),
                    # If `avatar_asset` is None, fall back to using `avatar` field directly
                    When(
                        assignees__avatar_asset__isnull=True,
                        then="assignees__avatar",
                    ),
                    default=Value(None),
                    output_field=models.CharField(),
                )
            )
            .values("display_name", "assignee_id", "avatar_url")
            .annotate(total_estimates=Sum(estimate_value_as_float()))
            .annotate(
                completed_estimates=Sum(
                    estimate_value_as_float(),
                    filter=Q(
                        completed_at__isnull=False,
                        archived_at__isnull=True,
                        is_draft=False,
                    ),
                )
            )
            .annotate(
                pending_estimates=Sum(
                    estimate_value_as_float(),
                    filter=Q(
                        completed_at__isnull=True,
                        archived_at__isnull=True,
                        is_draft=False,
                    ),
                )
            )
            .order_by("display_name")
        )
        # Assignee estimate distribution serialization
        assignee_estimate_distribution = [
            {
                "display_name": item["display_name"],
                "assignee_id": (str(item["assignee_id"]) if item["assignee_id"] else None),
                "avatar_url": item.get("avatar_url"),
                "total_estimates": item["total_estimates"],
                "completed_estimates": item["completed_estimates"],
                "pending_estimates": item["pending_estimates"],
            }
            for item in assignee_estimate_data
        ]

        label_distribution_data = (
            Issue.issue_objects.filter(
                issue_cycle__cycle_id=cycle_id,
                issue_cycle__deleted_at__isnull=True,
                workspace__slug=slug,
                project_id=project_id,
            )
            .annotate(label_name=F("labels__name"))
            .annotate(color=F("labels__color"))
            .annotate(label_id=F("labels__id"))
            .values("label_name", "color", "label_id")
            .annotate(total_estimates=Sum(estimate_value_as_float()))
            .annotate(
                completed_estimates=Sum(
                    estimate_value_as_float(),
                    filter=Q(
                        completed_at__isnull=False,
                        archived_at__isnull=True,
                        is_draft=False,
                    ),
                )
            )
            .annotate(
                pending_estimates=Sum(
                    estimate_value_as_float(),
                    filter=Q(
                        completed_at__isnull=True,
                        archived_at__isnull=True,
                        is_draft=False,
                    ),
                )
            )
            .order_by("label_name")
        )

        estimate_completion_chart = burndown_plot(
            queryset=old_cycle,
            slug=slug,
            project_id=project_id,
            plot_type="points",
            cycle_id=cycle_id,
        )
        # Label estimate distribution serialization
        label_estimate_distribution = [
            {
                "label_name": item["label_name"],
                "color": item["color"],
                "label_id": (str(item["label_id"]) if item["label_id"] else None),
                "total_estimates": item["total_estimates"],
                "completed_estimates": item["completed_estimates"],
                "pending_estimates": item["pending_estimates"],
            }
            for item in label_distribution_data
        ]

    # Get the assignee distribution
    assignee_distribution = (
        Issue.issue_objects.filter(
            issue_cycle__cycle_id=cycle_id,
            issue_cycle__deleted_at__isnull=True,
            workspace__slug=slug,
            project_id=project_id,
        )
        .annotate(display_name=F("assignees__display_name"))
        .annotate(assignee_id=F("assignees__id"))
        .annotate(
            avatar_url=Case(
                # If `avatar_asset` exists, use it to generate the asset URL
                When(
                    assignees__avatar_asset__isnull=False,
                    then=Concat(
                        Value("/api/assets/v2/static/"),
                        Cast("assignees__avatar_asset", models.CharField()),
                        Value("/"),
                    ),
                ),
                # If `avatar_asset` is None, fall back to using `avatar` field directly
                When(assignees__avatar_asset__isnull=True, then="assignees__avatar"),
                default=Value(None),
                output_field=models.CharField(),
            )
        )
        .values("display_name", "assignee_id", "avatar_url")
        .annotate(total_issues=Count("id", filter=Q(archived_at__isnull=True, is_draft=False)))
        .annotate(
            completed_issues=Count(
                "id",
                filter=Q(
                    completed_at__isnull=False,
                    archived_at__isnull=True,
                    is_draft=False,
                ),
            )
        )
        .annotate(
            pending_issues=Count(
                "id",
                filter=Q(
                    completed_at__isnull=True,
                    archived_at__isnull=True,
                    is_draft=False,
                ),
            )
        )
        .order_by("display_name")
    )
    # Assignee distribution serialized
    assignee_distribution_data = [
        {
            "display_name": item["display_name"],
            "assignee_id": (str(item["assignee_id"]) if item["assignee_id"] else None),
            "avatar_url": item.get("avatar_url"),
            "total_issues": item["total_issues"],
            "completed_issues": item["completed_issues"],
            "pending_issues": item["pending_issues"],
        }
        for item in assignee_distribution
    ]

    # Get the label distribution
    label_distribution = (
        Issue.issue_objects.filter(
            issue_cycle__cycle_id=cycle_id,
            issue_cycle__deleted_at__isnull=True,
            workspace__slug=slug,
            project_id=project_id,
        )
        .annotate(label_name=F("labels__name"))
        .annotate(color=F("labels__color"))
        .annotate(label_id=F("labels__id"))
        .values("label_name", "color", "label_id")
        .annotate(total_issues=Count("id", filter=Q(archived_at__isnull=True, is_draft=False)))
        .annotate(
            completed_issues=Count(
                "id",
                filter=Q(
                    completed_at__isnull=False,
                    archived_at__isnull=True,
                    is_draft=False,
                ),
            )
        )
        .annotate(
            pending_issues=Count(
                "id",
                filter=Q(
                    completed_at__isnull=True,
                    archived_at__isnull=True,
                    is_draft=False,
                ),
            )
        )
        .order_by("label_name")
    )

    # Label distribution serialization
    label_distribution_data = [
        {
            "label_name": item["label_name"],
            "color": item["color"],
            "label_id": (str(item["label_id"]) if item["label_id"] else None),
            "total_issues": item["total_issues"],
            "completed_issues": item["completed_issues"],
            "pending_issues": item["pending_issues"],
        }
        for item in label_distribution
    ]

    # Generate completion chart
    completion_chart = burndown_plot(
        queryset=old_cycle,
        slug=slug,
        project_id=project_id,
        plot_type="issues",
        cycle_id=cycle_id,
    )

    return {
        "total_issues": old_cycle.total_issues,
        "completed_issues": old_cycle.completed_issues,
        "cancelled_issues": old_cycle.cancelled_issues,
        "started_issues": old_cycle.started_issues,
        "unstarted_issues": old_cycle.unstarted_issues,
        "backlog_issues": old_cycle.backlog_issues,
        "distribution": {
            "labels": label_distribution_data,
            "assignees": assignee_distribution_data,
            "completion_chart": completion_chart,
        },
        "estimate_distribution": (
            {}
            if not estimate_type
            else {
                "labels": label_estimate_distribution,
                "assignees": assignee_estimate_distribution,
                "completion_chart": estimate_completion_chart,
            }
        ),
    }


def move_incomplete_cycle_items(source, target, *, actor_id, origin):
    """Save pre-rollover statistics and relocate eligible links in the caller's transaction."""
    if source.id == target.id or (source.project_id, source.workspace_id) != (target.project_id, target.workspace_id):
        raise ValueError("Cycle transfer requires two different cycles in the same project.")
    if not source.progress_snapshot:
        source.progress_snapshot = build_cycle_progress_snapshot(source)
        source.save(update_fields=["progress_snapshot"])
    scope = {"project_id": source.project_id, "workspace_id": source.workspace_id}
    source_links = CycleIssue.objects.filter(
        **scope,
        cycle=source,
        issue__project_id=source.project_id,
        issue__workspace_id=source.workspace_id,
        issue__deleted_at__isnull=True,
        issue__archived_at__isnull=True,
        issue__is_draft=False,
        issue__state__group__in=["backlog", "unstarted", "started"],
    )
    # Hold work-item row locks while determining eligibility and moving cycle links.
    # Cycle mutations also hold the exclusive project scope, against all normal writers.
    issue_ids = list(source_links.order_by().values_list("issue_id", flat=True))
    links = list(
        source_links.select_related("issue")
        .select_for_update(of=("self", "issue"))
        .filter(issue_id__in=issue_ids)
        .order_by("issue_id")
    )
    # Match the uniqueness key even for inconsistent legacy links. Their existence must not create duplicates.
    existing = set(
        CycleIssue.objects.filter(cycle=target, issue_id__in=[link.issue_id for link in links]).values_list(
            "issue_id", flat=True
        )
    )
    redundant, moved = [], []
    for link in links:
        if link.issue_id in existing:
            redundant.append(link.id)
        else:
            link.cycle = target
            moved.append(link)
    source_links.filter(pk__in=redundant).delete()
    CycleIssue.objects.bulk_update(moved, ["cycle_id"], batch_size=100)
    if links:
        event_rows = [
            {"old_cycle_id": str(source.id), "new_cycle_id": str(target.id), "issue_id": str(link.issue_id)}
            for link in links
        ]
        transaction.on_commit(
            lambda: issue_activity.delay(
                type="cycle.activity.created",
                requested_data=json.dumps({"cycles_list": []}),
                actor_id=str(actor_id),
                issue_id=None,
                project_id=str(source.project_id),
                current_instance=json.dumps({"updated_cycle_issues": event_rows, "created_cycle_issues": []}),
                epoch=int(timezone.now().timestamp()),
                notification=True,
                origin=origin,
            ),
            robust=True,
        )
    return len(links)


def transfer_cycle_issues(slug, project_id, cycle_id, new_cycle_id, request, user_id, *, require_completed=False):
    """Compatibility adapter for the existing manual transfer endpoints."""
    with exclusive_project_issue_scope(project_id):
        member = project_membership(request.user, slug, project_id)
        from plane.app.permissions import ROLE
        from rest_framework.exceptions import PermissionDenied

        if member.role not in (ROLE.ADMIN.value, ROLE.MEMBER.value):
            raise PermissionDenied()
        cycles = Cycle.objects.filter(
            project_id=project_id,
            workspace_id=member.workspace_id,
            archived_at__isnull=True,
        ).select_for_update(of=("self",))
        source = cycles.filter(pk=cycle_id).first()
        target = cycles.filter(pk=new_cycle_id).first()
        if not source or not target or source.id == target.id:
            return {"success": False, "error": "Source and destination must be different cycles in this project"}
        if source.rolled_at:
            if source.rollover_target_id == target.id:
                return {"success": True}
            return {"success": False, "error": "This cycle has already rolled over to a different destination"}
        if require_completed and cycle_status(source) != COMPLETED:
            return {"success": False, "error": "The source cycle should be completed to transfer issues"}
        if cycle_status(target) == COMPLETED:
            return {"success": False, "error": "The cycle where the issues are transferred is already completed"}
        move_incomplete_cycle_items(source, target, actor_id=user_id, origin=base_host(request=request, is_app=True))
        return {"success": True}
