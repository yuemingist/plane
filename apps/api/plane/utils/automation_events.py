# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from collections import defaultdict
from dataclasses import dataclass
from uuid import UUID

from django.db import transaction
from django.db.models import F, Q

from plane.db.models import (
    AutomationRun,
    AutomationTrigger,
    DeployBoard,
    Issue,
    IssueAssignee,
    ProjectAutomationRule,
    ProjectMember,
)
from plane.db.models.project import ROLE


@dataclass(frozen=True)
class StateChange:
    issue: Issue
    previous_state_id: UUID | None


@dataclass(frozen=True)
class AutomationEvent:
    issue: Issue
    kind: AutomationTrigger
    comment_id: UUID | None = None


def comment_event_eligible(issue, comment):
    if (
        comment.issue_id != issue.pk
        or comment.project_id != issue.project_id
        or comment.workspace_id != issue.workspace_id
        or comment.access not in {"INTERNAL", "EXTERNAL"}
        or not comment.actor_id
    ):
        return False
    if DeployBoard.objects.filter(
        Q(project_id=issue.project_id) | Q(entity_identifier=issue.project_id),
        workspace_id=issue.workspace_id,
        entity_name="project",
    ).exists():
        return False
    return ProjectMember.objects.filter(
        project_id=issue.project_id,
        workspace_id=issue.workspace_id,
        member_id=comment.actor_id,
        is_active=True,
        member__is_active=True,
        member__is_bot=False,
        role__in=(ROLE.ADMIN.value, ROLE.MEMBER.value),
    ).exists()


def save_comment_from_create(serializer, *, issue, actor):
    """Persist an authorized app/v1 user comment before planning its runs."""
    with transaction.atomic():
        # Use the unfiltered manager so automation eligibility never changes comment authorization.
        # The caller holds the project scope lock; take the Issue row before inserting its FK.
        locked_issue = Issue.objects.select_for_update().get(
            pk=issue.pk, project_id=issue.project_id, workspace_id=issue.workspace_id
        )
        comment = serializer.save(project_id=locked_issue.project_id, issue_id=locked_issue.pk, actor=actor)
        if Issue.issue_objects.filter(
            pk=locked_issue.pk, project__deleted_at__isnull=True, workspace_id=F("project__workspace_id")
        ).exists() and comment_event_eligible(locked_issue, comment):
            queue_automation_events([AutomationEvent(locked_issue, AutomationTrigger.COMMENT_CREATED, comment.pk)])
        return comment


def issue_assignee_ids(issue):
    return set(
        IssueAssignee.objects.filter(
            issue=issue, project_id=issue.project_id, workspace_id=issue.workspace_id
        ).values_list("assignee_id", flat=True)
    )


def queue_automation_events(events):
    """Persist runs in the caller's transaction; only explicit user-write paths call this."""
    events = [
        event for event in events if not (event.issue.is_draft or event.issue.archived_at or event.issue.deleted_at)
    ]
    if not events:
        return

    matching = defaultdict(list)
    state_targets = {event.issue.state_id for event in events if event.kind == AutomationTrigger.STATE_CHANGED}
    other_triggers = {event.kind for event in events if event.kind != AutomationTrigger.STATE_CHANGED}
    queryset = ProjectAutomationRule.objects.filter(
        project_id__in={event.issue.project_id for event in events},
        enabled=True,
        project__deleted_at__isnull=True,
        project__archived_at__isnull=True,
    ).filter(
        Q(trigger_type__in=other_triggers)
        | Q(
            trigger_type=AutomationTrigger.STATE_CHANGED,
            trigger_state_id__in=state_targets,
            trigger_state__deleted_at__isnull=True,
        )
    )
    for rule in queryset:
        matching[rule.project_id, rule.trigger_type, rule.trigger_state_id].append(rule)

    pending = []
    for event in events:
        issue = event.issue
        state_id = issue.state_id if event.kind == AutomationTrigger.STATE_CHANGED else None
        initial_assignees = None
        for rule in matching[issue.project_id, event.kind, state_id]:
            if rule.workspace_id != issue.workspace_id:
                continue
            if rule.condition_issue_type_id is not None and rule.condition_issue_type_id != issue.type_id:
                continue
            if rule.condition_priority is not None and rule.condition_priority != issue.priority:
                continue
            if event.kind == AutomationTrigger.ISSUE_CREATED and initial_assignees is None:
                initial_assignees = sorted(str(assignee_id) for assignee_id in issue_assignee_ids(issue))
            pending.append(
                AutomationRun(
                    rule=rule,
                    issue=issue,
                    issue_name=issue.name,
                    rule_updated_at=rule.updated_at,
                    trigger_type=event.kind,
                    created_assignee_ids=initial_assignees,
                    event_comment_id=event.comment_id,
                )
            )

    if not pending:
        return
    # Pending non-comment runs coalesce. Creation and comment event keys also deduplicate terminal runs.
    AutomationRun.objects.bulk_create(pending, ignore_conflicts=True)
    run_ids = list(AutomationRun.objects.filter(pk__in=[run.pk for run in pending]).values_list("pk", flat=True))
    if run_ids:
        from plane.bgtasks.project_automation_task import publish_runs

        transaction.on_commit(lambda: publish_runs(run_ids), robust=True)


def queue_state_changes(changes):
    """Batch-ready interface for callers that explicitly want to emit state events."""
    queue_automation_events(
        AutomationEvent(event.issue, AutomationTrigger.STATE_CHANGED)
        for event in changes
        if event.issue.state_id and event.issue.state_id != event.previous_state_id
    )


def save_issue_from_create(serializer):
    """Used for user/API creates only, not drafts, system generation, or bulk writes."""
    with transaction.atomic():
        issue = serializer.save()
        queue_automation_events([AutomationEvent(issue, AutomationTrigger.ISSUE_CREATED)])
        return issue


def save_issue_from_patch(serializer):
    """Single-item PATCH hook. Explicit callers only; system/automation writes never emit."""
    assignees_requested = not {"assignee_ids", "assignees"}.isdisjoint(serializer.validated_data)
    state_requested = "state" in serializer.validated_data
    with transaction.atomic():
        issue = serializer.instance
        locked_issue = (
            Issue.objects.select_for_update().only("state_id", "completed_at", "milestone_id").get(pk=issue.pk)
        )
        # The dedicated association endpoint may have updated the FK since the PATCH read the item.
        issue.milestone_id = locked_issue.milestone_id
        if issue.state_id != locked_issue.state_id:
            # Keep ChangeTracker's old state and the completion timestamp aligned with the row we write.
            issue.state_id = locked_issue.state_id
            issue.completed_at = locked_issue.completed_at
            issue._reset_tracked_fields()
        if not (state_requested or assignees_requested):
            return serializer.save()
        previous_assignees = issue_assignee_ids(issue) if assignees_requested else None
        result = serializer.save()
        events = []
        if state_requested and result.state_id and result.state_id != locked_issue.state_id:
            events.append(AutomationEvent(result, AutomationTrigger.STATE_CHANGED))
        if assignees_requested and issue_assignee_ids(result) != previous_assignees:
            events.append(AutomationEvent(result, AutomationTrigger.ASSIGNEE_CHANGED))
        queue_automation_events(events)
        return result
