# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Private cover staging and draft assets retain their real authorization scope."""

from unittest.mock import patch
from uuid import uuid4

import pytest
from rest_framework.test import APIClient

from plane.app.views.asset.v2 import can_bind_asset, can_modify_asset, get_entity_project_id
from plane.db.models import DraftIssue, FileAsset, Project, ProjectMember, WorkspaceMember
from plane.tests.contract.app.test_asset_role_scope_app import (
    ADMIN,
    GUEST,
    MEMBER,
    _asset,
    _bulk_url,
    _client,
    _user,
    _workspace_url,
)
from plane.tests.contract.app.test_step05_w06_templates_app import _valid_states, _ws_proj_tpl_url
from plane.tests.factories import ProjectFactory

pytestmark = [pytest.mark.contract, pytest.mark.django_db]
TYPES = FileAsset.EntityTypeContext


@pytest.mark.parametrize("role", [MEMBER, ADMIN])
@pytest.mark.parametrize("flow", ["regular", "w06"])
def test_project_creation_can_stage_confirm_and_bind_cover(session_client, workspace, role, flow):
    user = _user(workspace, workspace_role=role)
    client = _client(user)
    upload_url = f"/api/assets/v2/workspaces/{workspace.slug}/"
    with patch("plane.app.views.asset.v2.S3Storage") as storage:
        storage.return_value.generate_presigned_post.return_value = {"url": "https://storage.invalid"}
        response = client.post(
            upload_url,
            {
                "entity_type": TYPES.PROJECT_COVER,
                "name": "cover.png",
                "type": "image/png",
                "size": 100,
            },
            format="json",
        )
    assert response.status_code == 200, response.data
    asset = FileAsset.objects.get(pk=response.data["asset_id"])
    assert asset.project_id is None
    assert asset.created_by_id == user.id
    with patch("plane.app.views.asset.v2.get_asset_object_metadata"):
        response = client.patch(_workspace_url(workspace, asset), {}, format="json")
    assert response.status_code == 204, response.data
    asset.refresh_from_db()
    assert asset.is_uploaded
    assert asset.is_project_accessible_to(user)
    assert APIClient().get(f"/api/assets/v2/static/{asset.id}/").status_code == 404

    identifier = f"CV{uuid4().hex[:5]}".upper()
    if flow == "w06":
        template = session_client.post(
            _ws_proj_tpl_url(workspace.slug),
            {
                "name": "Cover project template",
                "states_config": _valid_states(),
            },
            format="json",
        )
        assert template.status_code == 201, template.data
        response = client.post(
            _ws_proj_tpl_url(workspace.slug, template.data["id"], "instantiate"),
            {
                "name": "From template",
                "identifier": identifier,
            },
            format="json",
        )
    else:
        with patch("plane.app.views.project.base.model_activity.delay"):
            response = client.post(
                f"/api/workspaces/{workspace.slug}/projects/",
                {
                    "name": "Regular project",
                    "identifier": identifier,
                    "network": 0,
                },
                format="json",
            )
    assert response.status_code == 201, response.data
    project = Project.objects.get(pk=response.data["id"])
    assert ProjectMember.objects.filter(project=project, member=user, is_active=True, role=ADMIN).exists()
    response = client.post(_bulk_url(workspace, project), {"asset_ids": [str(asset.id)]}, format="json")
    assert response.status_code == 204, response.data
    asset.refresh_from_db()
    project.refresh_from_db()
    assert asset.project_id == project.id
    assert project.cover_image_asset_id == asset.id
    with patch("plane.app.views.asset.v2.S3Storage") as storage:
        storage.return_value.generate_presigned_url.return_value = "https://storage.invalid/cover"
        assert APIClient().get(f"/api/assets/v2/static/{asset.id}/").status_code == 302


@pytest.mark.parametrize("denied", ["guest", "other_member", "other_admin", "inactive", "removed"])
def test_staged_cover_is_private_to_active_project_creator(workspace, create_user, denied):
    user = _user(workspace, workspace_role=GUEST if denied == "guest" else MEMBER)
    owner = create_user if denied.startswith("other") else user
    asset = _asset(workspace, owner, TYPES.PROJECT_COVER)
    if denied == "other_admin":
        WorkspaceMember.objects.filter(workspace=workspace, member=user).update(role=ADMIN)
    if denied == "inactive":
        WorkspaceMember.objects.filter(workspace=workspace, member=user).update(is_active=False)
    if denied == "removed":
        WorkspaceMember.objects.filter(workspace=workspace, member=user).delete()
    assert not asset.is_project_accessible_to(user)
    assert not can_modify_asset(user, asset)
    client = _client(user)
    assert client.get(_workspace_url(workspace, asset)).status_code == 403
    assert client.patch(_workspace_url(workspace, asset), {}, format="json").status_code == 403
    with patch("plane.app.views.asset.v2.S3Storage") as storage:
        response = APIClient().get(f"/api/assets/v2/static/{asset.id}/")
    assert response.status_code == 404
    assert response.data == {"error": "The requested asset could not be found."}
    storage.assert_not_called()


@pytest.mark.parametrize("workspace_role, project_role", [(GUEST, ADMIN), (MEMBER, MEMBER), (ADMIN, MEMBER)])
def test_staged_cover_binding_requires_target_project_admin(workspace, workspace_role, project_role):
    project = ProjectFactory(workspace=workspace)
    user = _user(workspace, project, workspace_role=workspace_role, project_role=project_role)
    asset = _asset(workspace, user, TYPES.PROJECT_COVER)
    response = _client(user).post(_bulk_url(workspace, project), {"asset_ids": [str(asset.id)]}, format="json")
    assert response.status_code == 403
    asset.refresh_from_db()
    assert asset.project_id is None


def _draft(workspace, project, user):
    draft = DraftIssue(name="Private draft", workspace=workspace, project=project)
    draft.save(created_by_id=user.id)
    return draft


@pytest.mark.parametrize(
    "revocation", ["workspace_removed", "workspace_inactive", "project_removed", "project_inactive", "guest"]
)
@pytest.mark.parametrize("entity_type", [TYPES.DRAFT_ISSUE_ATTACHMENT, TYPES.DRAFT_ISSUE_DESCRIPTION])
def test_draft_binding_and_modification_require_real_project(workspace, create_user, revocation, entity_type):
    project = ProjectFactory(workspace=workspace)
    ProjectMember.objects.create(workspace=workspace, project=project, member=create_user, role=ADMIN)
    draft = _draft(workspace, project, create_user)
    asset = _asset(workspace, create_user, entity_type)
    FileAsset.objects.filter(pk=asset.pk).update(draft_issue=draft)
    asset.refresh_from_db()
    binding = {"draft_issue_id": draft.id}
    assert can_bind_asset(create_user, workspace.id, binding)
    assert can_bind_asset(create_user, workspace.id, binding, str(project.id))
    assert get_entity_project_id(create_user, binding) == project.id
    assert asset.is_project_accessible_to(create_user)
    assert can_modify_asset(create_user, asset)
    model = WorkspaceMember if revocation.startswith("workspace") or revocation == "guest" else ProjectMember
    members = model.objects.filter(workspace=workspace, member=create_user)
    if revocation.endswith("removed"):
        members.delete()
    elif revocation == "guest":
        members.update(role=GUEST)
    else:
        members.update(is_active=False)
    assert not can_bind_asset(create_user, workspace.id, binding)
    assert not can_bind_asset(create_user, workspace.id, binding, project.id)
    assert get_entity_project_id(create_user, binding) is None
    assert not asset.is_project_accessible_to(create_user)
    assert not can_modify_asset(create_user, asset)
    assert _client(create_user).patch(_workspace_url(workspace, asset), {}, format="json").status_code == 403


@pytest.mark.parametrize("project_stamped", [False, True])
def test_draft_cross_project_bulk_binding_rejected(workspace, create_user, project_stamped):
    project = Project.objects.create(workspace=workspace, name="Draft project", identifier="DRFA")
    other = Project.objects.create(workspace=workspace, name="Other draft project", identifier="DRFB")
    for item in (project, other):
        ProjectMember.objects.create(workspace=workspace, project=item, member=create_user, role=ADMIN)
    draft = _draft(workspace, project, create_user)
    asset = _asset(workspace, create_user, TYPES.DRAFT_ISSUE_DESCRIPTION, project if project_stamped else None)
    FileAsset.objects.filter(pk=asset.pk).update(draft_issue=draft)
    assert not can_bind_asset(create_user, workspace.id, {"draft_issue_id": draft.id}, other.id)
    # Existing binding cannot be rebound through an unrelated destination project.
    url = f"/api/assets/v2/workspaces/{workspace.slug}/projects/{other.id}/{draft.id}/bulk/"
    assert _client(create_user).post(url, {"asset_ids": [str(asset.id)]}, format="json").status_code == 404
    asset.refresh_from_db()
    assert asset.project_id == (project.id if project_stamped else None)
    assert asset.draft_issue_id == draft.id
    # An unbound upload must not acquire a draft belonging to another project either.
    unbound = _asset(workspace, create_user, TYPES.DRAFT_ISSUE_DESCRIPTION, other)
    response = _client(create_user).post(url, {"asset_ids": [str(unbound.id)]}, format="json")
    assert response.status_code == 204
    unbound.refresh_from_db()
    assert unbound.draft_issue_id is None
    # A corrupt pre-existing stamp cannot confer read or modification authority.
    FileAsset.objects.filter(pk=asset.pk).update(project=other)
    asset.refresh_from_db()
    assert not asset.is_project_accessible_to(create_user)
    assert not can_modify_asset(create_user, asset)


@pytest.mark.parametrize("entity_type", [TYPES.DRAFT_ISSUE_ATTACHMENT, TYPES.DRAFT_ISSUE_DESCRIPTION])
def test_orphan_draft_asset_cannot_be_read_or_modified(workspace, create_user, entity_type):
    asset = _asset(workspace, create_user, entity_type)
    assert not asset.is_project_accessible_to(create_user)
    assert not can_modify_asset(create_user, asset)
    client = _client(create_user)
    assert client.get(_workspace_url(workspace, asset)).status_code == 403
    assert client.patch(_workspace_url(workspace, asset), {}, format="json").status_code == 403
