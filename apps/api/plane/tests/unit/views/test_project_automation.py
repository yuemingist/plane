# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from threading import Barrier
from uuid import UUID, uuid4

import pytest
from django.db import IntegrityError, connection, connections, transaction
from django.test.utils import CaptureQueriesContext
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from plane.bgtasks.issue_recurrence_task import clone_template
from plane.bgtasks.project_automation_task import execute_automation_run, recover_pending_automation_runs
from plane.db.models import (
    AutomationRun,
    AutomationTrigger,
    DeployBoard,
    Description,
    Issue,
    IssueAssignee,
    IssueComment,
    IssueLabel,
    IssueProperty,
    IssuePropertyValue,
    IssueType,
    IssueTypeIssueProperty,
    Label,
    Notification,
    Project,
    ProjectAutomationRule,
    ProjectIssueType,
    ProjectMember,
    State,
    User,
    WorkspaceMember,
)
from plane.utils.automation_events import (
    AutomationEvent,
    StateChange,
    queue_automation_events,
    queue_state_changes,
    save_comment_from_create,
)

pytestmark = [pytest.mark.unit, pytest.mark.django_db]


@pytest.fixture
def project(workspace, create_user):
    project = Project.objects.create(
        name="Automation", identifier="AUTO", workspace=workspace, is_issue_type_enabled=True
    )
    ProjectMember.objects.create(project=project, member=create_user, role=20)
    return project


@pytest.fixture
def states(project):
    return (
        State.objects.create(project=project, name="Backlog", group="backlog"),
        State.objects.create(project=project, name="Done", group="completed"),
    )


@pytest.fixture
def issue_type(project):
    issue_type = IssueType.objects.create(workspace=project.workspace, name="Bug", is_active=True, level=0)
    ProjectIssueType.objects.create(project=project, issue_type=issue_type, level=0)
    return issue_type


@pytest.fixture
def work_item(project, states, issue_type):
    return Issue.objects.create(project=project, state=states[0], type=issue_type, name="Work <item>")


@pytest.fixture
def option_property(project, issue_type):
    option_id = "option-a"
    prop = IssueProperty.objects.create(
        project=project,
        name="Category",
        property_type="option",
        is_active=True,
        settings={"is_multi": True, "options": [{"id": option_id, "name": "A"}]},
    )
    IssueTypeIssueProperty.objects.create(issue_type=issue_type, issue_property=prop)
    return prop, option_id


@pytest.fixture
def label(project):
    return Label.objects.create(project=project, workspace=project.workspace, name="Review")


@pytest.fixture(autouse=True)
def stub_activity(monkeypatch):
    for path in (
        "plane.app.views.issue.base.issue_activity.delay",
        "plane.app.views.issue.base.model_activity.delay",
        "plane.app.views.issue.base.issue_description_version_task.delay",
        "plane.db.mixins.soft_delete_related_objects.delay",
    ):
        monkeypatch.setattr(path, lambda *args, **kwargs: None)


@pytest.fixture
def publish(monkeypatch):
    calls = []
    monkeypatch.setattr(execute_automation_run, "apply_async", lambda args, **kwargs: calls.extend(args))
    return calls


def url(project, name="project-automations", **kwargs):
    return reverse(name, kwargs={"slug": project.workspace.slug, "project_id": project.pk, **kwargs})


def config(target, *, condition=None, actions=None, enabled=True):
    return {
        "name": "On completion",
        "enabled": enabled,
        "trigger": {"state_id": str(target.pk)},
        "condition": {"issue_type_id": str(condition.pk) if condition else None},
        "actions": actions if actions is not None else [{"type": "notify_assignees"}],
    }


def make_rule(client, project, target, **kwargs):
    response = client.post(url(project), config(target, **kwargs), format="json")
    assert response.status_code == 201, response.data
    return ProjectAutomationRule.objects.get(pk=response.json()["id"])


def move(client, item, target):
    return client.patch(url(item.project, "project-issue", pk=item.pk), {"state_id": str(target.pk)}, format="json")


def test_rule_crud_and_frozen_shapes(session_client, project, states, issue_type, label):
    payload = config(states[1], condition=issue_type, actions=[{"type": "add_label", "label_id": str(label.id)}])
    response = session_client.post(url(project), payload, format="json")
    assert response.status_code == 201, response.data
    rule = response.json()
    expected = {**payload, "trigger": {"type": "state_changed", "state_id": str(states[1].pk)}}
    assert {key: rule[key] for key in expected} == expected
    assert set(rule) == {*payload, "created_at", "id"}
    detail = url(project, "project-automation", rule_id=rule["id"])
    assert session_client.get(url(project)).json() == [{**rule, "stats": EMPTY_STATS}]
    assert session_client.get(detail).json() == rule
    assert session_client.patch(detail, {"enabled": False}, format="json").json()["enabled"] is False
    assert session_client.patch(detail, {"trigger": {}}, format="json").status_code == 400
    assert session_client.patch(detail, {"condition": {"issue_type_id": None}}, format="json").json()["condition"] == {
        "issue_type_id": None
    }
    assert session_client.delete(detail).status_code == 204
    assert session_client.get(detail).status_code == 404


@pytest.mark.parametrize("role,active", [(5, True), (15, True), (20, False), (None, False)])
def test_only_active_admin_can_manage_rules(session_client, project, states, role, active):
    rule = make_rule(session_client, project, states[1])
    user = User.objects.create(email="peer@plane.so", username="peer")
    if role is not None:
        ProjectMember.objects.create(project=project, member=user, role=role, is_active=active)
    client = APIClient()
    client.force_authenticate(user=user)
    detail = url(project, "project-automation", rule_id=rule.pk)
    assert client.get(url(project)).status_code == 403
    assert client.post(url(project), config(states[1]), format="json").status_code == 403
    assert client.get(detail).status_code == 403
    assert client.patch(detail, {"enabled": False}, format="json").status_code == 403
    assert client.delete(detail).status_code == 403
    assert client.get(url(project, "project-automation-runs", rule_id=rule.pk)).status_code == 403


def test_rule_rejects_foreign_scope_bad_action_and_unknown_option(session_client, project, states, option_property):
    other = Project.objects.create(name="Other", identifier="OTH", workspace=project.workspace)
    foreign_state = State.objects.create(project=other, name="Done", group="completed")
    foreign_type = IssueType.objects.create(workspace=project.workspace, name="Unbound", is_active=True)
    foreign_label = Label.objects.create(project=other, workspace=project.workspace, name="Other")
    prop, _ = option_property
    bad_configs = [
        config(foreign_state),
        config(states[1], condition=foreign_type),
        config(states[1], actions=[{"type": "add_label", "label_id": str(foreign_label.pk)}]),
        config(states[1], actions=[{"type": "set_property", "property_id": str(prop.pk), "option_id": str(uuid4())}]),
        config(states[1], actions=[{"type": "notify_assignees", "label_id": str(uuid4())}]),
        config(states[1], actions=[{"type": "set_property"}]),
        config(states[1], actions=[{"type": "other"}]),
        config(states[1], actions=[]),
    ]
    for payload in bad_configs:
        response = session_client.post(url(project), payload, format="json")
        assert response.status_code == 400, response.data
    assert ProjectAutomationRule.objects.count() == 0


def test_state_patch_three_actions_idempotency_and_no_recursion(
    session_client,
    create_user,
    project,
    states,
    work_item,
    option_property,
    label,
    publish,
    django_capture_on_commit_callbacks,
):
    prop, option_id = option_property
    Project.objects.filter(pk=project.pk).update(guest_view_all_features=False)
    guest = User.objects.create(email="guest@plane.so", username="guest")
    inactive = User.objects.create(email="inactive@plane.so", username="inactive")
    for user, role, active in ((guest, 5, True), (inactive, 15, False)):
        ProjectMember.objects.create(project=project, member=user, role=role, is_active=active)
    for user in (create_user, guest, inactive):
        IssueAssignee.objects.create(issue=work_item, project=project, assignee=user)
    rule = make_rule(
        session_client,
        project,
        states[1],
        condition=work_item.type,
        actions=[
            {"type": "set_property", "property_id": str(prop.pk), "option_id": option_id},
            {"type": "add_label", "label_id": str(label.pk)},
            {"type": "notify_assignees"},
            {"type": "notify_assignees"},
        ],
    )
    with django_capture_on_commit_callbacks(execute=True):
        response = move(session_client, work_item, states[1])
        assert response.status_code == 204, response.data
        assert publish == []
    run = rule.runs.get()
    assert publish == [str(run.id)]
    assert run.status == "pending"
    assert Notification.objects.count() == 0
    with django_capture_on_commit_callbacks(execute=True):
        execute_automation_run(run.id)
        execute_automation_run(run.id)
    assert rule.runs.count() == 1 and publish == [str(run.id)]
    assert IssuePropertyValue.objects.get(issue=work_item, issue_property=prop).value == [option_id]
    assert IssueLabel.objects.filter(issue=work_item, label=label).count() == 1
    notification = Notification.objects.get(sender=f"in_app:automation:{rule.pk}")
    assert notification.receiver_id == create_user.pk
    assert notification.data["issue"]["id"] == str(work_item.pk)
    assert "&lt;item&gt;" in notification.message_html
    (run_data,) = session_client.get(url(project, "project-automation-runs", rule_id=rule.pk)).json()
    run.refresh_from_db()
    assert datetime.fromisoformat(run_data.pop("created_at")) == run.created_at
    assert datetime.fromisoformat(run_data.pop("finished_at")) == run.finished_at
    assert run_data.pop("duration_ms") == run.duration_ms >= 0
    assert run_data == {
        "id": str(run.id),
        "issue_id": str(work_item.id),
        "issue_name": work_item.name,
        "status": "succeeded",
        "actions_applied": ["set_property", "add_label", "notify_assignees"],
    }


def test_condition_disabled_and_noop_state_skip(
    session_client, project, states, work_item, publish, django_capture_on_commit_callbacks
):
    make_rule(session_client, project, states[1], condition=work_item.type, enabled=False)
    different = IssueType.objects.create(workspace=project.workspace, name="Task", is_active=True)
    ProjectIssueType.objects.create(project=project, issue_type=different, level=0)
    make_rule(session_client, project, states[1], condition=different)
    make_rule(session_client, project, states[0])
    with django_capture_on_commit_callbacks(execute=True):
        assert move(session_client, work_item, states[0]).status_code == 204
        assert move(session_client, work_item, states[1]).status_code == 204
    assert AutomationRun.objects.count() == 0
    assert publish == []


def test_public_state_patch_uses_same_hook_for_project_members(
    session_client,
    api_key_client,
    create_user,
    project,
    states,
    work_item,
    label,
    publish,
    django_capture_on_commit_callbacks,
):
    rule = make_rule(session_client, project, states[1], actions=[{"type": "add_label", "label_id": str(label.id)}])
    ProjectMember.objects.filter(project=project, member=create_user).update(role=15)
    endpoint = url(project, "issue", pk=work_item.pk)
    with django_capture_on_commit_callbacks(execute=True):
        denied = api_key_client.patch(endpoint, {"state": str(uuid4())}, format="json")
        assert denied.status_code == 400
        assert rule.runs.count() == 0
        response = api_key_client.patch(endpoint, {"state": str(states[1].pk)}, format="json")
        assert response.status_code == 200, response.data
    assert len(publish) == rule.runs.count() == 1
    execute_automation_run(publish[0])
    assert IssueLabel.objects.filter(issue=work_item, label=label).exists()


def test_pending_deduplicates_and_batch_helper_handles_two_issues(
    session_client, project, states, work_item, publish, django_capture_on_commit_callbacks
):
    rule = make_rule(session_client, project, states[1])
    second = Issue.objects.create(project=project, state=states[0], type=work_item.type, name="Second")
    with django_capture_on_commit_callbacks(execute=True):
        with transaction.atomic():
            work_item.state = second.state = states[1]
            Issue.objects.bulk_update([work_item, second], ["state"])
            events = [StateChange(issue, states[0].pk) for issue in (work_item, second)]
            queue_state_changes(events)
            queue_state_changes(events)
    assert set(publish) == {str(run.pk) for run in rule.runs.all()}
    assert len(publish) == rule.runs.count() == 2


def test_rollback_has_no_events_and_plain_bulk_update_is_not_a_trigger(
    session_client,
    project,
    states,
    work_item,
    publish,
    django_capture_on_commit_callbacks,
):
    rule = make_rule(session_client, project, states[1])
    with django_capture_on_commit_callbacks(execute=True):
        with transaction.atomic():
            assert move(session_client, work_item, states[1]).status_code == 204
            assert rule.runs.count() == 1
            transaction.set_rollback(True)
        assert rule.runs.count() == 0
        work_item.state = states[1]
        Issue.objects.bulk_update([work_item], ["state"])
    assert rule.runs.count() == 0 and publish == []


def test_changed_rule_skips_pending_run(
    session_client, project, states, work_item, publish, django_capture_on_commit_callbacks
):
    rule = make_rule(session_client, project, states[1])
    with django_capture_on_commit_callbacks(execute=True):
        assert move(session_client, work_item, states[1]).status_code == 204
    detail = url(project, "project-automation", rule_id=rule.pk)
    assert session_client.patch(detail, {"enabled": False}, format="json").status_code == 200
    assert session_client.patch(detail, {"enabled": True}, format="json").status_code == 200
    execute_automation_run(publish[0])
    assert rule.runs.get().status == "skipped"


def test_stale_action_rolls_back_earlier_actions(
    session_client, project, states, work_item, option_property, label, publish, django_capture_on_commit_callbacks
):
    prop, option_id = option_property
    rule = make_rule(
        session_client,
        project,
        states[1],
        actions=[
            {"type": "add_label", "label_id": str(label.pk)},
            {"type": "set_property", "property_id": str(prop.pk), "option_id": option_id},
        ],
    )
    with django_capture_on_commit_callbacks(execute=True):
        assert move(session_client, work_item, states[1]).status_code == 204
    IssueProperty.objects.filter(pk=prop.pk).update(is_active=False)
    execute_automation_run(publish[0])
    run = rule.runs.get()
    assert run.status == "failed" and run.actions_applied == [] and run.failure_reason
    assert not IssueLabel.objects.filter(issue=work_item, label=label).exists()


def test_recovery_requeues_and_expires_pending_runs(session_client, project, states, work_item, publish):
    rule = make_rule(session_client, project, states[1])
    run = AutomationRun.objects.create(
        rule=rule, issue=work_item, issue_name=work_item.name, rule_updated_at=rule.updated_at
    )
    AutomationRun.objects.filter(pk=run.pk).update(created_at=timezone.now() - timedelta(minutes=6))
    recover_pending_automation_runs()
    assert publish == [str(run.pk)]
    AutomationRun.objects.filter(pk=run.pk).update(created_at=timezone.now() - timedelta(hours=25))
    recover_pending_automation_runs()
    run.refresh_from_db()
    assert run.status == "failed" and run.duration_ms is None and publish == [str(run.pk)]


def test_runs_limits_to_fifty_latest(session_client, project, states, work_item):
    rule = make_rule(session_client, project, states[1])
    for number in range(51):
        AutomationRun.objects.create(
            rule=rule, issue=work_item, issue_name=str(number), rule_updated_at=rule.updated_at, status="succeeded"
        )
    runs = session_client.get(url(project, "project-automation-runs", rule_id=rule.pk)).json()
    assert len(runs) == 50
    assert [run["issue_name"] for run in runs] == [str(number) for number in range(50, 0, -1)]


def create_v2_rule(client, project, kind, *, condition=None, actions=None):
    response = client.post(
        url(project),
        {
            "name": "V2 rule",
            "enabled": True,
            "trigger": {"type": kind},
            "condition": condition or {},
            "actions": actions or [{"type": "notify_assignees"}],
        },
        format="json",
    )
    assert response.status_code == 201, response.data
    assert response.json()["trigger"] == {"type": kind}
    return ProjectAutomationRule.objects.get(pk=response.json()["id"])


def create_item(client, project, **fields):
    response = client.post(url(project, "project-issue"), {"name": "New item", **fields}, format="json")
    assert response.status_code == 201, response.data
    return Issue.objects.get(pk=response.json()["id"])


def test_legacy_rule_row_and_state_run_still_work(
    session_client, project, states, work_item, publish, django_capture_on_commit_callbacks
):
    rule = ProjectAutomationRule.objects.create(
        project=project,
        trigger_state=states[1],
        condition_issue_type=work_item.type,
        name="Old rule",
        actions=[{"type": "notify_assignees"}],
    )
    config = session_client.get(url(project, "project-automation", rule_id=rule.pk)).json()
    assert config["trigger"] == {"type": "state_changed", "state_id": str(states[1].pk)}
    assert config["condition"] == {"issue_type_id": str(work_item.type_id)}
    with django_capture_on_commit_callbacks(execute=True):
        assert move(session_client, work_item, states[1]).status_code == 204
    execute_automation_run(publish[0])
    assert rule.runs.get().status == "succeeded"


def test_v2_trigger_and_condition_validation(session_client, project, states, issue_type):
    for trigger in (
        {"type": "state_changed"},
        {"type": "unexpected"},
        {"type": "issue_created", "state_id": str(states[1].pk)},
        {"type": "comment_created", "state_id": str(states[1].pk)},
        {"type": "comment_created", "state_id": None},
    ):
        response = session_client.post(url(project), {**config(states[1]), "trigger": trigger}, format="json")
        assert response.status_code == 400
    response = session_client.post(
        url(project), {**config(states[1]), "condition": {"priority": "important"}}, format="json"
    )
    assert response.status_code == 400
    rule = create_v2_rule(
        session_client, project, "assignee_changed", condition={"issue_type_id": str(issue_type.pk), "priority": "high"}
    )
    assert rule.trigger_state_id is None
    detail = url(project, "project-automation", rule_id=rule.pk)
    response = session_client.patch(detail, {"condition": {}}, format="json")
    assert response.json()["condition"] == {"issue_type_id": None}
    response = session_client.patch(
        detail, {"trigger": {"type": "state_changed", "state_id": str(states[1].pk)}}, format="json"
    )
    assert response.json()["trigger"] == {"type": "state_changed", "state_id": str(states[1].pk)}
    response = session_client.patch(detail, {"trigger": {"type": "issue_created"}}, format="json")
    assert response.json()["trigger"] == {"type": "issue_created"}
    rule.refresh_from_db()
    assert rule.trigger_state_id is None


def test_issue_created_combines_priority_and_type_and_only_runs_once(
    session_client, project, states, issue_type, label, publish, django_capture_on_commit_callbacks
):
    rule = create_v2_rule(
        session_client,
        project,
        "issue_created",
        condition={"issue_type_id": str(issue_type.pk), "priority": "high"},
        actions=[{"type": "add_label", "label_id": str(label.pk)}],
    )
    state = {"state_id": str(states[0].pk)}
    with django_capture_on_commit_callbacks(execute=True):
        create_item(session_client, project, **state, priority="high")  # wrong type
        create_item(session_client, project, **state, type_id=str(issue_type.pk), priority="low")
        item = create_item(session_client, project, **state, type_id=str(issue_type.pk), priority="high")
        assert publish == []
    run = rule.runs.get()
    assert run.issue_id == item.pk and publish == [str(run.pk)]
    execute_automation_run(run.pk)
    assert IssueLabel.objects.filter(issue=item, label=label).exists()
    with django_capture_on_commit_callbacks(execute=True):
        with transaction.atomic():
            queue_automation_events([AutomationEvent(item, AutomationTrigger.ISSUE_CREATED)])
        clone_template(item)
        assert move(session_client, item, states[1]).status_code == 204
    assert rule.runs.count() == 1 and publish == [str(run.pk)]


def test_issue_created_notify_without_assignees_is_skipped(
    session_client, create_user, project, states, publish, django_capture_on_commit_callbacks
):
    rule = create_v2_rule(session_client, project, "issue_created")
    with django_capture_on_commit_callbacks(execute=True):
        item = create_item(session_client, project, state_id=str(states[0].pk))
    # Attaching an assignee after creation must not retroactively send the creation notification.
    IssueAssignee.objects.create(issue=item, project=project, assignee=create_user)
    execute_automation_run(publish[0])
    run = rule.runs.get()
    assert run.status == "skipped" and run.actions_applied == []
    assert not Notification.objects.filter(sender=f"in_app:automation:{rule.pk}").exists()


def test_public_issue_created_notifies_original_assignee_only(
    session_client, api_key_client, create_user, project, states, publish, django_capture_on_commit_callbacks
):
    rule = create_v2_rule(session_client, project, "issue_created")
    other = User.objects.create(email="assigned-later@plane.so", username="assigned-later")
    ProjectMember.objects.create(project=project, member=other, role=15)
    with django_capture_on_commit_callbacks(execute=True):
        response = api_key_client.post(
            url(project, "issue"),
            {"name": "From API", "state": str(states[0].pk), "assignees": [str(create_user.pk)]},
            format="json",
        )
        assert response.status_code == 201, response.data
    item = Issue.objects.get(pk=response.json()["id"])
    IssueAssignee.objects.create(issue=item, project=project, assignee=other)
    execute_automation_run(publish[0])
    assert rule.runs.get().status == "succeeded"
    assert Notification.objects.get(sender=f"in_app:automation:{rule.pk}").receiver_id == create_user.pk


def test_assignee_changed_is_a_set_comparison_and_empty_set_counts(
    session_client, create_user, project, work_item, label, publish, django_capture_on_commit_callbacks
):
    peer = User.objects.create(email="peer@plane.so", username="peer")
    ProjectMember.objects.create(project=project, member=peer, role=15)
    rule = create_v2_rule(
        session_client, project, "assignee_changed", actions=[{"type": "add_label", "label_id": str(label.pk)}]
    )
    endpoint = url(project, "project-issue", pk=work_item.pk)
    assigned = [str(create_user.pk), str(peer.pk)]
    with django_capture_on_commit_callbacks(execute=True):
        assert session_client.patch(endpoint, {"assignee_ids": assigned}, format="json").status_code == 204
    assert len(publish) == 1
    execute_automation_run(publish[0])
    assert rule.runs.get().status == "succeeded"
    with django_capture_on_commit_callbacks(execute=True):
        assert session_client.patch(endpoint, {"assignee_ids": assigned[::-1]}, format="json").status_code == 204
        assert session_client.patch(endpoint, {"name": "Rename only"}, format="json").status_code == 204
        assert rule.runs.count() == 1
        assert session_client.patch(endpoint, {"assignee_ids": []}, format="json").status_code == 204
    assert len(publish) == rule.runs.count() == 2
    execute_automation_run(publish[1])
    assert IssueLabel.objects.filter(issue=work_item, label=label).count() == 1


def test_simultaneous_state_and_public_assignee_patch_emit_independent_runs(
    session_client, api_key_client, create_user, project, states, work_item, publish, django_capture_on_commit_callbacks
):
    state_rule = make_rule(session_client, project, states[1])
    assignee_rule = create_v2_rule(session_client, project, "assignee_changed")
    endpoint = url(project, "issue", pk=work_item.pk)
    with django_capture_on_commit_callbacks(execute=True):
        response = api_key_client.patch(
            endpoint, {"state": str(states[1].pk), "assignees": [str(create_user.pk)]}, format="json"
        )
        assert response.status_code == 200, response.data
    assert len(publish) == 2
    assert state_rule.runs.get().trigger_type == AutomationTrigger.STATE_CHANGED
    assert assignee_rule.runs.get().trigger_type == AutomationTrigger.ASSIGNEE_CHANGED


def test_user_bulk_edit_does_not_emit_v2_events(
    session_client, create_user, project, states, work_item, publish, django_capture_on_commit_callbacks
):
    make_rule(session_client, project, states[1])
    create_v2_rule(session_client, project, "assignee_changed")
    with django_capture_on_commit_callbacks(execute=True):
        response = session_client.post(
            url(project, "project-issues-bulk-edit"),
            {
                "issue_ids": [str(work_item.pk)],
                "fields": {"state_id": str(states[1].pk), "assignee_ids": [str(create_user.pk)]},
            },
            format="json",
        )
        assert response.json() == {"updated": 1, "failed": []}
    work_item.refresh_from_db()
    assert work_item.state_id == states[1].pk and list(work_item.assignees.all()) == [create_user]
    assert AutomationRun.objects.count() == 0 and publish == []


EMPTY_STATS = {
    "run_count": 0,
    "success_count": 0,
    "failure_count": 0,
    "success_rate": None,
    "failure_rate": None,
    "avg_duration_ms": None,
    "last_run_status": None,
    "last_run_at": None,
}
COMMENT = {"comment_html": "<p>Private marker</p>"}
APP_COMMENT = "project-issue-comment"
V1_COMMENTS = ("work-item-comment-list", "comment")


@pytest.fixture
def comment_key_client(api_token):
    # Do not share session_client's forced user; exercise actual v1 token authentication.
    client = APIClient()
    client.credentials(HTTP_X_API_KEY=api_token.token)
    return client


def post_comment(client, item, route=APP_COMMENT, *, project=None, **fields):
    return client.post(url(project or item.project, route, issue_id=item.pk), {**COMMENT, **fields}, format="json")


def label_action(label):
    return {"type": "add_label", "label_id": str(label.pk)}


def publish_project(project, *, comments=False):
    return DeployBoard.objects.create(
        project=project,
        workspace=project.workspace,
        entity_name="project",
        entity_identifier=project.pk,
        is_comments_enabled=comments,
    )


@pytest.mark.parametrize(
    "route,role,access",
    [(APP_COMMENT, 20, "INTERNAL"), (V1_COMMENTS[0], 15, "EXTERNAL"), (V1_COMMENTS[1], 20, "INTERNAL")],
)
def test_comment_post_records_event_and_activities_on_commit(
    route,
    role,
    access,
    session_client,
    comment_key_client,
    create_user,
    project,
    work_item,
    publish,
    label,
    django_capture_on_commit_callbacks,
    mocker,
):
    from plane.bgtasks.issue_activities_task import issue_activity
    from plane.bgtasks.webhook_task import model_activity

    activity = mocker.patch.object(issue_activity, "delay")
    webhook = mocker.patch.object(model_activity, "delay")
    rule = create_v2_rule(session_client, project, "comment_created", actions=[label_action(label)])
    Project.objects.filter(pk=project.pk).update(network=0)  # Direct membership works in a secret project.
    ProjectMember.objects.filter(project=project, member=create_user).update(role=role)
    client = session_client if route == APP_COMMENT else comment_key_client
    with django_capture_on_commit_callbacks(execute=True):
        response = post_comment(client, work_item, route, access=access)
        assert response.status_code == 201, response.data
        assert "event_comment_id" not in response.json()
        assert publish == [] and not activity.called and not webhook.called
        run = rule.runs.get()
        assert run.status == "pending" and run.duration_ms is None and run.finished_at is None
        assert str(run.event_comment_id) == response.json()["id"]
        assert IssueComment.objects.get(pk=run.event_comment_id).actor_id == create_user.pk
    assert publish == [str(run.pk)]
    assert activity.call_args.kwargs["type"] == "comment.activity.created"
    assert activity.call_args.kwargs.get("notification") == (True if route == APP_COMMENT else None)
    assert webhook.call_args.kwargs["model_id"] == response.json()["id"]
    execute_automation_run(run.pk)
    run.refresh_from_db()
    assert run.status == "succeeded" and IssueLabel.objects.filter(issue=work_item, label=label).exists()


def test_comment_conditions_and_non_create_paths_do_not_emit(
    session_client,
    comment_key_client,
    create_user,
    project,
    work_item,
    label,
    publish,
    django_capture_on_commit_callbacks,
):
    rule = create_v2_rule(
        session_client,
        project,
        "comment_created",
        actions=[label_action(label)],
        condition={"issue_type_id": str(work_item.type_id), "priority": "high"},
    )
    no_type = Issue.objects.create(project=project, state=work_item.state, name="No type", priority="high")
    inactive_rule = create_v2_rule(session_client, project, "comment_created")
    ProjectAutomationRule.objects.filter(pk=inactive_rule.pk).update(enabled=False)
    with django_capture_on_commit_callbacks(execute=True):
        assert post_comment(session_client, no_type).status_code == 201
        assert post_comment(session_client, work_item).status_code == 201  # Missing priority condition
        Issue.objects.filter(pk=work_item.pk).update(priority="high")
        for actor in (None, create_user):
            IssueComment.objects.create(project=project, issue=work_item, actor=actor)
        response = post_comment(
            comment_key_client, work_item, V1_COMMENTS[0], external_source="source", external_id="1"
        )
        assert response.status_code == 201, response.data
        pk = response.json()["id"]
        assert (
            post_comment(
                comment_key_client, work_item, V1_COMMENTS[1], external_source="source", external_id="1"
            ).status_code
            == 409
        )
        assert (
            session_client.patch(
                url(project, APP_COMMENT, issue_id=work_item.pk, pk=pk), {"access": "EXTERNAL"}, format="json"
            ).status_code
            == 200
        )
    assert not inactive_rule.runs.exists()
    run = rule.runs.get()
    assert str(run.event_comment_id) == pk and publish == [str(run.pk)]
    # The condition is a snapshot, not a worker preflight filter; changing access to the other valid value is fine.
    Issue.objects.filter(pk=work_item.pk).update(priority="low", type=None)
    execute_automation_run(run.pk)
    run.refresh_from_db()
    assert run.status == "succeeded"


@pytest.mark.parametrize(
    "case,status_code",
    [
        ("guest", 201),
        ("guest_all", 201),
        ("bot", 201),
        ("inactive", 201),
        ("former_member", 403),
        ("foreign_issue", 404),
    ],
)
def test_comments_preserve_auth_but_do_not_emit_for_ineligible_actor(
    case,
    status_code,
    session_client,
    create_user,
    project,
    work_item,
    publish,
    django_capture_on_commit_callbacks,
):
    rule = create_v2_rule(session_client, project, "comment_created")
    membership = ProjectMember.objects.filter(member=create_user, project=project)
    addressed_project = project
    if case.startswith("guest"):
        membership.update(role=5)
        if case == "guest":
            Issue.objects.filter(pk=work_item.pk).update(created_by=create_user)
        else:
            Project.objects.filter(pk=project.pk).update(guest_view_all_features=True)
    elif case in {"bot", "inactive"}:
        User.objects.filter(pk=create_user.pk).update(**({"is_bot": True} if case == "bot" else {"is_active": False}))
    elif case == "former_member":
        membership.update(is_active=False)
    else:
        addressed_project = Project.objects.create(workspace=project.workspace, name="Other", identifier="OTH")
        ProjectMember.objects.create(project=addressed_project, member=create_user, role=20)
        create_v2_rule(session_client, addressed_project, "comment_created")
    with django_capture_on_commit_callbacks(execute=True):
        response = post_comment(session_client, work_item, project=addressed_project)
        assert response.status_code == status_code, response.data
    assert not rule.runs.exists() and not AutomationRun.objects.exists() and publish == []


def test_v1_bot_and_guest_tokens_do_not_emit(
    session_client,
    comment_key_client,
    create_user,
    project,
    work_item,
    publish,
    django_capture_on_commit_callbacks,
):
    rule = create_v2_rule(session_client, project, "comment_created")
    with django_capture_on_commit_callbacks(execute=True):
        User.objects.filter(pk=create_user.pk).update(is_bot=True)
        assert post_comment(comment_key_client, work_item, V1_COMMENTS[0]).status_code == 201
        User.objects.filter(pk=create_user.pk).update(is_bot=False)
        ProjectMember.objects.filter(project=project, member=create_user).update(role=5)
        assert post_comment(comment_key_client, work_item, V1_COMMENTS[1]).status_code == 404
        Issue.objects.filter(pk=work_item.pk).update(created_by=create_user)
        assert post_comment(comment_key_client, work_item, V1_COMMENTS[1]).status_code == 201
    assert not rule.runs.exists() and publish == []


def test_neither_app_v1_nor_space_comments_on_published_project_emit(
    session_client,
    comment_key_client,
    project,
    work_item,
    publish,
    django_capture_on_commit_callbacks,
):
    rule = create_v2_rule(session_client, project, "comment_created")
    board = publish_project(project)
    with django_capture_on_commit_callbacks(execute=True):
        assert post_comment(session_client, work_item).status_code == 201
        assert post_comment(comment_key_client, work_item, V1_COMMENTS[0]).status_code == 201
        DeployBoard.objects.filter(pk=board.pk).update(is_comments_enabled=True)
        endpoint = reverse("issue-comments-project-board", kwargs={"anchor": board.anchor, "issue_id": work_item.pk})
        response = session_client.post(endpoint, COMMENT, format="json")
        assert response.status_code == 201 and response.json()["access"] == "EXTERNAL"
    assert not rule.runs.exists() and publish == []


@pytest.mark.parametrize("excluded", ["archived", "deleted", "draft", "triage", "archived_project"])
def test_comment_does_not_emit_for_unavailable_item(
    excluded,
    session_client,
    project,
    work_item,
    publish,
    django_capture_on_commit_callbacks,
):
    rule = create_v2_rule(session_client, project, "comment_created")
    if excluded == "archived_project":
        Project.objects.filter(pk=project.pk).update(archived_at=timezone.now())
    else:
        updates = {
            "archived": {"archived_at": timezone.localdate()},
            "deleted": {"deleted_at": timezone.now()},
            "draft": {"is_draft": True},
        }
        Issue.objects.filter(pk=work_item.pk).update(
            **(
                updates[excluded]
                if excluded in updates
                else {
                    "state": State.objects.create(project=project, name="Triage", group="triage"),
                }
            )
        )
    with django_capture_on_commit_callbacks(execute=True):
        response = post_comment(session_client, work_item)
        assert response.status_code == (404 if excluded == "deleted" else 201), response.data
    assert not rule.runs.exists() and publish == []


@pytest.mark.parametrize("route", (APP_COMMENT, V1_COMMENTS[0]))
def test_comment_run_description_and_activity_rollback_together(
    route,
    session_client,
    comment_key_client,
    project,
    work_item,
    publish,
    django_capture_on_commit_callbacks,
    mocker,
):
    from plane.bgtasks.issue_activities_task import issue_activity
    from plane.bgtasks.webhook_task import model_activity

    activity = mocker.patch.object(issue_activity, "delay")
    webhook = mocker.patch.object(model_activity, "delay")
    rule = create_v2_rule(session_client, project, "comment_created")
    client = session_client if route == APP_COMMENT else comment_key_client
    with django_capture_on_commit_callbacks(execute=True):
        with transaction.atomic():
            response = post_comment(client, work_item, route)
            assert response.status_code == 201
            comment = IssueComment.objects.get(pk=response.json()["id"])
            assert comment.description_id and rule.runs.get().event_comment_id == comment.pk
            transaction.set_rollback(True)
    assert not IssueComment.objects.filter(pk=comment.pk).exists()
    assert not Description.objects.filter(pk=comment.description_id).exists()
    assert not rule.runs.exists() and publish == [] and not activity.called and not webhook.called


def test_comment_emit_and_delivery_deduplicate_even_soft_deleted_runs(
    session_client,
    create_user,
    project,
    work_item,
    publish,
    django_capture_on_commit_callbacks,
):
    rule = create_v2_rule(session_client, project, "comment_created")
    IssueAssignee.objects.create(project=project, issue=work_item, assignee=create_user)
    with django_capture_on_commit_callbacks(execute=True):
        comment_id = UUID(post_comment(session_client, work_item).json()["id"])
        event = AutomationEvent(work_item, AutomationTrigger.COMMENT_CREATED, comment_id)
        queue_automation_events([event, event])
    run = rule.runs.get()
    for _ in range(2):
        execute_automation_run(run.pk)
    with django_capture_on_commit_callbacks(execute=True):
        queue_automation_events([event])
        rule.runs.filter(pk=run.pk).delete()
        queue_automation_events([event])
    assert not rule.runs.exists() and publish == [str(run.pk)]
    notification = Notification.objects.get(sender=f"in_app:automation:{rule.pk}")
    assert notification.receiver_id == create_user.pk
    assert str(comment_id) not in str(notification.data) and "Private marker" not in notification.message_html


@pytest.mark.django_db(transaction=True)
def test_concurrent_app_and_v1_comments_on_same_item_both_run(
    session_client,
    create_user,
    api_token,
    project,
    work_item,
    publish,
    monkeypatch,
):
    rule = create_v2_rule(session_client, project, "comment_created")
    IssueAssignee.objects.create(project=project, issue=work_item, assignee=create_user)
    rendezvous = Barrier(2)

    def sync_create(*args, **kwargs):
        rendezvous.wait(timeout=10)
        return save_comment_from_create(*args, **kwargs)

    monkeypatch.setattr("plane.app.views.issue.comment.save_comment_from_create", sync_create)
    monkeypatch.setattr("plane.api.views.issue.save_comment_from_create", sync_create)

    def create(route):
        client = APIClient()
        if route == APP_COMMENT:
            client.force_authenticate(user=create_user)
        else:
            client.credentials(HTTP_X_API_KEY=api_token.token)
        try:
            response = post_comment(client, work_item, route)
            assert response.status_code == 201, response.data
            return UUID(response.json()["id"])
        finally:
            connections.close_all()

    with ThreadPoolExecutor(max_workers=2) as executor:
        comments = set(executor.map(create, (APP_COMMENT, V1_COMMENTS[0]), timeout=20))
    runs = list(rule.runs.all())
    assert len(comments) == len(publish) == len(runs) == 2
    assert {run.event_comment_id for run in runs} == comments
    assert all(run.status == "pending" for run in runs)
    for run in runs:
        execute_automation_run(run.pk)
    assert rule.runs.filter(status="succeeded").count() == 2
    assert Notification.objects.filter(sender=f"in_app:automation:{rule.pk}").count() == 2


@pytest.mark.parametrize(
    "change", ["deleted", "access", "author", "member", "rule", "disabled", "transferred", "published", "archived"]
)
def test_comment_worker_revalidates_before_actions(
    change,
    session_client,
    create_user,
    project,
    work_item,
    label,
    publish,
    django_capture_on_commit_callbacks,
):
    rule = create_v2_rule(session_client, project, "comment_created", actions=[label_action(label)])
    with django_capture_on_commit_callbacks(execute=True):
        assert post_comment(session_client, work_item).status_code == 201
    run = rule.runs.get()
    comment = IssueComment.objects.filter(pk=run.event_comment_id)
    if change == "deleted":
        assert (
            session_client.delete(url(project, APP_COMMENT, issue_id=work_item.pk, pk=run.event_comment_id)).status_code
            == 204
        )
    elif change == "access":
        comment.update(access="INVALID")
    elif change == "author":
        User.objects.filter(pk=create_user.pk).update(is_active=False)
    elif change == "member":
        ProjectMember.objects.filter(project=project, member=create_user).update(role=5)
    elif change in {"rule", "disabled"}:
        detail = url(project, "project-automation", rule_id=rule.pk)
        payload = {"name": "Edited"} if change == "rule" else {"enabled": False}
        assert session_client.patch(detail, payload, format="json").status_code == 200
    elif change == "transferred":
        other = Project.objects.create(workspace=project.workspace, name="Other project", identifier="OTH")
        ProjectMember.objects.create(project=other, member=create_user, role=20)
        Issue.objects.filter(pk=work_item.pk).update(project=other)
        comment.update(project=other)
    elif change == "published":
        publish_project(project)
    else:
        Issue.objects.filter(pk=work_item.pk).update(archived_at=timezone.localdate())
    execute_automation_run(run.pk)
    run.refresh_from_db()
    assert publish == [str(run.pk)]
    assert run.status == "skipped" and run.finished_at is not None and run.duration_ms is None
    assert not IssueLabel.objects.filter(issue=work_item, label=label).exists()


def test_comment_notify_uses_current_visible_assignees_and_can_skip_one_action(
    session_client,
    create_user,
    project,
    work_item,
    label,
    django_capture_on_commit_callbacks,
    publish,
):
    notify = {"type": "notify_assignees"}
    notify_only = create_v2_rule(session_client, project, "comment_created")
    mixed = create_v2_rule(session_client, project, "comment_created", actions=[notify, label_action(label)])
    guest = User.objects.create(email="comment-guest@plane.so", username="comment-guest")
    ProjectMember.objects.create(project=project, member=guest, role=5)
    IssueAssignee.objects.create(project=project, issue=work_item, assignee=guest)
    with django_capture_on_commit_callbacks(execute=True):
        assert post_comment(session_client, work_item).status_code == 201
    for run in (notify_only.runs.get(), mixed.runs.get()):
        execute_automation_run(run.pk)
    skipped = notify_only.runs.get()
    assert skipped.status == "skipped" and skipped.actions_applied == [] and skipped.duration_ms is None
    applied = mixed.runs.get()
    assert applied.status == "succeeded" and applied.actions_applied == ["add_label"]
    assert not Notification.objects.exists()
    with django_capture_on_commit_callbacks(execute=True):
        assert post_comment(session_client, work_item).status_code == 201
    # A comment event sends to the visible assignee at execution, not at enqueue time.
    IssueAssignee.objects.create(project=project, issue=work_item, assignee=create_user)
    execute_automation_run(notify_only.runs.get(status="pending").pk)
    assert Notification.objects.get().receiver_id == create_user.pk


@pytest.mark.parametrize("reject_action,elapsed_ns,expected_ms", [(False, 999_999, 0), (True, 8_999_999, 8)])
def test_worker_duration_truncates_and_failure_rolls_back_actions(
    reject_action,
    elapsed_ns,
    expected_ms,
    session_client,
    project,
    work_item,
    label,
    option_property,
    publish,
    django_capture_on_commit_callbacks,
    monkeypatch,
):
    prop, option_id = option_property
    rule = create_v2_rule(
        session_client,
        project,
        "comment_created",
        actions=[
            label_action(label),
            {"type": "set_property", "property_id": str(prop.pk), "option_id": option_id},
        ],
    )
    with django_capture_on_commit_callbacks(execute=True):
        assert post_comment(session_client, work_item).status_code == 201
    if reject_action:
        IssueProperty.objects.filter(pk=prop.pk).update(is_active=False)
    clock = iter([1_000_000_000, 1_000_000_000 + elapsed_ns])
    monkeypatch.setattr("plane.bgtasks.project_automation_task.monotonic_ns", clock.__next__)
    execute_automation_run(publish[0])
    run = rule.runs.get()
    assert run.status == ("failed" if reject_action else "succeeded")
    assert run.duration_ms == expected_ms and run.finished_at is not None
    assert IssueLabel.objects.filter(issue=work_item, label=label).exists() is not reject_action


def test_automation_db_constraints_cover_comment_key_and_duration(session_client, project, work_item, states):
    rule = create_v2_rule(session_client, project, "comment_created")
    with pytest.raises(IntegrityError), transaction.atomic():
        ProjectAutomationRule.objects.filter(pk=rule.pk).update(trigger_state=states[0])
    base = {"rule": rule, "issue": work_item, "issue_name": work_item.name, "rule_updated_at": rule.updated_at}
    for overrides in (
        {"trigger_type": "comment_created"},
        {"event_comment_id": uuid4()},
        {"duration_ms": -1},
    ):
        with pytest.raises(IntegrityError), transaction.atomic():
            AutomationRun.objects.create(**base, **overrides)
    AutomationRun.objects.create(**base)  # Legacy pending does not collide with comment pending.
    for _ in range(2):
        AutomationRun.objects.create(**base, trigger_type="comment_created", event_comment_id=uuid4())
    assert rule.runs.count() == 3


def new_run(rule, issue, **fields):
    return AutomationRun(rule=rule, issue=issue, issue_name=issue.name, rule_updated_at=rule.updated_at, **fields)


def test_stats_rank_by_completion_with_ties_and_ignore_nonterminal_or_deleted_runs(
    session_client,
    project,
    work_item,
    states,
):
    rule = make_rule(session_client, project, states[1])
    skipped_only = make_rule(session_client, project, states[1])
    unfinished = make_rule(session_client, project, states[1])
    old, latest = timezone.now() - timedelta(days=1), timezone.now()
    AutomationRun.objects.bulk_create(
        [
            new_run(rule, work_item, pk=UUID(int=1), status="succeeded", duration_ms=0, finished_at=latest),
            new_run(rule, work_item, pk=UUID(int=2), status="failed", duration_ms=17, finished_at=latest),
            new_run(rule, work_item, status="succeeded", duration_ms=20, finished_at=old),
            new_run(rule, work_item, status="succeeded", finished_at=old),
            new_run(rule, work_item, status="failed", finished_at=old),  # 24h timeout, no duration sample
            new_run(rule, work_item, status="failed"),  # No completion time: counts but never wins.
            new_run(rule, work_item, status="succeeded", finished_at=latest, deleted_at=latest),
            new_run(rule, work_item, status="skipped", finished_at=latest + timedelta(days=1)),
            new_run(rule, work_item),
            new_run(skipped_only, work_item, status="skipped", finished_at=latest),
            new_run(unfinished, work_item, status="succeeded"),
        ]
    )
    stats = {row["id"]: row["stats"] for row in session_client.get(url(project)).json()}
    assert stats[str(rule.pk)] == {
        "run_count": 6,
        "success_count": 3,
        "failure_count": 3,
        "success_rate": 50,
        "failure_rate": 50,
        "avg_duration_ms": 12.33,
        "last_run_status": "failed",
        "last_run_at": latest.isoformat().replace("+00:00", "Z"),
    }
    assert stats[str(skipped_only.pk)] == EMPTY_STATS
    assert stats[str(unfinished.pk)] == {
        **EMPTY_STATS,
        "run_count": 1,
        "success_count": 1,
        "success_rate": 100,
        "failure_rate": 0,
    }
    assert session_client.get(url(project, "project-automation", rule_id=rule.pk)).json().get("stats") is None


def test_stats_queries_constant_for_one_or_many_rules(session_client, project, work_item, states):
    rule = make_rule(session_client, project, states[1])
    new_run(rule, work_item, status="succeeded", duration_ms=0).save()
    with CaptureQueriesContext(connection) as one:
        response = session_client.get(url(project))
    assert response.json()[0]["stats"]["avg_duration_ms"] == 0
    extra = [make_rule(session_client, project, states[1]) for _ in range(12)]
    AutomationRun.objects.bulk_create(new_run(rule, work_item, status="failed") for rule in extra)
    with CaptureQueriesContext(connection) as many:
        response = session_client.get(url(project))
    assert len(response.json()) == 13
    assert len(one) == len(many)
    for table in ("project_automation_rules", "automation_runs"):
        assert sum(f'FROM "{table}"' in query["sql"] for query in many.captured_queries) == 1


def test_runs_filter_before_limit_and_never_expose_comment_details(session_client, project, work_item):
    rule = create_v2_rule(session_client, project, "comment_created")
    failures = [
        new_run(rule, work_item, status="failed", trigger_type="comment_created", event_comment_id=uuid4())
        for _ in range(51)
    ]
    AutomationRun.objects.bulk_create(failures)
    AutomationRun.objects.bulk_create(
        [
            new_run(rule, work_item, status="succeeded", trigger_type="comment_created", event_comment_id=uuid4())
            for _ in range(51)
        ]
    )
    endpoint = url(project, "project-automation-runs", rule_id=rule.pk)
    assert all(row["status"] == "succeeded" for row in session_client.get(endpoint).json())
    response = session_client.get(f"{endpoint}?status=failed")
    rows = response.json()
    assert response.status_code == 200 and len(rows) == 50 and all(row["status"] == "failed" for row in rows)
    assert str(failures[0].pk) not in {row["id"] for row in rows}
    assert set(rows[0]) == {
        "id",
        "issue_id",
        "issue_name",
        "actions_applied",
        "status",
        "created_at",
        "finished_at",
        "duration_ms",
    }
    assert rows[0]["finished_at"] is None and rows[0]["duration_ms"] is None
    for bad in ("status=", "status=succeeded", "status=FAILED", "status=failed&status=failed"):
        response = session_client.get(f"{endpoint}?{bad}")
        assert response.status_code == 400 and "status" in response.json()
    assert session_client.get(url(project)).json()[0]["stats"]["run_count"] == 102


def test_automation_permissions_keep_workspace_admin_guest_exception_but_reject_unavailable_projects(
    session_client,
    create_user,
    project,
    states,
):
    assert session_client.get(url(project)).json() == []
    response = APIClient().get(url(project))
    assert response.status_code == 403 and "detail" in response.json()
    member = ProjectMember.objects.filter(project=project, member=create_user)
    WorkspaceMember.objects.filter(workspace=project.workspace, member=create_user).update(role=20, is_active=True)
    member.update(role=5)
    rule = make_rule(session_client, project, states[1])
    foreign = Project.objects.create(name="Foreign", identifier="FOR", workspace=project.workspace)
    assert session_client.get(url(foreign)).status_code == 403
    assert session_client.get(url(project, "project-automation", rule_id=uuid4())).status_code == 404
    assert session_client.get(url(project, "project-automation-runs", rule_id=rule.pk) + "?status=failed").json() == []
    Project.objects.filter(pk=project.pk).update(deleted_at=timezone.now())
    assert session_client.get(url(project)).status_code == 403
