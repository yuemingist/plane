# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from uuid import uuid4

import pytest
from django.urls import reverse
from rest_framework.test import APIClient

from plane.db import models as db

pytestmark = [pytest.mark.unit, pytest.mark.django_db]


@pytest.fixture
def project(workspace, create_user, monkeypatch):
    monkeypatch.setattr("plane.app.views.view.base.recent_visited_task.delay", lambda **kwargs: None)
    project = db.Project.objects.create(workspace=workspace, name="Views", identifier="VIEW")
    db.ProjectMember.objects.create(project=project, member=create_user, role=15)
    return project


def actor(project, role=15, active=True):
    key = uuid4().hex
    user = db.User.objects.create(email=f"{key}@example.com", username=key)
    db.WorkspaceMember.objects.create(workspace=project.workspace, member=user, role=15)
    if role is not None:
        db.ProjectMember.objects.create(project=project, member=user, role=role, is_active=active)
    client = APIClient()
    client.force_authenticate(user=user)
    return user, client


def view_path(project, view_id=None):
    kwargs = {"slug": project.workspace.slug, "project_id": project.id}
    if view_id:
        kwargs["pk"] = view_id
    return reverse("project-view", kwargs=kwargs)


def members_path(project, view):
    return reverse(
        "project-view-members", kwargs={"slug": project.workspace.slug, "project_id": project.id, "view_id": view.id}
    )


def sample_view(project, owner, access=0):
    return db.IssueView.objects.create(project=project, owned_by=owner, name="Planning", access=access)


def grant(client, project, view, *users):
    return client.put(members_path(project, view), {"member_ids": [str(user.id) for user in users]}, format="json")


def test_in_project_access_and_read_only_grants(session_client, create_user, project):
    private = sample_view(project, create_user)
    public = sample_view(project, create_user, access=1)
    granted, grantee = actor(project)
    _, other = actor(project)
    _, admin = actor(project, 20)
    _, outsider = actor(project, role=None)
    detail = view_path(project, private.id)
    assert session_client.get(detail).json()["capabilities"] == {
        "can_edit": True,
        "can_delete": True,
        "can_manage_members": True,
    }
    assert other.get(detail).status_code == 404
    assert outsider.get(detail).status_code == 403
    assert set(v["id"] for v in other.get(view_path(project)).json()) == {str(public.id)}
    assert set(v["id"] for v in admin.get(view_path(project)).json()) == {str(private.id), str(public.id)}
    assert admin.get(detail).json()["capabilities"] == {
        "can_edit": False,
        "can_delete": True,
        "can_manage_members": False,
    }
    assert grantee.get(detail).status_code == 404
    payload = {"members": [{"member_id": str(granted.id), "role": "viewer"}]}
    assert grant(session_client, project, private, granted, granted).json() == payload
    assert session_client.get(members_path(project, private)).json() == payload
    assert grantee.get(detail).json()["capabilities"] == {
        "can_edit": False,
        "can_delete": False,
        "can_manage_members": False,
    }
    assert str(private.id) in {v["id"] for v in grantee.get(view_path(project)).json()}
    for client in (grantee, admin):
        assert client.patch(detail, {"access": 1}, format="json").status_code == 403
        assert client.put(detail, {"name": "Overwrite", "access": 1}, format="json").status_code == 403
        assert client.get(members_path(project, private)).status_code == 403
        assert grant(client, project, private).status_code == 403
    assert grantee.delete(detail).status_code == 403
    assert grant(session_client, project, private).json() == {"members": []}
    assert grantee.get(detail).status_code == 404
    assert admin.delete(detail).status_code == 204


def test_owner_can_change_access_and_existing_default_is_project(session_client, project):
    create = session_client.post(view_path(project), {"name": "New view"}, format="json")
    assert create.status_code == 201, create.data
    assert create.json()["access"] == 1
    private = session_client.post(view_path(project), {"name": "Private from creation", "access": 0}, format="json")
    assert private.status_code == 201 and private.json()["access"] == 0
    url = view_path(project, create.json()["id"])
    assert session_client.patch(url, {"access": 0}, format="json").json()["access"] == 0
    assert session_client.patch(url, {"access": 2}, format="json").status_code == 400
    assert session_client.put(url, {"name": "Project view", "access": 1}, format="json").json()["access"] == 1


def test_guests_and_inactive_members_do_not_get_restricted_views(session_client, create_user, project):
    private = sample_view(project, create_user)
    public = sample_view(project, create_user, access=1)
    guest_user, guest = actor(project, 5)
    inactive, _ = actor(project, active=False)
    outsider, _ = actor(project, role=None)
    regular, _ = actor(project)
    own_view = sample_view(project, guest_user)
    assert [row["id"] for row in guest.get(view_path(project)).json()] == [str(own_view.id)]
    assert guest.get(view_path(project, public.id)).status_code == 404
    assert grant(session_client, project, private, regular).status_code == 200
    for user in (guest_user, inactive, outsider, create_user):
        assert grant(session_client, project, private, user).status_code == 400
    assert session_client.get(members_path(project, private)).json()["members"][0]["member_id"] == str(regular.id)
    db.Project.objects.filter(pk=project.id).update(guest_view_all_features=True)
    assert guest.get(view_path(project, public.id)).status_code == 200
    assert guest.get(view_path(project, private.id)).status_code == 404
    assert grant(session_client, project, private, guest_user).status_code == 200
    assert guest.get(view_path(project, private.id)).status_code == 200
    db.Project.objects.filter(pk=project.id).update(guest_view_all_features=False)
    assert guest.get(view_path(project, private.id)).status_code == 404


def test_search_and_existing_favorite_cease_to_expose_revoked_share(session_client, create_user, project):
    view = sample_view(project, create_user)
    reader, client = actor(project)
    slug = project.workspace.slug
    search = f"/api/workspaces/{slug}/search/"
    favorites = f"/api/workspaces/{slug}/user-favorites/"
    assert grant(session_client, project, view, reader).status_code == 200
    db.UserFavorite.objects.create(
        workspace=project.workspace, project=project, user=reader, entity_type="view", entity_identifier=view.id
    )

    def search_ids():
        data = client.get(search, {"entities": "issue_view", "search": view.name}).json()
        return [row["id"] for row in data["results"]["issue_view"]]

    assert search_ids() == [str(view.id)]
    assert [row["entity_identifier"] for row in client.get(favorites).json()] == [str(view.id)]
    assert grant(session_client, project, view).status_code == 200
    assert search_ids() == []
    assert client.get(favorites).json() == []


def test_old_membership_grant_does_not_apply_to_new_membership(session_client, create_user, project):
    view = sample_view(project, create_user)
    reader, client = actor(project)
    assert grant(session_client, project, view, reader).status_code == 200
    db.ProjectMember.objects.filter(project=project, member=reader).delete()
    assert client.get(view_path(project, view.id)).status_code == 403
    db.ProjectMember.objects.bulk_create(
        [db.ProjectMember(project=project, workspace=project.workspace, member=reader, role=15)]
    )
    assert client.get(view_path(project, view.id)).status_code == 404


def test_wrong_project_and_workspace_mutation_routes_cannot_reach_project_view(session_client, create_user, project):
    view = sample_view(project, create_user)
    # The legacy workspace routes are not an alternate path to reach project views.
    db.IssueView.objects.filter(pk=view.id).update(created_by=create_user)
    workspace_url = reverse("global-view", kwargs={"slug": project.workspace.slug, "pk": view.id})
    assert session_client.patch(workspace_url, {"name": "Wrong scope"}, format="json").status_code == 404
    assert session_client.put(workspace_url, {"name": "Wrong scope"}, format="json").status_code == 404
    assert session_client.delete(workspace_url).status_code == 404
    other = db.Project.objects.create(workspace=project.workspace, name="Other", identifier="OTH")
    db.ProjectMember.objects.create(project=other, member=create_user, role=20)
    assert session_client.get(members_path(other, view)).status_code == 404
    assert grant(session_client, other, view).status_code == 404
    view.refresh_from_db()
    assert view.name == "Planning"
