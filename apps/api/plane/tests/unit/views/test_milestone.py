# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from uuid import uuid4

import pytest
from django.utils import timezone
from rest_framework.test import APIClient

from plane.db import models as db

pytestmark = [pytest.mark.unit, pytest.mark.django_db]


@pytest.fixture
def project(workspace, create_user):
    project = db.Project.objects.create(workspace=workspace, name="Milestones", identifier="MLST")
    db.ProjectMember.objects.create(project=project, member=create_user, role=20)
    return project


def base(project):
    return f"/api/workspaces/{project.workspace.slug}/projects/{project.id}/"


def collection(project):
    return f"{base(project)}milestones/"


def associate(project, issue):
    return f"{base(project)}issues/{issue.id}/milestone/"


def item(project, group="backlog", **attrs):
    state, _ = db.State.objects.get_or_create(project=project, name=group, defaults={"group": group})
    return db.Issue.objects.create(project=project, name="Work", state=state, **attrs)


def actor(project, role, active=True):
    username = uuid4().hex
    user = db.User.objects.create(email=f"{username}@example.com", username=username)
    if role is not None:
        db.ProjectMember.objects.create(project=project, member=user, role=role, is_active=active)
    client = APIClient()
    client.force_authenticate(user=user)
    return client, user


def test_crud_and_date_validation(session_client, project):
    url = collection(project)
    assert session_client.get(url).json() == []
    assert session_client.post(url, {"name": "   "}, format="json").status_code == 400
    res = session_client.post(
        url, {"name": "Release", "start_date": "2030-01-01", "target_date": "2030-03-01"}, format="json"
    )
    assert res.status_code == 201, res.data
    data = res.json()
    assert data["status"] == "planned" and set(data["progress"].values()) == {0}
    detail = f"{url}{data['id']}/"
    assert session_client.get(detail).json() == data
    assert session_client.get(url).json() == [data]
    assert session_client.patch(detail, {"start_date": "2031-01-01"}, format="json").status_code == 400
    assert session_client.patch(detail, {"status": "closed"}, format="json").status_code == 400
    assert (
        session_client.patch(detail, {"description": "Phase 1", "status": "active"}, format="json").json()["status"]
        == "active"
    )
    assert session_client.delete(detail).status_code == 204 and session_client.get(detail).status_code == 404
    assert not db.Milestone.objects.exists()


def test_association_progress_and_delete_keep_issues(session_client, project):
    milestone = db.Milestone.objects.create(project=project, name="Release")
    ready = item(project, "completed")
    other = item(project, "started", milestone=milestone)
    archived = item(project, "completed", milestone=milestone, archived_at=timezone.localdate())
    draft = item(project, "backlog", milestone=milestone, is_draft=True)
    assert session_client.get(associate(project, ready)).json() == {"milestone_id": None}
    link = {"milestone_id": str(milestone.id)}
    assert session_client.put(associate(project, ready), link, format="json").json() == link
    assert session_client.get(associate(project, ready)).json() == link
    detail = f"{collection(project)}{milestone.id}/"
    counts = session_client.get(detail).json()["progress"]
    assert counts == {
        "total_issues": 2,
        "backlog_issues": 0,
        "unstarted_issues": 0,
        "started_issues": 1,
        "completed_issues": 1,
        "cancelled_issues": 0,
    }
    assert session_client.put(associate(project, ready), {"milestone_id": None}, format="json").status_code == 200
    assert session_client.get(detail).json()["progress"]["completed_issues"] == 0
    assert session_client.delete(detail).status_code == 204
    for issue in (ready, other, archived, draft):
        issue.refresh_from_db()
        assert issue.milestone_id is None and issue.deleted_at is None


def test_permissions_guest_counts_and_own_associations(project, create_user):
    guest, user = actor(project, 5)
    member, _ = actor(project, 15)
    outsider, _ = actor(project, None)
    inactive, _ = actor(project, 20, active=False)
    milestone = db.Milestone.objects.create(project=project, name="Scope")
    own = item(project, "started", milestone=milestone)
    foreign = item(project, "completed", milestone=milestone)
    db.Issue.objects.filter(pk=own.id).update(created_by=user)
    db.Issue.objects.filter(pk=foreign.id).update(created_by=create_user)
    url = f"{collection(project)}{milestone.id}/"
    assert guest.get(url).json()["progress"]["total_issues"] == 1
    assert guest.get(associate(project, own)).json()["milestone_id"] == str(milestone.id)
    assert guest.get(associate(project, foreign)).status_code == 404
    assert guest.put(associate(project, own), {"milestone_id": None}, format="json").status_code == 403
    assert guest.post(collection(project), {"name": "Forbidden"}, format="json").status_code == 403
    assert guest.patch(url, {"name": "Forbidden"}, format="json").status_code == 403
    assert guest.delete(url).status_code == 403
    assert outsider.get(url).status_code == inactive.get(url).status_code == 403
    assert member.get(url).json()["progress"]["total_issues"] == 2
    assert member.patch(url, {"status": "completed"}, format="json").status_code == 200
    db.Project.objects.filter(pk=project.id).update(guest_view_all_features=True)
    assert guest.get(url).json()["progress"]["total_issues"] == 2


def test_scoped_assignment_and_cross_project_transfer_clear_milestone(session_client, project, create_user):
    target = db.Project.objects.create(workspace=project.workspace, name="Other", identifier="OTH")
    db.ProjectMember.objects.create(project=target, member=create_user, role=15)
    source_milestone = db.Milestone.objects.create(project=project, name="Source")
    foreign = db.Milestone.objects.create(project=target, name="Target")
    own = item(project, milestone=source_milestone)
    item(target)
    assert session_client.get(f"{collection(project)}{foreign.id}/").status_code == 404
    assert (
        session_client.put(associate(project, own), {"milestone_id": str(foreign.id)}, format="json").status_code == 404
    )
    response = session_client.post(
        f"{base(project)}transfer-issues/",
        {"target_project_id": str(target.id), "issue_ids": [str(own.id)]},
        format="json",
    )
    assert response.json() == {"transferred": 1, "failed": []}
    own.refresh_from_db()
    assert own.project_id == target.id and own.milestone_id is None


def test_normal_patch_preserves_association_committed_since_read(session_client, project, monkeypatch):
    from plane.app.views.issue import base as issue_view

    issue = item(project)
    milestone = db.Milestone.objects.create(project=project, name="Added during edit")
    real_save = issue_view.save_issue_from_patch

    def race(serializer):
        db.Issue.objects.filter(pk=issue.id).update(milestone=milestone)
        return real_save(serializer)

    monkeypatch.setattr(issue_view, "save_issue_from_patch", race)
    for task in (issue_view.issue_activity, issue_view.model_activity, issue_view.issue_description_version_task):
        monkeypatch.setattr(task, "delay", lambda **kwargs: None)
    response = session_client.patch(
        f"{base(project)}issues/{issue.id}/",
        {"name": "Edited", "milestone": None},
        format="json",
    )
    assert response.status_code == 204
    assert session_client.get(associate(project, issue)).json() == {"milestone_id": str(milestone.id)}
