# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from datetime import datetime, timedelta
from uuid import uuid4

import pytest
from django.db import transaction
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from plane.bgtasks.issue_recurrence_task import clone_template
from plane.bgtasks.project_automation_task import execute_automation_run, recover_pending_automation_runs
from plane.db.models import (
    AutomationRun,
    AutomationTrigger,
    Issue,
    IssueAssignee,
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
)
from plane.utils.automation_events import AutomationEvent, StateChange, queue_automation_events, queue_state_changes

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
    assert session_client.get(url(project)).json() == [rule]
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
    assert datetime.fromisoformat(run_data.pop("created_at")) == run.created_at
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
    assert run.status == "failed" and publish == [str(run.pk)]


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
