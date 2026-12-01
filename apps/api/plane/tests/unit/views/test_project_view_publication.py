# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from ipaddress import IPv6Address
from uuid import uuid4

import pytest
from django.utils import timezone
from rest_framework.test import APIClient

from plane.db import models as db

pytestmark = [pytest.mark.unit, pytest.mark.django_db]


@pytest.fixture
def setup(workspace, create_user, monkeypatch):
    monkeypatch.setattr("plane.app.views.view.base.recent_visited_task.delay", lambda **kwargs: None)
    project = db.Project.objects.create(workspace=workspace, name="Internal project name", identifier="PUB")
    db.ProjectMember.objects.create(project=project, member=create_user, role=20)
    member = db.User.objects.create(email="view-owner@example.com", username="view-owner")
    db.WorkspaceMember.objects.create(workspace=workspace, member=member, role=15)
    db.ProjectMember.objects.create(project=project, member=member, role=15)
    view = db.IssueView.objects.create(
        project=project, owned_by=member, name="Release checklist", description="internal view description"
    )
    client = APIClient()
    client.force_authenticate(user=member)
    return project, view, client


@pytest.fixture
def anonymous():
    # DRF throttles by IP and its cache is shared by parallel test workers.
    return APIClient(REMOTE_ADDR=str(IPv6Address(uuid4().int)))


def private_url(project, view):
    return f"/api/workspaces/{project.workspace.slug}/projects/{project.id}/views/{view.id}/"


def public_url(anchor, route="meta"):
    return f"/api/public/anchor/{anchor}/view/{route}/"


def item(project, name="Release work", **kwargs):
    state, _ = db.State.objects.get_or_create(project=project, name="Done", defaults={"group": "completed"})
    return db.Issue.objects.create(project=project, name=name, state=state, **kwargs)


def publish(client, project, view):
    return client.post(f"{private_url(project, view)}publish/", {}, format="json")


def test_publish_is_admin_only_and_unpublished_is_not_addressable(session_client, workspace, setup, anonymous):
    project, view, owner = setup
    url = f"{private_url(project, view)}publish/"
    assert session_client.get(url).json() == {"published": False, "anchor": None, "published_at": None}
    assert publish(owner, project, view).status_code == 403
    assert owner.get(url).status_code == 403
    assert owner.delete(url).status_code == 403
    assert anonymous.post(url, {}, format="json").status_code in (401, 403)
    assert anonymous.get(public_url(view.id.hex)).status_code == 404
    assert anonymous.get(public_url(str(view.id), "issues")).status_code == 404
    other = db.Project.objects.create(workspace=workspace, name="Other", identifier="OTH")
    db.ProjectMember.objects.create(project=other, member=view.owned_by, role=20)
    assert publish(owner, other, view).status_code == 404
    assert owner.patch(private_url(project, view), {"access": 0}, format="json").status_code == 200
    response = publish(session_client, project, view)
    assert response.status_code == 409
    assert response.json()["code"] == "view_not_project_visible"
    assert not db.PublishedProjectView.objects.exists()


def test_snapshot_is_filtered_sanitized_and_isolated_from_project_board(session_client, setup, anonymous):
    project, view, owner = setup
    member = view.owned_by
    view.filters = {"priority": ["high"], "created_by": [str(member.id)], "estimates": None}
    view.rich_filters = {"state_group__exact": "completed"}
    view.display_filters = {
        "layout": "kanban",
        "group_by": "assignees__id",
        "order_by": "sequence_id",
        "private_value": "internal",
    }
    view.display_properties = {"priority": True, "assignee": True, "customproperty_secret": True}
    view.save()
    allowed = item(project, "Published row", priority="high", description_html="private body text")
    other = item(project, "Other owner", priority="high")
    other_priority = item(project, "Other priority", priority="low")
    archived = item(project, "Archived", priority="high", archived_at=timezone.localdate())
    draft = item(project, "Draft", priority="high", is_draft=True)
    db.Issue.objects.filter(id__in=[allowed.id, other_priority.id, archived.id, draft.id]).update(created_by=member)
    assert other.created_by_id != member.id
    db.IssueComment.objects.create(issue=allowed, project=project, comment_html="internal comment")
    db.IssueVote.objects.create(issue=allowed, project=project, actor=member, scope=db.IssueVote.Scope.PROJECT)

    status = publish(session_client, project, view)
    assert status.status_code == 201, status.data
    anchor = status.json()["anchor"]
    assert status.json()["published"]
    assert session_client.get(private_url(project, view)).json()["anchor"] == anchor
    assert owner.get(private_url(project, view)).json()["anchor"] is None
    assert not db.DeployBoard.objects.filter(anchor=anchor).exists()
    anon = anonymous
    meta = anon.get(public_url(anchor))
    assert meta.status_code == 200, meta.data
    assert meta.headers["Cache-Control"] == "no-store"
    assert meta.json() == {
        "name": "Release checklist",
        "project_identifier": "PUB",
        "filters": {"priority": ["high"]},
        "rich_filters": {"state_group__exact": "completed"},
        "filters_redacted": True,
        "display_filters": {"layout": "kanban", "group_by": None, "order_by": "sequence_id", "sub_issue": True},
        "display_properties": {"key": True, "priority": True, "state": True, "start_date": True, "due_date": True},
        "published_at": status.json()["published_at"],
        "read_only": True,
    }
    rows = anon.get(public_url(anchor, "issues"), {"filters": '{"priority__exact":"low"}'})
    assert rows.status_code == 200, rows.data
    assert rows.json()["results"] == [
        {
            "id": str(allowed.id),
            "name": allowed.name,
            "sequence_id": allowed.sequence_id,
            "priority": "high",
            "state_group": "completed",
            "start_date": None,
            "target_date": None,
        }
    ]
    assert anon.post(public_url(anchor, "issues"), {}, format="json").status_code == 405
    assert anon.delete(public_url(anchor)).status_code == 405
    assert anon.get(f"/api/public/anchor/{anchor}/meta/").status_code == 404
    assert anon.get(f"/api/public/anchor/{anchor}/issues/").status_code == 404
    votes_url = f"/api/public/anchor/{anchor}/issues/{allowed.id}/votes/"
    assert session_client.get(votes_url).json() == []
    assert session_client.post(votes_url, {"vote": 1}, format="json").status_code == 404


def test_snapshot_does_not_widen_and_hides_moved_work_items(session_client, setup, anonymous):
    project, view, owner = setup
    first = item(project, "One")
    second = item(project, "Two")
    publication = publish(session_client, project, view).json()
    anchor = publication["anchor"]
    rows_url = public_url(anchor, "issues")
    anon = anonymous
    page1 = anon.get(rows_url, {"per_page": 1}).json()
    page2 = anon.get(rows_url, {"per_page": 1, "cursor": page1["next_cursor"]}).json()
    assert {page1["results"][0]["id"], page2["results"][0]["id"]} == {str(first.id), str(second.id)}
    item(project, "New after publication")
    db.Issue.objects.filter(pk=first.id).update(name="Changed after publication")
    other = db.Project.objects.create(workspace=project.workspace, name="Other", identifier="OTH")
    db.Issue.objects.filter(pk=second.id).update(project=other)
    assert owner.patch(private_url(project, view), {"name": "Changed view"}, format="json").status_code == 200
    repeat = publish(session_client, project, view)
    assert repeat.status_code == 200 and repeat.json() == publication
    assert anon.get(public_url(anchor)).json()["name"] == "Release checklist"
    assert [row["name"] for row in anon.get(rows_url).json()["results"]] == [first.name]
    db.Issue.objects.filter(pk=first.id).update(archived_at=timezone.localdate())
    assert anon.get(rows_url).json()["results"] == []


def test_revoke_and_make_private_invalidate_old_anchors(session_client, setup, anonymous):
    project, view, owner = setup
    url = private_url(project, view)
    old_anchor = publish(session_client, project, view).json()["anchor"]
    assert session_client.delete(f"{url}publish/").status_code == 204
    assert anonymous.get(public_url(old_anchor)).status_code == 404
    second_anchor = publish(session_client, project, view).json()["anchor"]
    assert second_anchor != old_anchor
    assert owner.patch(url, {"access": 0}, format="json").status_code == 200
    assert anonymous.get(public_url(second_anchor, "issues")).status_code == 404
    assert owner.patch(url, {"access": 1}, format="json").status_code == 200
    assert anonymous.get(public_url(second_anchor)).status_code == 404
    anchor = publish(session_client, project, view).json()["anchor"]
    assert anchor not in {old_anchor, second_anchor}
    assert owner.delete(url).status_code == 204
    assert anonymous.get(public_url(anchor)).status_code == 404


def test_archived_projects_never_serve_publication(session_client, setup, anonymous):
    project, view, _ = setup
    anchor = publish(session_client, project, view).json()["anchor"]
    db.Project.objects.filter(pk=project.id).update(archived_at=timezone.now())
    assert anonymous.get(public_url(anchor)).status_code == 404
    assert anonymous.get(public_url(anchor, "issues")).status_code == 404
    assert publish(session_client, project, view).status_code == 403


def test_bad_filters_and_oversized_snapshot_never_publish_partial_data(session_client, setup, monkeypatch):
    project, view, _ = setup
    item(project)
    item(project)
    item(project)
    monkeypatch.setattr("plane.utils.view_publication.MAX_SNAPSHOT_ITEMS", 2)
    response = publish(session_client, project, view)
    assert response.status_code == 409 and response.json()["code"] == "snapshot_too_large"
    db.IssueView.objects.filter(pk=view.id).update(rich_filters={f"{uuid4()}__in": ["x"]})
    assert publish(session_client, project, view).status_code == 400
    assert db.PublishedProjectView.objects.count() == db.PublishedProjectViewItem.objects.count() == 0
