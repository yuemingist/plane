# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from datetime import date, timedelta

from celery import shared_task
from django.db import transaction
from django.db.models import Case, Q, Value, When

from plane.app.permissions import ROLE
from plane.db.models import (
    Issue,
    IssueAssignee,
    IssueLabel,
    IssueRecurrence,
    IssueRecurrenceOccurrence,
    ProjectIssueType,
    ProjectMember,
    State,
    StateGroup,
)
from plane.utils.exception_logger import log_exception
from plane.utils.issue_recurrence import next_occurrence, recurrence_today


def clone_template(template):
    """Copy supported fields, without going through the user-created automation entry point."""
    binding = None
    if template.type_id and template.project.is_issue_type_enabled:
        binding = ProjectIssueType.objects.filter(
            project_id=template.project_id,
            issue_type_id=template.type_id,
            issue_type__workspace_id=template.workspace_id,
            issue_type__is_active=True,
            issue_type__deleted_at__isnull=True,
        ).first()
    states = State.objects.filter(project_id=template.project_id)
    if binding:
        allowed_states = list(binding.states.values_list("pk", flat=True))
        if allowed_states:
            states = states.filter(pk__in=allowed_states)
    state = states.order_by(
        Case(
            When(group=StateGroup.BACKLOG, then=Value(0)),
            When(group=template.state.group, then=Value(1)) if template.state else When(default=True, then=Value(1)),
            When(default=True, then=Value(2)),
            default=Value(3),
        ),
        "sequence",
        "id",
    ).first()
    if not state:
        raise ValueError("No valid initial state for recurring work item.")

    issue = Issue(
        project=template.project,
        name=template.name,
        description_html=template.description_html,
        description_json=template.description_json,
        description_binary=template.description_binary,
        priority=template.priority,
        type_id=binding.issue_type_id if binding else None,
        state=state,
        created_by_id=template.created_by_id,
    )
    issue.save(disable_auto_set_user=True)
    scope = {"issue_id": issue.pk, "project_id": issue.project_id, "workspace_id": issue.workspace_id}

    label_ids = (
        IssueLabel.objects.filter(
            issue=template, label__workspace_id=issue.workspace_id, label__deleted_at__isnull=True
        )
        .filter(Q(label__project_id=issue.project_id) | Q(label__project_id__isnull=True))
        .order_by()
        .values_list("label_id", flat=True)
        .distinct()
    )
    IssueLabel.objects.bulk_create([IssueLabel(label_id=label_id, **scope) for label_id in label_ids])
    active_members = ProjectMember.objects.filter(
        project_id=issue.project_id,
        workspace_id=issue.workspace_id,
        is_active=True,
        member__is_active=True,
        role__in=(ROLE.ADMIN.value, ROLE.MEMBER.value),
    ).values("member_id")
    assignee_ids = (
        IssueAssignee.objects.filter(issue=template, assignee_id__in=active_members)
        .order_by()
        .values_list("assignee_id", flat=True)
        .distinct()
    )
    IssueAssignee.objects.bulk_create([IssueAssignee(assignee_id=member_id, **scope) for member_id in assignee_ids])
    return issue


def generate_recurrence(rule_id, today):
    with transaction.atomic():
        rule = (
            IssueRecurrence.objects.select_for_update(of=("self",))
            .select_related("template_issue__project", "template_issue__state")
            .filter(pk=rule_id, enabled=True, paused=False, next_run_date__lte=today)
            .first()
        )
        if not rule:
            return False
        scheduled_date = rule.next_run_date
        if rule.end_date and today > rule.end_date:
            rule.next_run_date = None
            rule.save(disable_auto_set_user=True, update_fields=["next_run_date", "updated_at"])
            return False
        template = rule.template_issue
        if (
            template.deleted_at
            or template.archived_at
            or template.is_draft
            or (template.state and template.state.group == StateGroup.TRIAGE)
            or template.project.deleted_at
            or template.project.archived_at
        ):
            return False

        # Even soft/hard deletion of the generated issue must never allow another clone for this day.
        occurrence, created = IssueRecurrenceOccurrence.all_objects.get_or_create(
            recurrence=rule, scheduled_date=scheduled_date
        )
        if created:
            copy = clone_template(template)
            occurrence.issue = copy
            occurrence.save(disable_auto_set_user=True, update_fields=["issue", "updated_at"])
        rule.next_run_date = next_occurrence(rule, today + timedelta(days=1)) if today < date.max else None
        rule.save(disable_auto_set_user=True, update_fields=["next_run_date", "updated_at"])
        return created


@shared_task
def generate_due_recurrences():
    today = recurrence_today()
    due_ids = (
        IssueRecurrence.objects.filter(enabled=True, paused=False, next_run_date__lte=today)
        .order_by("next_run_date", "pk")
        .values_list("pk", flat=True)
    )
    created = 0
    for rule_id in due_ids.iterator(chunk_size=200):
        try:
            created += generate_recurrence(rule_id, today)
        except Exception as exc:
            # A failed clone rolls back both the ledger entry and next date, so it can be retried.
            log_exception(exc)
    return created
