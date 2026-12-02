# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from datetime import timedelta
from time import monotonic_ns

from celery import shared_task
from django.db import OperationalError, transaction
from django.db.models import Q
from django.utils import timezone
from django.utils.html import format_html
from rest_framework.exceptions import ValidationError

from plane.app.permissions import ROLE
from plane.app.serializers.issue_property import validate_property_value
from plane.db.models import (
    AutomationAction,
    AutomationRun,
    AutomationRunStatus,
    AutomationTrigger,
    Issue,
    IssueAssignee,
    IssueComment,
    IssueLabel,
    IssueProperty,
    IssuePropertyType,
    IssuePropertyValue,
    Label,
    Notification,
    ProjectMember,
)
from plane.utils.automation_events import comment_event_eligible
from plane.utils.exception_logger import log_exception


class ActionRejected(Exception):
    """A configured action is not valid for this work item anymore."""


def set_property(run, issue, action):
    prop = (
        IssueProperty.objects.filter(
            pk=action["property_id"],
            project_id=issue.project_id,
            workspace_id=issue.workspace_id,
            property_type=IssuePropertyType.OPTION,
            is_active=True,
            issue_type_bindings__issue_type_id=issue.type_id,
            issue_type_bindings__issue_type__is_active=True,
            issue_type_bindings__issue_type__deleted_at__isnull=True,
            issue_type_bindings__deleted_at__isnull=True,
        )
        .select_for_update(of=("self",))
        .first()
    )
    if not issue.project.is_issue_type_enabled or prop is None:
        raise ActionRejected("Dropdown property is no longer active and bound to this work item type.")
    option_id = action["option_id"]
    value = [option_id] if (prop.settings or {}).get("is_multi") else option_id
    try:
        value = validate_property_value(prop, value, issue.project_id)
    except ValidationError as exc:
        raise ActionRejected("Dropdown option is no longer valid.") from exc
    IssuePropertyValue.objects.update_or_create(issue=issue, issue_property=prop, defaults={"value": value})


def add_label(run, issue, action):
    label_id = action["label_id"]
    if (
        not Label.objects.filter(pk=label_id, workspace_id=issue.workspace_id)
        .filter(Q(project_id=issue.project_id) | Q(project__isnull=True))
        .exists()
    ):
        raise ActionRejected("Label is no longer available in this project.")
    if not IssueLabel.objects.filter(issue=issue, label_id=label_id).exists():
        IssueLabel.objects.create(issue=issue, label_id=label_id, project=issue.project)


def notify_assignees(run, issue, action):
    membership = ProjectMember.objects.filter(
        workspace_id=issue.workspace_id, project_id=issue.project_id, is_active=True, member__is_active=True
    )
    if not issue.project.guest_view_all_features:
        membership = membership.filter(
            Q(role__in=[ROLE.ADMIN.value, ROLE.MEMBER.value]) | Q(member_id=issue.created_by_id)
        )
    assignees = (
        IssueAssignee.objects.filter(
            issue=issue, project_id=issue.project_id, assignee_id__in=membership.values("member_id")
        )
        .order_by()
        .values_list("assignee_id", flat=True)
        .distinct()
    )
    if run.created_assignee_ids is not None:
        # A creation event must not notify someone assigned after that event.
        assignees = assignees.filter(assignee_id__in=run.created_assignee_ids)
    receiver_ids = list(assignees)
    if not receiver_ids and run.trigger_type in (AutomationTrigger.ISSUE_CREATED, AutomationTrigger.COMMENT_CREATED):
        return False
    title = f"{run.rule.name}: {issue.name}"
    message_html = str(format_html("<p>{}</p>", title))
    state = issue.state
    Notification.objects.bulk_create(
        [
            Notification(
                workspace_id=issue.workspace_id,
                project_id=issue.project_id,
                sender=f"in_app:automation:{run.rule_id}",
                receiver_id=receiver_id,
                entity_identifier=issue.pk,
                entity_name="issue",
                title=title,
                message={"html": message_html, "stripped": title},
                message_html=message_html,
                message_stripped=title,
                data={
                    "issue": {
                        "id": str(issue.pk),
                        "name": issue.name,
                        "identifier": issue.project.identifier,
                        "sequence_id": issue.sequence_id,
                        "state_name": state.name if state else None,
                        "state_group": state.group if state else None,
                    },
                    "automation_run_id": str(run.pk),
                },
            )
            for receiver_id in receiver_ids
        ],
        batch_size=200,
    )


EXECUTORS = {
    AutomationAction.SET_PROPERTY: set_property,
    AutomationAction.ADD_LABEL: add_label,
    AutomationAction.NOTIFY_ASSIGNEES: notify_assignees,
}


def finish(run, status, *, actions=None, reason="", duration_ms=None):
    run.status = status
    run.actions_applied = actions or []
    run.failure_reason = reason
    run.finished_at = timezone.now()
    run.duration_ms = duration_ms
    run.save(
        disable_auto_set_user=True,
        update_fields=("status", "actions_applied", "failure_reason", "finished_at", "duration_ms", "updated_at"),
    )


@shared_task(acks_late=True, autoretry_for=(OperationalError,), retry_backoff=True, max_retries=3)
def execute_automation_run(run_id):
    issue_id = (
        AutomationRun.objects.filter(pk=run_id, status=AutomationRunStatus.PENDING)
        .values_list("issue_id", flat=True)
        .first()
    )
    if not issue_id:
        return
    with transaction.atomic():
        # Match the dequeue/recording order used by the PATCH path: Issue, then Run.
        issue = (
            Issue.issue_objects.select_related("project", "state")
            .filter(pk=issue_id, project__deleted_at__isnull=True)
            .select_for_update(of=("self",))
            .first()
        )
        run = (
            AutomationRun.objects.select_related("rule", "rule__trigger_state")
            .filter(pk=run_id, status=AutomationRunStatus.PENDING)
            .select_for_update(of=("self", "rule"))
            .first()
        )
        if not run:
            return
        rule = run.rule
        if (
            not issue
            or issue.project_id != rule.project_id
            or issue.workspace_id != rule.workspace_id
            or rule.deleted_at
            or not rule.enabled
            or rule.updated_at != run.rule_updated_at
            or rule.trigger_type != run.trigger_type
            or (rule.trigger_state_id is not None and rule.trigger_state.deleted_at)
        ):
            finish(run, AutomationRunStatus.SKIPPED, reason="Rule or work item is no longer eligible.")
            return
        if run.trigger_type == AutomationTrigger.COMMENT_CREATED:
            comment = (
                IssueComment.objects.select_for_update()
                .only("issue_id", "project_id", "workspace_id", "actor_id", "access")
                .filter(pk=run.event_comment_id, issue_id=issue.pk)
                .first()
            )
            if (
                not comment
                or issue.workspace_id != issue.project.workspace_id
                or not comment_event_eligible(issue, comment)
            ):
                finish(run, AutomationRunStatus.SKIPPED, reason="Comment is no longer eligible.")
                return
        started = monotonic_ns()
        try:
            with transaction.atomic():
                applied = []
                notifications_handled = False
                for action in rule.actions:
                    kind = action["type"]
                    if kind == AutomationAction.NOTIFY_ASSIGNEES:
                        if notifications_handled:
                            continue
                        notifications_handled = True
                    if kind not in EXECUTORS:
                        raise ActionRejected("Unknown automation action.")
                    if EXECUTORS[kind](run, issue, action) is not False:
                        applied.append(kind)
        except ActionRejected as exc:
            duration_ms = (monotonic_ns() - started) // 1_000_000
            finish(run, AutomationRunStatus.FAILED, reason=str(exc), duration_ms=duration_ms)
        except OperationalError:
            raise
        except Exception as exc:
            duration_ms = (monotonic_ns() - started) // 1_000_000
            log_exception(exc)
            finish(run, AutomationRunStatus.FAILED, reason="Unexpected automation error.", duration_ms=duration_ms)
        else:
            if applied:
                duration_ms = (monotonic_ns() - started) // 1_000_000
                finish(run, AutomationRunStatus.SUCCEEDED, actions=applied, duration_ms=duration_ms)
            else:
                reason = (
                    "No eligible assignees for this comment."
                    if run.trigger_type == AutomationTrigger.COMMENT_CREATED
                    else "No eligible assignees at work item creation."
                )
                finish(run, AutomationRunStatus.SKIPPED, reason=reason)


def publish_runs(run_ids):
    for run_id in run_ids:
        try:
            execute_automation_run.apply_async(args=(str(run_id),), retry=False)
        except Exception as exc:
            # The pending row was committed. The periodic sweep will try again.
            log_exception(exc)


@shared_task
def recover_pending_automation_runs():
    now = timezone.now()
    pending = AutomationRun.objects.filter(status=AutomationRunStatus.PENDING)
    pending.filter(created_at__lt=now - timedelta(hours=24)).update(
        status=AutomationRunStatus.FAILED,
        failure_reason="Automation did not finish within 24 hours.",
        finished_at=now,
        duration_ms=None,
        updated_at=now,
    )
    publish_runs(
        list(
            pending.filter(created_at__lt=now - timedelta(minutes=5))
            .order_by("created_at", "id")
            .values_list("pk", flat=True)[:100]
        )
    )
