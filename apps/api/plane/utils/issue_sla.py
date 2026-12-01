# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from datetime import timedelta

from django.utils import timezone

from plane.db.models import IntakeIssue, IssueSLA, ProjectSLAPolicy, SLAStatus, StateGroup
from plane.db.models.intake import IntakeIssueStatus

CLOCKS = (("response", "responded_at"), ("resolution", "resolved_at"))
CLOCK_FIELDS = ["stopped_at", "stop_reason", "updated_at"] + [
    field for clock, finished in CLOCKS for field in (finished, f"{clock}_status", f"{clock}_breached_at")
]
RESPONDED_GROUPS = {StateGroup.STARTED, StateGroup.COMPLETED}
SIGNIFICANT_GROUPS = RESPONDED_GROUPS | {StateGroup.CANCELLED}


def issue_sla_group(issue):
    return issue.state.group if issue.state_id else None


def enroll_issue_sla(issue, at):
    """Called only on creation or promotion, while the new/updated issue row is locked."""
    group = issue_sla_group(issue)
    if issue.is_draft or issue.archived_at or issue.deleted_at or group == StateGroup.TRIAGE:
        return
    policy = ProjectSLAPolicy.objects.filter(
        project_id=issue.project_id,
        workspace_id=issue.workspace_id,
        enabled=True,
        project__archived_at__isnull=True,
        project__deleted_at__isnull=True,
    ).first()
    if not policy:
        return
    targets = policy.targets.get(issue.priority, {})
    hours = (targets.get("response_hours"), targets.get("resolution_hours"))
    if not any(hours):
        return
    if IntakeIssue.objects.filter(issue_id=issue.id).exclude(status=IntakeIssueStatus.ACCEPTED).exists():
        return
    record, created = IssueSLA.all_objects.get_or_create(
        issue_id=issue.id,
        defaults={
            "project": issue.project,
            "workspace_id": issue.workspace_id,
            "policy_revision": policy.revision,
            "initial_priority": issue.priority,
            "started_at": at,
            **{
                f"{clock}_due_at": at + timedelta(hours=limit) if limit else None
                for (clock, _), limit in zip(CLOCKS, hours, strict=True)
            },
            **{
                f"{clock}_status": SLAStatus.PENDING if limit else SLAStatus.NOT_APPLICABLE
                for (clock, _), limit in zip(CLOCKS, hours, strict=True)
            },
        },
    )
    if created and _track_group(record, group, at):
        _save_clock_fields(record, at)


def effective_clock_status(record, clock, now):
    status = getattr(record, f"{clock}_status")
    due = getattr(record, f"{clock}_due_at")
    if status == SLAStatus.PENDING and due is not None and now > due:
        return SLAStatus.BREACHED
    return status


def _finish(record, clock, field, at):
    if getattr(record, field) is not None:
        return False
    due = getattr(record, f"{clock}_due_at")
    if due is None:
        return False
    setattr(record, field, at)
    late = at > due
    setattr(record, f"{clock}_status", SLAStatus.BREACHED if late else SLAStatus.MET)
    setattr(record, f"{clock}_breached_at", due if late else None)
    return True


def _cancel(record, at, reason):
    if record.stopped_at is not None:
        return False
    for clock, _ in CLOCKS:
        if getattr(record, f"{clock}_status") == SLAStatus.PENDING:
            status = effective_clock_status(record, clock, at)
            setattr(record, f"{clock}_status", SLAStatus.CANCELLED if status == SLAStatus.PENDING else status)
            if status == SLAStatus.BREACHED:
                setattr(record, f"{clock}_breached_at", getattr(record, f"{clock}_due_at"))
    record.stopped_at, record.stop_reason = at, reason
    return True


def _track_group(record, group, at):
    if record.stopped_at is not None:
        return False
    if group == StateGroup.CANCELLED:
        return _cancel(record, at, "cancelled")
    changed = group in RESPONDED_GROUPS and _finish(record, "response", "responded_at", at)
    if group == StateGroup.COMPLETED:
        _finish(record, "resolution", "resolved_at", at)
        record.stopped_at, record.stop_reason = at, "completed"
        return True
    return changed


def _save_clock_fields(record, at):
    record.updated_at = at
    IssueSLA.objects.bulk_update([record], CLOCK_FIELDS)


def sync_issue_sla(issue, previous_group, previous_draft):
    """After a state/draft change in the same transaction, not on a historical edit."""
    group = issue_sla_group(issue)
    if issue.is_draft or group == StateGroup.TRIAGE or issue.deleted_at:
        return
    if previous_draft:
        enroll_issue_sla(issue, timezone.now())
    if group == previous_group or group not in SIGNIFICANT_GROUPS:
        return
    record = (
        IssueSLA.objects.select_for_update()
        .filter(
            issue_id=issue.id,
            project_id=issue.project_id,
            workspace_id=issue.workspace_id,
            stopped_at__isnull=True,
        )
        .first()
    )
    if record:
        at = timezone.now()
        if _track_group(record, group, at):
            _save_clock_fields(record, at)


def sync_bulk_sla_group(project, issue_ids, group):
    """Bulk state writers already hold the issue row locks and an open transaction."""
    if group not in SIGNIFICANT_GROUPS:
        return
    rows = list(
        IssueSLA.objects.select_for_update()
        .filter(
            issue_id__in=issue_ids,
            project_id=project.id,
            workspace_id=project.workspace_id,
            stopped_at__isnull=True,
        )
        .order_by("id")
    )
    at = timezone.now()
    changed = []
    for row in rows:
        if _track_group(row, group, at):
            row.updated_at = at
            changed.append(row)
    IssueSLA.objects.bulk_update(changed, CLOCK_FIELDS)


def stop_transferred_issue_slas(source, issue_ids):
    records = list(
        IssueSLA.objects.select_for_update()
        .filter(
            issue_id__in=issue_ids,
            project_id=source.id,
            workspace_id=source.workspace_id,
            stopped_at__isnull=True,
        )
        .order_by("id")
    )
    at = timezone.now()
    for record in records:
        _cancel(record, at, "transferred")
        record.updated_at = at
    IssueSLA.objects.bulk_update(records, CLOCK_FIELDS)


def scoped_issue_sla(issue):
    record = getattr(issue, "sla_record", None)
    if (
        record
        and not record.deleted_at
        and record.project_id == issue.project_id
        and record.workspace_id == issue.workspace_id
    ):
        return record
    return None


def issue_sla_status(issue, now=None):
    record = scoped_issue_sla(issue)
    if not record:
        return None
    now = now or timezone.now()
    statuses = {effective_clock_status(record, clock, now) for clock, _ in CLOCKS}
    for status in (SLAStatus.BREACHED, SLAStatus.PENDING, SLAStatus.CANCELLED, SLAStatus.MET):
        if status in statuses:
            return status
    return None


def serialize_issue_sla(issue):
    record = scoped_issue_sla(issue)
    if not record:
        return None
    now = timezone.now()

    def serialize_clock(clock, finished):
        status = effective_clock_status(record, clock, now)
        due_at = getattr(record, f"{clock}_due_at")
        return {
            "due_at": due_at,
            "finished_at": getattr(record, finished),
            "status": status,
            "breached_at": due_at if status == SLAStatus.BREACHED else None,
        }

    return {
        "started_at": record.started_at,
        "priority": record.initial_priority,
        "policy_revision": record.policy_revision,
        "first_response": serialize_clock(*CLOCKS[0]),
        "resolution": serialize_clock(*CLOCKS[1]),
    }
