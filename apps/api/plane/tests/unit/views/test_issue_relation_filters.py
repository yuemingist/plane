# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import json
from uuid import uuid4

import pytest
from django.utils import timezone
from rest_framework.test import APIClient

from plane.db import models as db

pytestmark = [pytest.mark.unit, pytest.mark.django_db]


def make_project(workspace, code, member=None):
    project = db.Project.objects.create(workspace=workspace, name=code, identifier=code)
    db.State.objects.create(project=project, name="Todo", group="backlog", default=True)
    if member is not None:
        db.ProjectMember.objects.create(project=project, member=member, role=20)
    return project


def issue(project, name, *, actor=None, **kwargs):
    work = db.Issue(project=project, name=name, **kwargs)
    work.save(created_by_id=actor.id if actor else None)
    return work


def relation(candidate, anchor, kind="blocked_by", *, project=None):
    return db.IssueRelation.objects.create(
        project=project or candidate.project, issue=candidate, related_issue=anchor, relation_type=kind
    )


def project_url(project):
    return f"/api/workspaces/{project.workspace.slug}/projects/{project.id}/issues/"


def workspace_url(workspace):
    return f"/api/workspaces/{workspace.slug}/issues/"


def fetch(client, url, expression, *, parameter="filters"):
    result = client.get(url, {parameter: json.dumps(expression)})
    assert result.status_code == 200, result.data
    return result.json()


def assert_items(client, url, expression, expected, **kwargs):
    page = fetch(client, url, expression, **kwargs)
    assert {row["id"] for row in page["results"]} == {str(item.id) for item in expected}
    assert page["total_count"] == len(expected)
    assert page["count"] == len(expected)


@pytest.fixture
def project(workspace, create_user, monkeypatch):
    from plane.app.views.issue.base import recent_visited_task

    monkeypatch.setattr(recent_visited_task, "delay", lambda **_: None)
    return make_project(workspace, "T05", create_user)


@pytest.fixture
def guest(project):
    name = uuid4().hex
    user = db.User.objects.create(email=f"{name}@test.invalid", username=name)
    db.WorkspaceMember.objects.create(workspace=project.workspace, member=user, role=5)
    db.ProjectMember.objects.create(project=project, member=user, role=5)
    client = APIClient()
    client.force_authenticate(user=user)
    return user, client


def test_direction_direct_only_symmetric_and_multi_select(session_client, project):
    a, b, c, d, e = [issue(project, name) for name in "ABCDE"]
    relation(b, a)
    relation(c, b)
    relation(b, d, "relates_to")
    relation(d, b, "relates_to")  # Two stored edges still yield one work item.
    relation(e, d, "duplicate")
    relation(e, c, "start_before")
    url = project_url(project)
    assert_items(session_client, url, {"blocking": str(b.id)}, [a], parameter="filter")
    assert_items(session_client, url, {"blocked_by": str(a.id)}, [b])
    assert_items(session_client, url, {"blocking__in": [str(c.id), str(b.id)]}, [a, b])
    assert_items(session_client, url, {"blocked_by__in": [str(a.id), str(b.id)]}, [b, c])
    assert_items(session_client, url, {"relates_to__in": [str(b.id), str(d.id)]}, [b, d])
    assert_items(session_client, url, {"relates_to__exact": str(d.id)}, [b])
    assert_items(session_client, url, {"not": {"blocking__in": [str(b.id), str(c.id)]}}, [c, d, e])
    combined = {"or": [{"blocking": str(c.id)}, {"and": [{"priority": "none"}, {"relates_to": str(b.id)}]}]}
    assert_items(session_client, url, combined, [b, d])


def test_plural_param_wins_and_lookup_only_route_does_not_opt_in(session_client, project):
    anchor = issue(project, "Anchor")
    target = issue(project, "Target")
    relation(target, anchor)
    selected = json.dumps({"blocked_by": str(anchor.id)})
    response = session_client.get(project_url(project), {"filters": selected, "filter": "not JSON"})
    assert response.status_code == 200
    assert [row["id"] for row in response.json()["results"]] == [str(target.id)]
    legacy_route = project_url(project) + "list/"
    denied = session_client.get(legacy_route, {"issues": str(target.id), "filters": selected})
    assert denied.status_code == 400 and denied.json()["code"] == "invalid_filter_field"


def test_parent_filters_only_direct_parent_and_preserves_parent_type(session_client, project):
    epic = db.IssueType.objects.create(workspace=project.workspace, name="Epic", is_epic=True)
    parent = issue(project, "Parent", type=epic)
    second_parent = issue(project, "Another")
    child = issue(project, "Child", parent=parent)
    grandchild = issue(project, "Grandchild", parent=child)
    second_child = issue(project, "Another child", parent=second_parent)
    url = project_url(project)
    assert_items(session_client, url, {"parent_id": str(parent.id)}, [child])
    assert_items(session_client, url, {"parent_id__in": [str(parent.id), str(second_parent.id)]}, [child, second_child])
    assert_items(
        session_client, url, {"not": {"parent_id": str(parent.id)}}, [parent, second_parent, grandchild, second_child]
    )
    assert_items(session_client, url, {"parent__type_id": str(epic.id)}, [child])


def test_workflow_is_only_the_candidates_active_project_workflow(session_client, project, create_user):
    workspace = project.workspace
    disabled = make_project(workspace, "DISABLED", create_user)
    another = make_project(workspace, "ACTIVE", create_user)
    unconfigured = make_project(workspace, "NOFLOW", create_user)
    hidden = make_project(workspace, "PRIVATE")
    a, b, c, d = [issue(proj, "Work") for proj in (project, disabled, another, unconfigured)]
    issue(hidden, "Not visible")
    first = db.Workflow.objects.create(project=project)
    second = db.Workflow.objects.create(project=disabled, is_active=False)
    third = db.Workflow.objects.create(project=another)
    private = db.Workflow.objects.create(project=hidden)
    url = workspace_url(workspace)
    assert_items(session_client, url, {"workflow_id": str(first.id)}, [a])
    ids = [str(flow.id) for flow in (first, second, third, private)]
    assert_items(session_client, url, {"workflow_id__in": ids}, [a, c])
    assert_items(session_client, url, {"not": {"workflow_id__in": ids}}, [b, d])
    assert_items(session_client, project_url(project), {"workflow_id": str(third.id)}, [])
    db.Workflow.all_objects.filter(id=first.id).update(deleted_at=timezone.now())
    assert_items(session_client, url, {"workflow_id": str(first.id)}, [])


def test_active_members_can_use_visible_cross_project_anchors_but_not_other_workspace(
    session_client, project, create_user
):
    visible_project = make_project(project.workspace, "VISIBLE", create_user)
    hidden_project = make_project(project.workspace, "HIDDEN")
    foreign_workspace = db.Workspace.objects.create(name="Foreign", owner=create_user, slug="foreign-relations")
    foreign_project = make_project(foreign_workspace, "FOREIGN", create_user)
    visible = issue(visible_project, "Visible target")
    hidden = issue(hidden_project, "Target without membership")
    foreign = issue(foreign_project, "Foreign target")
    candidate = issue(project, "Candidate", parent=visible)
    # Edge.project may be the anchor's project; visibility must come from the two issues.
    relation(candidate, visible, project=visible_project)
    relation(candidate, hidden, "relates_to")
    relation(candidate, foreign, "relates_to")
    relation(foreign, candidate, "relates_to")
    url = project_url(project)
    assert_items(session_client, url, {"blocked_by": str(visible.id)}, [candidate])
    assert_items(session_client, workspace_url(project.workspace), {"blocking": str(candidate.id)}, [visible])
    assert_items(session_client, url, {"parent_id": str(visible.id)}, [candidate])
    for anchor in (hidden, foreign):
        assert_items(session_client, url, {"relates_to": str(anchor.id)}, [])
        assert_items(session_client, url, {"not": {"relates_to": str(anchor.id)}}, [candidate])
    db.ProjectMember.objects.filter(project=visible_project, member=create_user).update(is_active=False)
    assert_items(session_client, url, {"blocked_by": str(visible.id)}, [])
    assert_items(session_client, url, {"parent_id": str(visible.id)}, [])


def test_restricted_guest_has_no_filter_oracle_over_other_items(project, guest):
    actor, client = guest
    hidden = issue(project, "Someone else's work")
    anchor = issue(project, "Own parent", actor=actor)
    child = issue(project, "Own work", actor=actor, parent=hidden)
    relation(child, hidden)
    relation(anchor, child)
    star = db.Workflow.objects.create(project=project)
    for url in (project_url(project), workspace_url(project.workspace)):
        for anchor_id in (hidden.id, uuid4()):
            assert_items(client, url, {"blocked_by": str(anchor_id)}, [])
            assert_items(client, url, {"not": {"blocked_by": str(anchor_id)}}, [anchor, child])
            assert_items(client, url, {"parent_id": str(anchor_id)}, [])
        assert_items(client, url, {"blocking": str(anchor.id)}, [child])
        assert_items(client, url, {"workflow_id": str(star.id)}, [anchor, child])


def test_archived_draft_deleted_anchors_and_soft_deleted_edges_do_not_match(session_client, project):
    candidate = issue(project, "Candidate")
    gone = issue(project, "Deleted target")
    db.Issue.all_objects.filter(id=gone.id).update(deleted_at=timezone.now())
    archived = issue(project, "Archived", archived_at=timezone.now())
    draft = issue(project, "Draft", is_draft=True)
    visible = issue(project, "Visible but link removed")
    for anchor in (gone, archived, draft):
        relation(candidate, anchor, "relates_to")
    link = relation(candidate, visible, "relates_to")
    db.IssueRelation.all_objects.filter(id=link.id).update(deleted_at=timezone.now())
    url = project_url(project)
    ids = [str(item.id) for item in (gone, archived, draft, visible)]
    assert_items(session_client, url, {"relates_to__in": ids}, [])
    assert_items(session_client, url, {"not": {"relates_to__in": ids}}, [candidate, visible])


@pytest.mark.parametrize("key", ["blocking", "blocked_by", "relates_to", "parent_id", "workflow_id"])
def test_shape_validation_and_limit_are_strict_even_under_not(session_client, project, key):
    uid = str(uuid4())
    bad_filters = [
        {key: None},
        {key: ""},
        {key: "not-a-uuid"},
        {key: 123},
        {key: [uid]},
        {f"{key}__in": uid},
        {f"{key}__in": []},
        {f"{key}__in": [uid, False]},
        {f"{key}__in": [uid] * 51},
        {f"{key}__gt": uid},
    ]
    ctx = project_url(project)
    for bad in bad_filters:
        response = session_client.get(ctx, {"filter": json.dumps({"not": bad})})
        assert response.status_code == 400, (bad, response.data)
    assert_items(session_client, ctx, {f"{key}__in": [str(uuid4()) for _ in range(50)]}, [])
