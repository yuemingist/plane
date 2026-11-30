# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from collections import defaultdict
from dataclasses import dataclass
from uuid import UUID

from django.db import transaction

from plane.db.models import AutomationRun, Issue, ProjectAutomationRule


@dataclass(frozen=True)
class StateChange:
    issue: Issue
    previous_state_id: UUID | None


def queue_state_changes(changes):
    """Record pending runs in the state-write transaction, then publish after commit."""
    changes = [
        event
        for event in changes
        if event.issue.state_id
        and event.issue.state_id != event.previous_state_id
        and not event.issue.is_draft
        and not event.issue.archived_at
    ]
    if not changes:
        return

    matching = defaultdict(list)
    rules = ProjectAutomationRule.objects.filter(
        project_id__in={event.issue.project_id for event in changes},
        trigger_state_id__in={event.issue.state_id for event in changes},
        enabled=True,
        trigger_state__deleted_at__isnull=True,
        project__deleted_at__isnull=True,
        project__archived_at__isnull=True,
    )
    for rule in rules:
        matching[rule.project_id, rule.trigger_state_id].append(rule)

    pending = []
    for event in changes:
        issue = event.issue
        for rule in matching[issue.project_id, issue.state_id]:
            if rule.workspace_id != issue.workspace_id:
                continue
            if rule.condition_issue_type_id is not None and rule.condition_issue_type_id != issue.type_id:
                continue
            pending.append(
                AutomationRun(rule=rule, issue=issue, issue_name=issue.name, rule_updated_at=rule.updated_at)
            )

    if not pending:
        return
    # The partial unique index makes this safe even if a bulk caller has overlapping inputs.
    AutomationRun.objects.bulk_create(pending, ignore_conflicts=True)
    run_ids = list(AutomationRun.objects.filter(pk__in=[run.pk for run in pending]).values_list("pk", flat=True))
    if run_ids:
        from plane.bgtasks.project_automation_task import publish_runs

        transaction.on_commit(lambda: publish_runs(run_ids), robust=True)


def save_issue_from_patch(serializer):
    """Single-item PATCH hook. Explicit callers only; system/automation writes never emit."""
    if "state" not in serializer.validated_data:
        return serializer.save()

    with transaction.atomic():
        issue = serializer.instance
        locked_issue = Issue.objects.select_for_update().only("state_id", "completed_at").get(pk=issue.pk)
        if issue.state_id != locked_issue.state_id:
            # Keep ChangeTracker's old state and the completion timestamp aligned with the row we write.
            issue.state_id = locked_issue.state_id
            issue.completed_at = locked_issue.completed_at
            issue._reset_tracked_fields()
        result = serializer.save()
        queue_state_changes([StateChange(result, locked_issue.state_id)])
        return result
