# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import pytest
from django.db import IntegrityError, transaction
from django.urls import reverse
from rest_framework.test import APIClient

from plane.db.models import DeployBoard, Issue, IssueVote, Project, ProjectMember, State, User

pytestmark = [pytest.mark.unit, pytest.mark.django_db]


@pytest.fixture
def item(workspace, create_user):
    project = Project.objects.create(workspace=workspace, name="Votes", identifier="VOTE")
    ProjectMember.objects.create(project=project, member=create_user, role=20)
    state = State.objects.create(project=project, name="Todo", group="backlog")
    return Issue.objects.create(project=project, name="Decision", state=state)


def endpoint(item, project=None):
    project = project or item.project
    return reverse(
        "project-issue-vote", kwargs={"slug": project.workspace.slug, "project_id": project.id, "issue_id": item.id}
    )


def actor(project, role=None, active=True):
    user = User.objects.create(email="peer@plane.so", username="peer")
    if role is not None:
        ProjectMember.objects.create(project=project, member=user, role=role, is_active=active)
    client = APIClient()
    client.force_authenticate(user=user)
    return client, user


def test_vote_update_remove_and_statistics(session_client, item):
    url = endpoint(item)
    member, _ = actor(item.project, 15)
    assert session_client.get(url).json() == {"upvotes": 0, "downvotes": 0, "my_vote": None}
    assert session_client.post(url, {"vote": 1}, format="json").json() == {"upvotes": 1, "downvotes": 0, "my_vote": 1}
    assert member.post(url, {"vote": -1}, format="json").json() == {"upvotes": 1, "downvotes": 1, "my_vote": -1}
    assert session_client.post(url, {"vote": -1}, format="json").json() == {"upvotes": 0, "downvotes": 2, "my_vote": -1}
    assert session_client.post(url, {"vote": -1}, format="json").json() == {"upvotes": 0, "downvotes": 2, "my_vote": -1}
    assert IssueVote.objects.count() == 2
    for _ in range(2):
        assert session_client.delete(url).json() == {"upvotes": 0, "downvotes": 1, "my_vote": None}
    assert member.get(url).json() == {"upvotes": 0, "downvotes": 1, "my_vote": -1}
    assert session_client.post(url, {"vote": 1}, format="json").status_code == 200
    assert IssueVote.objects.count() == 2


@pytest.mark.parametrize(
    "body", [{}, {"vote": 0}, {"vote": 2}, {"vote": True}, {"vote": "1"}, {"vote": 1.0}, {"vote": None}]
)
def test_bad_votes_are_rejected(session_client, item, body):
    response = session_client.post(endpoint(item), body, format="json")
    assert response.status_code == 400
    assert IssueVote.objects.count() == 0


@pytest.mark.parametrize(
    "role,active,guest_all,owns,expected",
    [
        (5, True, False, False, 403),
        (5, True, False, True, 200),
        (5, True, True, False, 200),
        (15, True, False, False, 200),
        (15, False, False, False, 403),
        (None, True, False, False, 403),
    ],
)
def test_vote_permissions(item, role, active, guest_all, owns, expected):
    client, user = actor(item.project, role, active)
    Project.objects.filter(pk=item.project_id).update(guest_view_all_features=guest_all)
    if owns:
        Issue.objects.filter(pk=item.id).update(created_by=user)
    url = endpoint(item)
    assert client.get(url).status_code == expected
    assert client.post(url, {"vote": 1}, format="json").status_code == expected
    assert client.delete(url).status_code == expected


def test_same_workspace_other_project_is_not_authorized(session_client, create_user, item):
    other = Project.objects.create(workspace=item.workspace, name="Other", identifier="OTH")
    ProjectMember.objects.create(project=other, member=create_user, role=20)
    url = endpoint(item, other)
    assert session_client.get(url).status_code == 404
    assert session_client.post(url, {"vote": 1}, format="json").status_code == 404
    assert session_client.delete(url).status_code == 404


def test_space_and_project_votes_are_independent_on_all_read_and_mutation_paths(
    session_client, create_user, item, monkeypatch
):
    monkeypatch.setattr("plane.space.views.issue.issue_activity.delay", lambda *args, **kwargs: None)
    board = DeployBoard.objects.create(
        project=item.project,
        entity_name="project",
        entity_identifier=item.project_id,
        workspace=item.workspace,
        is_votes_enabled=True,
    )
    member, private_voter = actor(item.project, 15)
    assert member.post(endpoint(item), {"vote": 1}, format="json").status_code == 200
    assert session_client.post(endpoint(item), {"vote": 1}, format="json").status_code == 200
    space_issue = f"/api/public/anchor/{board.anchor}/issues/{item.pk}/"
    space_votes = f"{space_issue}votes/"
    assert session_client.post(space_votes, {"vote": -1}, format="json").status_code == 201
    assert session_client.get(endpoint(item)).json() == {"upvotes": 2, "downvotes": 0, "my_vote": 1}
    detail = APIClient().get(space_issue)
    assert detail.status_code == 200, detail.data
    votes = detail.json()["vote_items"]
    assert [vote["actor_details"]["id"] for vote in votes] == [str(create_user.pk)]
    assert [vote["vote"] for vote in votes] == [-1]
    listing = APIClient().get(f"/api/public/anchor/{board.anchor}/issues/")
    assert listing.status_code == 200, listing.data
    assert str(private_voter.id).encode() not in listing.content
    assert session_client.delete(space_votes).status_code == 204
    assert IssueVote.objects.filter(scope=IssueVote.Scope.SPACE).count() == 0
    assert IssueVote.objects.filter(scope=IssueVote.Scope.PROJECT).count() == 2


def test_db_enforces_single_active_vote_per_scope_and_internal_vote_choices(item, create_user):
    kwargs = {"issue": item, "project": item.project, "actor": create_user, "scope": IssueVote.Scope.PROJECT}
    IssueVote.objects.create(**kwargs, vote=1)
    with pytest.raises(IntegrityError), transaction.atomic():
        IssueVote.objects.create(**kwargs, vote=-1)
    _, other = actor(item.project, 15)
    with pytest.raises(IntegrityError), transaction.atomic():
        IssueVote.objects.create(**{**kwargs, "actor": other}, vote=0)
