# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from threading import Event
from uuid import uuid4

import pytest
from django.db import close_old_connections, connections, transaction
from django.utils import timezone
from rest_framework.test import APIClient

from plane.bgtasks.issue_sla_task import scan_issue_sla_deadlines
from plane.db import models as db

pytestmark = [pytest.mark.unit, pytest.mark.django_db]

BASE_TIME = datetime(2031, 1, 2, 3, tzinfo=UTC)


@pytest.fixture
def clock(monkeypatch):
    class Clock:
        at = BASE_TIME

    clock = Clock()
    monkeypatch.setattr(timezone, "now", lambda: clock.at)
    return clock


@pytest.fixture
def project(workspace, create_user, monkeypatch):
    from plane.app.views.issue import base as issues
    from plane.bgtasks import issue_automation_task

    for task in (
        issues.issue_activity,
        issues.model_activity,
        issues.recent_visited_task,
        issues.issue_description_version_task,
        issue_automation_task.issue_activity,
    ):
        monkeypatch.setattr(task, "delay", lambda **kwargs: None)
    project = db.Project.objects.create(workspace=workspace, name="Support", identifier="SLA")
    db.ProjectMember.objects.create(project=project, member=create_user, role=20)
    return project


def base(project):
    return f"/api/workspaces/{project.workspace.slug}/projects/{project.id}/"


def state(project, group):
    found, _ = db.State.all_state_objects.get_or_create(
        project=project,
        workspace=project.workspace,
        name=group,
        defaults={"group": group, "is_triage": group == "triage", "default": group == "backlog"},
    )
    return found


def item(project, group="backlog", priority="high", **kwargs):
    return db.Issue.objects.create(
        project=project, state=state(project, group), name="Broken thing", priority=priority, **kwargs
    )


def policy(client, project, response=2, resolution=8, enabled=True):
    return client.put(
        f"{base(project)}sla/",
        {"enabled": enabled, "targets": {"high": {"response_hours": response, "resolution_hours": resolution}}},
        format="json",
    )


def detail(client, issue, project=None):
    return client.get(f"{base(project or issue.project)}issues/{issue.id}/sla/")


def clock_data(client, issue):
    response = detail(client, issue)
    assert response.status_code == 200, response.data
    return response.json()["sla"]


def change(issue, group):
    issue.state = state(issue.project, group)
    issue.save(update_fields=["state"])


def actor(project, role=None):
    handle = uuid4().hex
    user = db.User.objects.create(email=f"{handle}@example.com", username=handle)
    if role is not None:
        db.ProjectMember.objects.create(project=project, member=user, role=role)
    client = APIClient()
    client.force_authenticate(user=user)
    return user, client


def test_policy_snapshot_and_no_retroactive_enrollment(session_client, project, clock):
    url = f"{base(project)}sla/"
    old = item(project)
    assert session_client.get(url).json() == {"enabled": False, "targets": {}, "revision": 0}
    assert policy(session_client, project).json()["revision"] == 1
    assert policy(session_client, project).json()["revision"] == 1
    new = item(project)
    clock.at += timedelta(minutes=30)
    assert policy(session_client, project, 4, 16).json()["revision"] == 2
    later = item(project)
    assert new.sla_record.response_due_at == BASE_TIME + timedelta(hours=2)
    assert later.sla_record.response_due_at == clock.at + timedelta(hours=4)
    change(old, "started")
    assert clock_data(session_client, old) is None
    new.priority = "low"
    new.save(update_fields=["priority"])
    assert clock_data(session_client, new)["priority"] == "high"
    assert policy(session_client, project, enabled=False).json()["revision"] == 3
    assert clock_data(session_client, item(project)) is None
    assert clock_data(session_client, new)["resolution"]["status"] == "pending"
    for bad in (-1, 0, 8761, True, "1", 1.2):
        assert policy(session_client, project, response=bad).status_code == 400
    assert session_client.get(url).json()["revision"] == 3


def test_started_and_first_completed_stop_clocks_at_inclusive_deadlines(session_client, project, clock):
    policy(session_client, project)
    issue = item(project)
    clock.at += timedelta(hours=2)
    assert scan_issue_sla_deadlines() == 0
    response = session_client.patch(
        f"{base(project)}issues/{issue.id}/", {"state_id": str(state(project, "started").id)}, format="json"
    )
    assert response.status_code == 204
    record = db.IssueSLA.objects.get(issue=issue)
    assert record.responded_at == clock.at and record.response_status == "met"
    clock.at += timedelta(hours=6)
    issue.refresh_from_db()
    change(issue, "completed")
    record.refresh_from_db()
    assert record.resolved_at == clock.at and record.resolution_status == "met" and record.stop_reason == "completed"
    clock.at += timedelta(hours=10)
    change(issue, "started")
    assert scan_issue_sla_deadlines() == 0
    read = session_client.get(f"{base(project)}issues/{issue.id}/")
    assert read.json()["sla_status"] == "met"
    assert db.IssueSLA.objects.get(issue=issue).resolved_at == BASE_TIME + timedelta(hours=8)
    created_completed = item(project, "completed")
    assert created_completed.sla_record.responded_at == created_completed.sla_record.resolved_at == clock.at
    assert created_completed.sla_record.response_status == created_completed.sla_record.resolution_status == "met"


def test_beat_idempotence_and_late_workflows_even_before_first_scan(session_client, project, clock):
    policy(session_client, project)
    issue = item(project)
    not_scanned = item(project)
    clock.at += timedelta(hours=3)
    assert clock_data(session_client, issue)["first_response"]["status"] == "breached"
    assert db.IssueSLA.objects.get(issue=issue).response_status == "pending"
    change(not_scanned, "completed")
    assert scan_issue_sla_deadlines() == 1 and scan_issue_sla_deadlines() == 0
    record = db.IssueSLA.objects.get(issue=not_scanned)
    assert record.response_status == "breached" and record.resolution_status == "met"
    assert record.response_breached_at == BASE_TIME + timedelta(hours=2)
    clock.at += timedelta(hours=6)
    assert scan_issue_sla_deadlines() == 1
    change(issue, "completed")
    record = db.IssueSLA.objects.get(issue=issue)
    assert record.responded_at == record.resolved_at == clock.at
    assert record.response_breached_at == BASE_TIME + timedelta(hours=2)
    assert record.resolution_breached_at == BASE_TIME + timedelta(hours=8)


def test_cancellation_keeps_breaches_and_does_not_resolve_or_restart(session_client, project, clock):
    policy(session_client, project)
    before = item(project)
    overdue = item(project)
    change(before, "cancelled")
    clock.at += timedelta(hours=3)
    change(overdue, "cancelled")
    change(before, "completed")
    change(overdue, "completed")
    left, right = (db.IssueSLA.objects.get(issue=issue) for issue in (before, overdue))
    assert left.response_status == left.resolution_status == "cancelled"
    assert right.response_status == "breached" and right.resolution_status == "cancelled"
    assert right.responded_at is right.resolved_at is None
    assert right.stop_reason == "cancelled"


def test_draft_intake_and_recurrence_enroll_only_when_formal(session_client, project, clock):
    from plane.app.serializers.intake import IntakeIssueSerializer as AppIntake
    from plane.api.serializers.intake import IntakeIssueUpdateSerializer as ExternalIntake
    from plane.bgtasks.issue_recurrence_task import clone_template

    policy(session_client, project, response=None)
    state(project, "backlog")
    draft = item(project, is_draft=True)
    received = [item(project, "triage"), item(project, "triage")]
    intake = db.Intake.objects.create(project=project, name="Intake")
    entries = [db.IntakeIssue.objects.create(project=project, intake=intake, issue=issue) for issue in received]
    assert db.IssueSLA.objects.count() == 0
    clock.at += timedelta(days=2)
    draft.is_draft = False
    draft.save(update_fields=["is_draft"])
    for serializer_class, entry in zip((AppIntake, ExternalIntake), entries, strict=True):
        serializer = serializer_class(entry, data={"status": 1}, partial=True)
        assert serializer.is_valid(), serializer.errors
        serializer.save()
    auto = clone_template(draft)
    assert db.IssueSLA.objects.count() == 4
    assert db.IssueSLA.objects.filter(started_at=clock.at).count() == 4
    assert clock_data(session_client, auto)["first_response"]["status"] == "not_applicable"


def test_bulk_edit_and_auto_close_use_the_same_clocks(session_client, project, clock):
    from plane.bgtasks.issue_automation_task import close_old_issues

    policy(session_client, project)
    issue = item(project)
    now = clock.at + timedelta(hours=1)
    clock.at = now
    response = session_client.post(
        f"{base(project)}bulk-edit-issues/",
        {
            "issue_ids": [str(issue.id)],
            "fields": {"state_id": str(state(project, "started").id)},
        },
        format="json",
    )
    assert response.json() == {"updated": 1, "failed": []}
    assert db.IssueSLA.objects.get(issue=issue).responded_at == now
    state(project, "cancelled")
    db.Project.objects.filter(pk=project.id).update(close_in=1)
    clock.at += timedelta(days=60)
    close_old_issues()
    record = db.IssueSLA.objects.get(issue=issue)
    assert record.stop_reason == "cancelled" and record.resolution_status == "breached"
    assert record.responded_at == now and record.resolved_at is None


def test_write_rollback_and_transfer_stop_without_new_policy(session_client, project, clock, create_user):
    policy(session_client, project)
    issue = item(project)
    with pytest.raises(RuntimeError), transaction.atomic():
        change(issue, "completed")
        raise RuntimeError("rollback")
    assert db.IssueSLA.objects.get(issue=issue).stopped_at is None
    issue.refresh_from_db()
    other = db.Project.objects.create(workspace=project.workspace, name="Target", identifier="TGT")
    db.ProjectMember.objects.create(project=other, member=create_user, role=20)
    state(other, "backlog")
    policy(session_client, other)
    clock.at += timedelta(hours=3)
    response = session_client.post(
        f"{base(project)}transfer-issues/",
        {
            "target_project_id": str(other.id),
            "issue_ids": [str(issue.id)],
        },
        format="json",
    )
    assert response.json() == {"transferred": 1, "failed": []}
    record = db.IssueSLA.objects.get(issue=issue)
    assert record.project_id == project.id and record.stop_reason == "transferred"
    assert record.response_status == "breached" and record.resolution_status == "cancelled"
    assert detail(session_client, issue, project).status_code == 404
    assert detail(session_client, issue, other).json() == {"sla": None}


def test_permissions_and_no_cross_project_access(session_client, project, clock):
    policy(session_client, project)
    issue, hidden = item(project), item(project)
    member, client = actor(project, 15)
    guest, guest_client = actor(project, 5)
    _, outsider = actor(project)
    db.Issue.objects.filter(pk=issue.id).update(created_by=guest)
    assert policy(client, project).status_code == 403
    assert client.get(f"{base(project)}sla/").status_code == 200
    assert outsider.get(f"{base(project)}sla/").status_code == 403
    assert detail(guest_client, issue).status_code == 200 and detail(guest_client, hidden).status_code == 404
    assert detail(outsider, issue).status_code == 403
    assert member.id != guest.id


@pytest.mark.django_db(transaction=True)
def test_scanner_skips_locked_records_without_blocking_other_rows(session_client, project, clock):
    policy(session_client, project, resolution=None)
    one, two = item(project), item(project)
    clock.at += timedelta(hours=3)
    ready, release = Event(), Event()

    def hold():
        close_old_connections()
        try:
            with transaction.atomic():
                db.IssueSLA.objects.select_for_update().get(issue=one)
                ready.set()
                assert release.wait(timeout=8)
        finally:
            connections.close_all()

    with ThreadPoolExecutor(1) as pool:
        future = pool.submit(hold)
        try:
            assert ready.wait(timeout=5)
            assert scan_issue_sla_deadlines() == 1
            assert db.IssueSLA.objects.get(issue=two).response_status == "breached"
            assert db.IssueSLA.objects.get(issue=one).response_status == "pending"
        finally:
            release.set()
        future.result(timeout=8)
    assert scan_issue_sla_deadlines() == 1
