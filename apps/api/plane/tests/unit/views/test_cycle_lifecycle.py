# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from threading import Barrier
from uuid import uuid4

import pytest
from django.db import IntegrityError, close_old_connections, connections
from django.utils import timezone
from rest_framework.test import APIClient

from plane.db import models as db

pytestmark = [pytest.mark.unit, pytest.mark.django_db]
NOW = datetime(2032, 4, 5, 12, tzinfo=UTC)


@pytest.fixture
def clock(monkeypatch):
    class Clock:
        now = NOW

    clock = Clock()
    monkeypatch.setattr(timezone, "now", lambda: clock.now)
    return clock


@pytest.fixture
def project(workspace, create_user, monkeypatch, clock):
    from plane.app.views.cycle import base as cycles
    from plane.app.views.project import base as projects
    from plane.utils import cycle_transfer_issues

    for task in (
        cycles.model_activity,
        cycles.recent_visited_task,
        projects.model_activity,
        cycle_transfer_issues.issue_activity,
    ):
        monkeypatch.setattr(task, "delay", lambda **kwargs: None)
    project = db.Project.objects.create(workspace=workspace, name="Cycles", identifier="CYC", cycle_view=True)
    db.ProjectMember.objects.create(project=project, member=create_user, role=20)
    return project


def prefix(project, api=False):
    version = "/v1" if api else ""
    return f"/api{version}/workspaces/{project.workspace.slug}/projects/{project.id}/"


def cycles(project, api=False):
    return prefix(project, api) + "cycles/"


def action(client, cycle, verb, **body):
    return client.post(f"{cycles(cycle.project)}{cycle.id}/{verb}/", body, format="json")


def planned(project, name, start, end, **kwargs):
    def at(offset):
        return NOW + timedelta(days=offset) if offset is not None else None

    return db.Cycle.objects.create(
        project=project, owned_by=project.workspace.owner, name=name, start_date=at(start), end_date=at(end), **kwargs
    )


def work(cycle, group, member=None):
    project = cycle.project
    state, _ = db.State.objects.get_or_create(project=project, name=group, defaults={"group": group})
    issue = db.Issue(project=project, state=state, name=group)
    issue.save(created_by_id=member.id if member else None)
    db.CycleIssue.objects.create(project=project, cycle=cycle, issue=issue)
    return issue


def attach(cycle, issue):
    db.CycleIssue.objects.create(project=cycle.project, cycle=cycle, issue=issue)


def actor(project, role=15):
    name = uuid4().hex
    user = db.User.objects.create(email=f"{name}@example.com", username=name)
    db.WorkspaceMember.objects.create(workspace=project.workspace, member=user, role=15)
    db.ProjectMember.objects.create(project=project, member=user, role=role)
    client = APIClient()
    client.force_authenticate(user=user)
    return user, client


def set_parallel(client, project, enabled):
    return client.patch(prefix(project), {"is_parallel_cycles_enabled": enabled}, format="json")


def test_overlap_is_checked_on_preflight_and_web_and_external_persistence(session_client, api_key_client, project):
    url = cycles(project)
    old = planned(project, "Old schedule", 3, 6)
    legacy = planned(project, "Legacy overlap", 4, 5)
    assert session_client.get(prefix(project)).json()["is_parallel_cycles_enabled"] is False
    overlap = {"start_date": "2032-04-10", "end_date": "2032-04-13"}
    assert session_client.post(f"{url}date-check/", overlap, format="json").json()["status"] is False
    attrs = {"name": "Overlapping", **overlap}
    for client, target in ((session_client, url), (api_key_client, cycles(project, api=True))):
        response = client.post(target, attrs, format="json")
        assert response.status_code == 409, response.data
        assert response.json()["code"] == "cycle_date_overlap"
    assert session_client.patch(f"{url}{legacy.id}/", {"name": "Cosmetic"}, format="json").status_code == 200
    assert (
        session_client.patch(
            f"{url}{legacy.id}/",
            {
                "name": "Dates unchanged",
                "start_date": "2032-04-09",
                "end_date": "2032-04-10",
            },
            format="json",
        ).status_code
        == 200
    )
    assert (
        api_key_client.patch(
            f"{cycles(project, api=True)}{legacy.id}/", {"end_date": "2032-04-12"}, format="json"
        ).status_code
        == 409
    )
    assert set_parallel(session_client, project, True).json()["is_parallel_cycles_enabled"] is True
    assert session_client.post(f"{url}date-check/", overlap, format="json").json()["status"] is True
    response = set_parallel(session_client, project, False)
    assert response.status_code == 409 and response.json()["code"] == "cycle_date_overlap"
    assert session_client.delete(f"{url}{legacy.id}/").status_code == 204
    assert set_parallel(session_client, project, False).json()["is_parallel_cycles_enabled"] is False
    old.refresh_from_db()
    assert old.end_date == NOW + timedelta(days=6)


def test_start_complete_preserve_dates_and_share_status_across_surfaces(session_client, api_key_client, project, clock):
    current = planned(project, "Scheduled future", 1, 3)
    draft = planned(project, "Draft", None, None)
    db.DeployBoard.objects.create(project=project, entity_name="project", entity_identifier=project.id)
    board = db.DeployBoard.objects.get(project=project)
    assert action(session_client, draft, "start").status_code == 409
    assert action(session_client, current, "complete").status_code == 409
    started = action(session_client, current, "start")
    assert started.status_code == 200, started.data
    assert started.json()["status"] == "CURRENT" and started.json()["manual_started_at"]
    assert action(session_client, current, "start").json() == started.json()
    assert session_client.get(cycles(project), {"cycle_view": "current"}).json()[0]["id"] == str(current.id)
    assert api_key_client.get(cycles(project, api=True), {"cycle_view": "current"}).json()[0]["id"] == str(current.id)
    ws_active = f"/api/workspaces/{project.workspace.slug}/active-cycles/"
    assert session_client.get(ws_active).json()["results"][0]["id"] == str(current.id)
    space = APIClient().get(f"/api/public/anchor/{board.anchor}/cycles/").json()
    assert next(row for row in space if row["id"] == str(current.id))["status"] == "CURRENT"
    clock.now += timedelta(hours=2)
    completed = action(session_client, current, "complete")
    assert completed.status_code == 200, completed.data
    assert completed.json()["status"] == "COMPLETED" and completed.json()["manual_completed_at"]
    assert completed.json()["rollover"] is None
    current.refresh_from_db()
    assert current.start_date == NOW + timedelta(days=1) and current.end_date == NOW + timedelta(days=3)
    assert session_client.get(ws_active).json()["results"] == []
    assert api_key_client.get(cycles(project, api=True), {"cycle_view": "current"}).json() == []
    assert action(session_client, current, "start").status_code == 409


def test_search_and_assigned_user_stats_use_effective_status(session_client, project, create_user):
    cycle = planned(project, "Next sprint", 1, 3)
    issue = work(cycle, "started", create_user)
    db.IssueAssignee.objects.create(project=project, issue=issue, assignee=create_user)
    workspace_url = f"/api/workspaces/{project.workspace.slug}/"

    def search():
        for params in ({}, {"project_id": project.id}):
            response = session_client.get(workspace_url + "entity-search/", {"query_type": "cycle", **params})
            assert response.status_code == 200, response.data
            yield response.json()["cycle"][0]["status"]

    def stats():
        response = session_client.get(workspace_url + f"user-stats/{create_user.id}/")
        assert response.status_code == 200, response.data
        return response.json()

    assert list(search()) == ["UPCOMING", "UPCOMING"]
    assert stats()["upcoming_cycles"][0]["cycle__id"] == str(cycle.id)
    assert action(session_client, cycle, "start").status_code == 200
    assert list(search()) == ["CURRENT", "CURRENT"]
    assert stats()["present_cycles"][0]["cycle__id"] == str(cycle.id)
    assert action(session_client, cycle, "complete").status_code == 200
    assert list(search()) == ["COMPLETED", "COMPLETED"]
    assert stats()["present_cycles"] == []


def test_existing_auto_close_only_considers_unfinished_cycle_associations(session_client, project):
    from plane.bgtasks.issue_automation_task import close_old_issues

    set_parallel(session_client, project, True)
    earliest = planned(project, "First", -5, 5)
    parallel = planned(project, "Second", -2, 6)
    issue = work(earliest, "started")
    attach(parallel, issue)
    cancelled = db.State.objects.create(project=project, name="Cancelled", group="cancelled")
    db.Project.objects.filter(pk=project.id).update(close_in=1, default_state=cancelled)
    db.Issue.objects.filter(pk=issue.id).update(updated_at=NOW - timedelta(days=60))
    assert action(session_client, earliest, "complete").status_code == 200
    close_old_issues()
    issue.refresh_from_db()
    assert issue.state.group == "started"
    assert action(session_client, parallel, "complete").status_code == 200
    close_old_issues()
    issue.refresh_from_db()
    assert issue.state_id == cancelled.id


def test_no_rollover_target_does_not_complete_or_write_snapshot(session_client, project):
    source = planned(project, "Source", -3, 3)
    issue = work(source, "backlog")
    response = action(session_client, source, "complete", rollover=True)
    assert response.status_code == 409 and response.json()["code"] == "cycle_rollover_target_unavailable"
    source.refresh_from_db()
    assert source.manual_completed_at is None and source.rolled_at is None and source.progress_snapshot == {}
    assert db.CycleIssue.objects.filter(cycle=source, issue=issue).exists()


def test_natural_completion_can_roll_once_with_default_destination(session_client, project):
    source = planned(project, "Ended", -7, -1)
    target = planned(project, "Nearest", 1, 3)
    distant = planned(project, "Later", 4, 7)
    skip = planned(project, "Archived", 0.1, 0.5, archived_at=NOW)
    pending = work(source, "started")
    done = work(source, "completed")
    cancelled = work(source, "cancelled")
    response = action(session_client, source, "complete", rollover=True)
    assert response.status_code == 200, response.data
    result = response.json()
    assert result["manual_completed_at"] is None
    assert result["rollover"] == {"target_cycle_id": str(target.id), "moved_count": 1}
    source.refresh_from_db()
    assert source.progress_snapshot["total_issues"] == 3
    assert set(db.CycleIssue.objects.filter(cycle=source).values_list("issue_id", flat=True)) == {done.id, cancelled.id}
    assert db.CycleIssue.objects.filter(cycle=target, issue=pending).exists()
    assert not db.CycleIssue.objects.filter(cycle__in=[distant, skip]).exists()
    assert action(session_client, source, "complete", rollover=True).json() == result
    refused = action(session_client, source, "complete", rollover=True, target_cycle_id=str(distant.id))
    assert refused.status_code == 409 and refused.json()["code"] == "cycle_already_rolled"


def test_parallel_explicit_target_and_duplicate_link_are_safe(session_client, project):
    set_parallel(session_client, project, True)
    source = planned(project, "Source", -3, 2)
    target = planned(project, "Active parallel", -2, 4)
    issue = work(source, "backlog")
    attach(target, issue)
    response = action(session_client, source, "complete", rollover=True, target_cycle_id=str(target.id))
    assert response.status_code == 200, response.data
    assert response.json()["rollover"]["moved_count"] == 1
    assert db.CycleIssue.objects.filter(issue=issue).count() == 1
    assert db.CycleIssue.objects.get(issue=issue).cycle_id == target.id


def test_rollover_rollback_keeps_dates_links_and_snapshot(session_client, project, monkeypatch):
    source = planned(project, "Source", -2, 1)
    target = planned(project, "Next", 2, 4)
    issue = work(source, "backlog")
    original = db.Cycle.save

    def fail_on_completion(cycle, *args, **kwargs):
        if "manual_completed_at" in kwargs.get("update_fields", ()):
            raise IntegrityError("Test completion rollback")
        return original(cycle, *args, **kwargs)

    monkeypatch.setattr(db.Cycle, "save", fail_on_completion)
    assert action(session_client, source, "complete", rollover=True).status_code == 400
    source.refresh_from_db()
    assert source.progress_snapshot == {} and not source.manual_completed_at and not source.rolled_at
    assert db.CycleIssue.objects.get(issue=issue).cycle_id == source.id
    assert not db.CycleIssue.objects.filter(cycle=target).exists()


def test_guest_read_scope_and_unrelated_project_lifecycle_permissions(session_client, project):
    guest, client = actor(project, 5)
    _, member = actor(project, 15)
    source = planned(project, "Source", -3, 1)
    work(source, "completed")
    work(source, "started", guest)
    assert set_parallel(member, project, True).status_code == 403
    assert action(client, source, "start").status_code == 403
    assert action(client, source, "complete").status_code == 403
    assert action(member, source, "complete").status_code == 200
    data = client.get(f"{cycles(project)}{source.id}/").json()
    assert data["progress_snapshot"] == {} and data["total_issues"] == 1
    assert client.get(f"{cycles(project)}{source.id}/progress/").json()["total_issues"] == 1
    other = db.Project.objects.create(workspace=project.workspace, name="Other", identifier="OTH")
    foreign = planned(other, "Foreign", 2, 5)
    response = action(session_client, source, "complete", rollover=True, target_cycle_id=str(foreign.id))
    assert response.status_code == 409


def test_local_day_boundaries_across_daylight_saving_change(session_client, project):
    db.Project.objects.filter(pk=project.id).update(timezone="America/Los_Angeles")
    day = {"start_date": "2026-03-08", "end_date": "2026-03-08"}
    created = session_client.post(cycles(project), {"name": "DST weekend", **day}, format="json")
    assert created.status_code == 201, created.data
    stored = db.Cycle.objects.get(pk=created.json()["id"])
    assert stored.start_date == datetime(2026, 3, 8, 8, 0, 1, tzinfo=UTC)
    assert stored.end_date == datetime(2026, 3, 9, 6, 59, tzinfo=UTC)
    next_day = {"start_date": "2026-03-09", "end_date": "2026-03-09"}
    assert session_client.post(f"{cycles(project)}date-check/", next_day, format="json").json()["status"] is True
    assert session_client.post(cycles(project), {"name": "Next day", **next_day}, format="json").status_code == 201


def test_legacy_endpoint_reuses_transfer_and_does_not_overwrite_snapshot_on_retry(session_client, project):
    source = planned(project, "Source", -2, -1)
    target = planned(project, "Target", 1, 3)
    issue = work(source, "started")
    attach(target, issue)
    for target_id in (uuid4(), source.id):
        assert action(session_client, source, "transfer-issues", new_cycle_id=str(target_id)).status_code == 400
    for _ in range(2):
        result = action(session_client, source, "transfer-issues", new_cycle_id=str(target.id))
        assert result.status_code == 200, result.data
    source.refresh_from_db()
    assert source.progress_snapshot["total_issues"] == 1
    assert db.CycleIssue.objects.get(issue=issue).cycle_id == target.id


@pytest.mark.django_db(transaction=True)
def test_concurrent_creates_cannot_both_write_overlapping_schedules(project, create_user):
    ready = Barrier(2)

    def create(name):
        close_old_connections()
        try:
            client = APIClient()
            client.force_authenticate(user=create_user)
            ready.wait(timeout=8)
            return client.post(
                cycles(project),
                {
                    "name": name,
                    "start_date": "2032-04-10",
                    "end_date": "2032-04-12",
                },
                format="json",
            ).status_code
        finally:
            connections.close_all()

    with ThreadPoolExecutor(2) as pool:
        requests = [pool.submit(create, name) for name in ("A", "B")]
        assert sorted(result.result(timeout=15) for result in requests) == [201, 409]
    assert db.Cycle.objects.filter(project=project).count() == 1


@pytest.mark.django_db(transaction=True)
def test_two_concurrent_rollovers_return_the_same_ledger(project, create_user):
    source = planned(project, "Source", -3, -1)
    target = planned(project, "Next", 1, 3)
    issue = work(source, "backlog")
    ready = Barrier(2)

    def rollover():
        close_old_connections()
        try:
            client = APIClient()
            client.force_authenticate(user=create_user)
            ready.wait(timeout=8)
            response = action(client, source, "complete", rollover=True)
            assert response.status_code == 200, response.data
            return response.json()
        finally:
            connections.close_all()

    with ThreadPoolExecutor(2) as pool:
        calls = [pool.submit(rollover) for _ in range(2)]
        a, b = [call.result(timeout=15) for call in calls]
    assert a == b and a["rollover"]["moved_count"] == 1
    assert db.CycleIssue.objects.get(issue=issue).cycle_id == target.id
