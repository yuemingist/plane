# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from datetime import date, timedelta
from uuid import uuid4

import pytest
from django.db import IntegrityError, connection, transaction
from django.test.utils import CaptureQueriesContext
from django.urls import reverse
from django.utils import timezone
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
    assert client.get(list_endpoint(template)).status_code == (200 if write == 200 else 403)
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


def list_endpoint(template, **overrides):
    return reverse(
        "project-recurring-work-items",
        kwargs={"slug": template.workspace.slug, "project_id": template.project_id} | overrides,
    )


def make_template(template, name):
    return Issue.objects.create(project=template.project, state=template.state, name=name)


def test_project_list_reuses_sidebar_rule_and_shows_paused_and_expired_configs(session_client, template, clock):
    collection = list_endpoint(template)
    assert session_client.get(collection).json() == {"results": [], "next_offset": None}
    assert session_client.post(collection, DAILY, format="json").status_code == 405
    rule = configure(session_client, template, end_date="2026-01-31")
    [row] = session_client.get(collection).json()["results"]
    assert row == {
        **rule,
        "template_issue": {"id": str(template.pk), "name": template.name, "sequence_id": template.sequence_id},
    }
    clock[0] = date(2026, 2, 1)
    paused = configure(session_client, template, end_date="2026-01-31", paused=True)
    [row] = session_client.get(collection).json()["results"]
    assert row["id"] == rule["id"] == paused["id"]
    assert row["paused"] and row["next_run_date"] is None and row["generated_count"] == 0
    assert session_client.delete(endpoint(template)).status_code == 204
    assert session_client.delete(endpoint(template)).status_code == 204
    assert session_client.get(collection).json() == {"results": [], "next_offset": None}


def test_project_list_pagination_uses_stable_sort_and_at_most_two_business_queries(session_client, template):
    configure(session_client, template)
    collection = list_endpoint(template)
    with CaptureQueriesContext(connection) as one:
        response = session_client.get(collection)
    assert len(response.json()["results"]) == 1
    templates = [make_template(template, f"Item {number}") for number in range(51)]
    IssueRecurrence.objects.bulk_create(
        IssueRecurrence(template_issue=item, frequency="daily", anchor_date=ANCHOR) for item in templates
    )
    IssueRecurrence.objects.update(created_at=timezone.now())
    expected = [str(pk) for pk in IssueRecurrence.objects.order_by("-id").values_list("id", flat=True)]
    with CaptureQueriesContext(connection) as many:
        first_page = session_client.get(collection).json()
    assert len(one) == len(many)
    for table in ("issue_recurrences", "issue_recurrence_occurrences"):
        assert sum(f'FROM "{table}"' in query["sql"] for query in many.captured_queries) == 1
    assert first_page["next_offset"] == 50
    assert [row["id"] for row in first_page["results"]] == expected[:50]
    last_page = session_client.get(f"{collection}?limit=2&offset=50").json()
    assert last_page["next_offset"] is None and [row["id"] for row in last_page["results"]] == expected[50:]
    assert session_client.get(f"{collection}?limit=100&offset=2147483647").json() == {
        "results": [],
        "next_offset": None,
    }


@pytest.mark.parametrize(
    "parameter,query",
    [
        ("limit", "limit=0"),
        ("limit", "limit=101"),
        ("limit", "limit=1.0"),
        ("limit", "limit=%2B1"),
        ("limit", "limit=1&limit=1"),
        ("limit", "limit="),
        ("offset", "offset=-1"),
        ("offset", "offset=2147483648"),
        ("offset", "offset=%201"),
        ("offset", "offset=a"),
        ("offset", "offset=0&offset=1"),
        ("offset", "offset="),
    ],
)
def test_project_list_rejects_invalid_or_duplicate_pagination(session_client, template, parameter, query):
    response = session_client.get(f"{list_endpoint(template)}?{query}")
    assert response.status_code == 400 and parameter in response.json()


def test_project_list_only_includes_usable_templates_in_requested_project(session_client, create_user, template):
    active = configure(session_client, template)
    unusable = [make_template(template, name) for name in ("Archived", "Deleted", "Draft", "Triage", "Moved")]
    for item in unusable:
        configure(session_client, item)
    other = Project.objects.create(workspace=template.workspace, name="Another", identifier="OTH")
    ProjectMember.objects.create(project=other, member=create_user, role=20)
    triage = State.objects.create(project=template.project, name="Triage", group="triage")
    for item, fields in zip(
        unusable,
        (
            {"archived_at": ANCHOR},
            {"deleted_at": timezone.now()},
            {"is_draft": True},
            {"state": triage},
            {"project": other},
        ),
        strict=True,
    ):
        Issue.objects.filter(pk=item.pk).update(**fields)
        assert session_client.get(endpoint(item)).status_code == 404
    assert [row["id"] for row in session_client.get(list_endpoint(template)).json()["results"]] == [active["id"]]
    assert session_client.get(list_endpoint(template, slug="wrong-workspace")).status_code == 403
    assert session_client.get(list_endpoint(template, project_id=uuid4())).status_code == 403
    Project.objects.filter(pk=template.project_id).update(archived_at=timezone.now())
    assert session_client.get(list_endpoint(template)).status_code == 403
    Project.objects.filter(pk=template.project_id).update(archived_at=None, deleted_at=timezone.now())
    assert session_client.get(list_endpoint(template)).status_code == 403
    assert APIClient().get(list_endpoint(template)).status_code == 403


def test_project_generated_count_matches_sidebar_across_cancelled_rules_and_archived_copies(session_client, template):
    old_id = configure(session_client, template)["id"]
    old = IssueRecurrence.objects.get(pk=old_id)
    assert session_client.delete(endpoint(template)).status_code == 204
    current = IssueRecurrence.objects.get(pk=configure(session_client, template)["id"])
    copies = [
        make_template(template, name) for name in ("Archived", "Current", "Soft deleted", "Draft", "Triage", "Moved")
    ]
    other = Project.objects.create(workspace=template.workspace, name="Foreign", identifier="FOR")
    triage = State.objects.create(project=template.project, name="Triage", group="triage")
    updates = (
        {"archived_at": ANCHOR},
        {},
        {"deleted_at": timezone.now()},
        {"is_draft": True},
        {"state": triage},
        {"project": other},
    )
    for i, (issue, fields) in enumerate(zip(copies, updates, strict=True)):
        IssueRecurrenceOccurrence.objects.create(
            recurrence=old if i == 0 else current, issue=issue, scheduled_date=ANCHOR + timedelta(days=i)
        )
        if fields:
            Issue.objects.filter(pk=issue.pk).update(**fields)
    IssueRecurrenceOccurrence.objects.create(recurrence=current, scheduled_date=ANCHOR + timedelta(days=10))
    [row] = session_client.get(list_endpoint(template)).json()["results"]
    config = session_client.get(endpoint(template)).json()
    history = session_client.get(endpoint(template, "issue-recurrence-generated")).json()
    assert row["id"] == config["id"] == str(current.id)
    assert row["generated_count"] == config["generated_count"] == len(history) == 2
    assert [copy["issue_id"] for copy in history] == [str(copies[1].pk), str(copies[0].pk)]
