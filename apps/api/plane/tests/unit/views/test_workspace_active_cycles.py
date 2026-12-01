# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from datetime import timedelta

import pytest
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APIClient

from plane.db import models as db

pytestmark = [pytest.mark.unit, pytest.mark.django_db]


def project(workspace, owner, identifier, *, role=20, active=True, guest_all=False):
    project = db.Project.objects.create(
        workspace=workspace, name=identifier, identifier=identifier, guest_view_all_features=guest_all
    )
    if role is not None:
        db.ProjectMember.objects.create(project=project, member=owner, role=role, is_active=active)
    return project


def cycle(project, owner, name="Cycle", *, start=-1, end=1, archived=False):
    now = timezone.now()
    return db.Cycle.objects.create(
        project=project,
        owned_by=owner,
        name=name,
        start_date=now + timedelta(days=start) if start is not None else None,
        end_date=now + timedelta(days=end) if end is not None else None,
        archived_at=now if archived else None,
        progress_snapshot={"total_issues": 99},
    )


def item(cycle, group, *, creator=None, estimate=None, **kwargs):
    state, _ = db.State.all_state_objects.get_or_create(
        project=cycle.project, workspace=cycle.workspace, name=group, defaults={"group": group}
    )
    issue = db.Issue(project=cycle.project, state=state, name="Work", estimate_point=estimate, **kwargs)
    issue.save(created_by_id=creator.id if creator else None)
    db.CycleIssue.objects.create(project=cycle.project, issue=issue, cycle=cycle)
    return issue


def test_aggregate_active_cycles_across_projects(session_client, create_user, workspace):
    first = project(workspace, create_user, "FIRST")
    second = project(workspace, create_user, "SECOND", role=15)
    active = cycle(first, create_user)
    next_cycle = cycle(second, create_user, end=2)
    another_active = cycle(first, create_user, "Concurrent cycle", end=3)
    for kwargs in ({"start": 2, "end": 3}, {"start": -2, "end": -1}, {"start": None, "end": None}, {"archived": True}):
        cycle(first, create_user, **kwargs)
    estimate = db.Estimate.objects.create(project=first, type="points", name="Scale")
    points = db.EstimatePoint.objects.create(project=first, estimate=estimate, value="2.5")
    item(active, "completed", creator=create_user, estimate=points)
    item(active, "started", creator=create_user, estimate=points)
    item(active, "backlog", is_draft=True)
    item(active, "backlog", archived_at=timezone.localdate())
    item(active, "triage")
    removed = item(active, "unstarted")
    db.CycleIssue.objects.filter(issue=removed).delete()
    deleted = item(active, "backlog")
    db.Issue.objects.filter(pk=deleted.id).delete()
    db.UserFavorite.objects.create(
        user=create_user, workspace=workspace, project=first, entity_type="cycle", entity_identifier=active.id
    )

    url = reverse("workspace-active-cycles", kwargs={"slug": workspace.slug})
    response = session_client.get(url, {"per_page": 2})
    assert response.status_code == 200, response.data
    body = response.json()
    assert body["total_results"] == 3 and body["count"] == 2 and body["next_page_results"]
    row, empty = body["results"]
    assert row["id"] == str(active.id) and row["status"] == "CURRENT" and row["is_favorite"]
    assert row["project_detail"]["identifier"] == first.identifier
    assert row["total_issues"] == 2 and row["completed_issues"] == row["started_issues"] == 1
    assert row["total_estimate_points"] == 5.0 and row["completed_estimate_points"] == 2.5
    assert row["progress_snapshot"]["total_issues"] == 2
    assert empty["id"] == str(next_cycle.id) and empty["total_issues"] == empty["total_estimate_points"] == 0
    page2 = session_client.get(url, {"per_page": 2, "cursor": body["next_cursor"]}).json()
    assert [row["id"] for row in page2["results"]] == [str(another_active.id)]
    assert not page2["next_page_results"]
    assert session_client.get(url, {"per_page": 101}).status_code == 400


def test_membership_archival_and_guest_visibility(session_client, create_user, workspace):
    restricted = project(workspace, create_user, "GUEST", role=5)
    all_guest = project(workspace, create_user, "FULL", role=5, guest_all=True)
    archived = project(workspace, create_user, "ARCH")
    db.Project.objects.filter(pk=archived.id).update(archived_at=timezone.now())
    inactive = project(workspace, create_user, "INACTIVE", active=False)
    missing = project(workspace, create_user, "MISSING", role=None)
    deleted = project(workspace, create_user, "DELETED")
    db.Project.objects.filter(pk=deleted.id).update(deleted_at=timezone.now())
    foreign_ws = db.Workspace.objects.create(name="Foreign", slug="foreign-cycle-ws", owner=create_user)
    foreign = project(foreign_ws, create_user, "FOREIGN")
    for p in (archived, inactive, missing, deleted, foreign):
        cycle(p, create_user)
    allowed = cycle(restricted, create_user)
    unrestricted = cycle(all_guest, create_user)
    item(allowed, "started", creator=create_user)
    item(allowed, "completed")
    item(unrestricted, "completed")
    url = reverse("workspace-active-cycles", kwargs={"slug": workspace.slug})
    data = session_client.get(url).json()
    rows = {row["id"]: row for row in data["results"]}
    assert set(rows) == {str(allowed.id), str(unrestricted.id)}
    assert rows[str(allowed.id)]["progress_snapshot"]["completed_issues"] == 0
    assert rows[str(allowed.id)]["total_issues"] == rows[str(unrestricted.id)]["completed_issues"] == 1
    assert APIClient().get(url).status_code in (401, 403)
    db.WorkspaceMember.objects.filter(workspace=workspace, member=create_user).update(is_active=False)
    assert session_client.get(url).status_code == 403
