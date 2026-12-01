# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from datetime import date

import pytest
from django.db import IntegrityError, transaction
from django.urls import reverse
from rest_framework.test import APIClient

from plane.bgtasks.issue_recurrence_task import generate_due_recurrences, generate_recurrence
from plane.db.models import (
    Issue,
    IssueAssignee,
    IssueLabel,
    IssueRecurrence,
    IssueRecurrenceOccurrence,
    IssueType,
    Label,
    Project,
    ProjectIssueType,
    ProjectMember,
    State,
    User,
)

pytestmark = [pytest.mark.unit, pytest.mark.django_db]
ANCHOR = date(2026, 1, 30)  # Friday
DAILY = {"enabled": True, "frequency": "daily", "interval": 1}


@pytest.fixture(autouse=True)
def clock(monkeypatch):
    clock = [ANCHOR]
    for module in ("app.views.issue_recurrence", "app.serializers.issue_recurrence", "bgtasks.issue_recurrence_task"):
        monkeypatch.setattr(f"plane.{module}.recurrence_today", lambda: clock[0])
    return clock


@pytest.fixture
def template(workspace, create_user):
    project = Project.objects.create(
        name="Recurring", identifier="REC", workspace=workspace, is_issue_type_enabled=True
    )
    ProjectMember.objects.create(project=project, member=create_user, role=20)
    backlog = State.objects.create(project=project, name="Backlog", group="backlog", default=True)
    done = State.objects.create(project=project, name="Done", group="completed")
    issue_type = IssueType.objects.create(workspace=workspace, name="Task")
    binding = ProjectIssueType.objects.create(project=project, issue_type=issue_type)
    binding.states.add(backlog, done)
    issue = Issue(
        project=project,
        name="Backup review",
        state=done,
        type=issue_type,
        priority="medium",
        description_html="<p>A checklist</p>",
        target_date=date(2026, 1, 1),
    )
    issue.save(created_by_id=create_user.pk)
    return issue


def endpoint(template, name="issue-recurrence"):
    return reverse(
        name, kwargs={"slug": template.workspace.slug, "project_id": template.project_id, "issue_id": template.pk}
    )


def configure(client, template, **fields):
    response = client.put(endpoint(template), {**DAILY, **fields}, format="json")
    assert response.status_code == 200, response.data
    return response.json()


@pytest.mark.parametrize(
    "frequency,fields,first,second",
    [
        ("daily", {"interval": 2}, date(2026, 2, 1), date(2026, 2, 3)),
        ("weekly", {"weekly_by_days": [0, 2]}, date(2026, 2, 2), date(2026, 2, 4)),
        ("monthly", {"monthly_by_date": 31}, date(2026, 1, 31), date(2026, 2, 28)),
    ],
)
def test_generation_and_rollover(session_client, create_user, template, clock, frequency, fields, first, second):
    label = Label.objects.create(project=template.project, workspace=template.workspace, name="Weekly work")
    IssueLabel.objects.create(issue=template, label=label, project=template.project)
    IssueAssignee.objects.create(issue=template, project=template.project, assignee=create_user)
    inactive = User.objects.create(email="former@plane.so", username="former")
    ProjectMember.objects.create(project=template.project, member=inactive, role=15, is_active=False)
    IssueAssignee.objects.create(issue=template, project=template.project, assignee=inactive)

    assert session_client.get(endpoint(template)).status_code == 404
    config = configure(session_client, template, frequency=frequency, **fields)
    assert config["generated_count"] == 0 and config["next_run_date"] == first.isoformat()
    assert generate_due_recurrences() == 0
    clock[0] = first
    assert generate_due_recurrences() == 1
    assert generate_due_recurrences() == 0
    occurrence = IssueRecurrenceOccurrence.objects.get()
    clone = occurrence.issue
    assert clone.pk != template.pk and clone.sequence_id > template.sequence_id
    assert clone.priority == template.priority and clone.type_id == template.type_id
    assert clone.description_html == template.description_html and clone.name == template.name
    assert clone.state.group == "backlog" and clone.completed_at is None and clone.target_date is None
    assert clone.created_by_id == create_user.pk
    assert list(clone.labels.all()) == [label] and list(clone.assignees.all()) == [create_user]
    assert not clone.recurrences.exists()
    response = session_client.get(endpoint(template))
    assert response.json()["generated_count"] == 1 and response.json()["next_run_date"] == second.isoformat()
    assert session_client.get(endpoint(template, "issue-recurrence-generated")).json() == [
        {
            "issue_id": str(clone.pk),
            "name": clone.name,
            "sequence_id": clone.sequence_id,
            "scheduled_date": first.isoformat(),
        }
    ]
    if frequency == "monthly":
        clock[0] = second
        assert generate_due_recurrences() == 1
        assert session_client.get(endpoint(template)).json()["next_run_date"] == "2026-03-31"


def test_ledger_unique_and_survives_removing_the_clone(session_client, template, clock):
    rule = IssueRecurrence.objects.get(pk=configure(session_client, template)["id"])
    clock[0] = scheduled = rule.next_run_date
    assert generate_recurrence(rule.pk, scheduled)
    occurrence = rule.occurrences.get()
    with pytest.raises(IntegrityError), transaction.atomic():
        IssueRecurrenceOccurrence.objects.create(recurrence=rule, scheduled_date=scheduled)
    Issue.objects.filter(pk=occurrence.issue_id).delete()
    IssueRecurrence.objects.filter(pk=rule.pk).update(next_run_date=scheduled)
    assert not generate_recurrence(rule.pk, scheduled)
    assert rule.occurrences.count() == 1 and Issue.objects.count() == 1


def test_paused_resume_and_cancel_keep_generated_history(session_client, template, clock):
    configured = configure(session_client, template)
    clock[0] = date(2026, 1, 31)
    assert generate_due_recurrences() == 1
    paused = configure(session_client, template, paused=True)
    assert paused["id"] == configured["id"] and paused["next_run_date"] == "2026-02-01"
    clock[0] = date(2026, 2, 5)
    assert generate_due_recurrences() == 0
    assert configure(session_client, template, paused=False)["next_run_date"] == "2026-02-05"
    assert generate_due_recurrences() == 1
    assert session_client.delete(endpoint(template)).status_code == 204
    assert session_client.get(endpoint(template)).status_code == 404
    assert Issue.objects.count() == 3
    history = session_client.get(endpoint(template, "issue-recurrence-generated")).json()
    assert [row["scheduled_date"] for row in history] == ["2026-02-05", "2026-01-31"]
    clock[0] = date(2026, 2, 6)
    assert generate_due_recurrences() == 0


def test_expired_rules_never_generate_and_end_day_is_inclusive(session_client, template, clock):
    assert configure(session_client, template, end_date="2026-01-31")["next_run_date"] == "2026-01-31"
    clock[0] = date(2026, 1, 31)
    assert generate_due_recurrences() == 1
    assert session_client.get(endpoint(template)).json()["next_run_date"] is None
    configure(session_client, template, end_date="2026-02-01")
    clock[0] = date(2026, 2, 2)
    assert generate_due_recurrences() == 0
    assert session_client.get(endpoint(template)).json()["next_run_date"] is None


def test_overdue_rule_generates_once_and_skips_past_slots(session_client, template, clock):
    configure(session_client, template)
    clock[0] = date(2026, 2, 3)
    assert generate_due_recurrences() == 1
    assert generate_due_recurrences() == 0
    assert session_client.get(endpoint(template)).json()["next_run_date"] == "2026-02-04"
    assert IssueRecurrenceOccurrence.objects.get().scheduled_date == date(2026, 1, 31)


@pytest.mark.parametrize(
    "role,active,guest_all,owns,read,write",
    [
        (5, True, False, False, 403, 403),
        (5, True, False, True, 200, 403),
        (5, True, True, False, 200, 403),
        (15, True, False, False, 200, 200),
        (15, False, False, False, 403, 403),
        (None, True, False, False, 403, 403),
    ],
)
def test_project_and_guest_permissions(session_client, template, role, active, guest_all, owns, read, write):
    configure(session_client, template)
    user = User.objects.create(email="peer@plane.so", username="peer")
    if role is not None:
        ProjectMember.objects.create(project=template.project, member=user, role=role, is_active=active)
    Project.objects.filter(pk=template.project_id).update(guest_view_all_features=guest_all)
    if owns:
        Issue.objects.filter(pk=template.pk).update(created_by=user)
    client = APIClient()
    client.force_authenticate(user=user)
    assert client.get(endpoint(template)).status_code == read
    assert client.get(endpoint(template, "issue-recurrence-generated")).status_code == read
    assert client.put(endpoint(template), DAILY, format="json").status_code == write
    assert client.delete(endpoint(template)).status_code == (204 if write == 200 else 403)


@pytest.mark.parametrize(
    "payload",
    [
        {"enabled": False},
        {"interval": 0},
        {"interval": 1.5},
        {"frequency": "hourly"},
        {"frequency": "weekly", "weekly_by_days": [7]},
        {"frequency": "monthly", "monthly_by_date": 0},
        {"end_date": "not-a-date"},
    ],
)
def test_invalid_configs(session_client, template, payload):
    response = session_client.put(endpoint(template), {**DAILY, **payload}, format="json")
    assert response.status_code == 400, response.data
    assert IssueRecurrence.objects.count() == 0
