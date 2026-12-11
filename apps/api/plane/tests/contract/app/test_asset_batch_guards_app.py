# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Draft project stamps, heterogeneous bulk writes and cover copies cannot grant access."""

from unittest.mock import patch

import pytest
from rest_framework.test import APIClient

from plane.app.views.asset.v2 import can_modify_asset
from plane.db.models import DraftIssue, FileAsset, Issue, Project, ProjectMember
from plane.tests.contract.app.test_asset_role_scope_app import (
    ADMIN,
    GUEST,
    MEMBER,
    _asset,
    _client,
    _project_url,
    _user,
    _workspace_url,
)

pytestmark = [pytest.mark.contract, pytest.mark.django_db]
TYPES = FileAsset.EntityTypeContext


@pytest.mark.parametrize("entity_type", [TYPES.DRAFT_ISSUE_ATTACHMENT, TYPES.DRAFT_ISSUE_DESCRIPTION])
@pytest.mark.parametrize("role", [MEMBER, ADMIN])
@pytest.mark.parametrize("uploader", [True, False])
@pytest.mark.parametrize("uploaded", [True, False])
def test_null_draft_project_cannot_use_asset_project_stamp(
    workspace, create_user, entity_type, role, uploader, uploaded
):
    project = Project.objects.create(workspace=workspace, name="Stamped", identifier="STAMP")
    user = _user(workspace, project, workspace_role=role, project_role=role)
    creator = user if uploader else create_user
    draft = DraftIssue(name="No project", workspace=workspace, project=None)
    draft.save(created_by_id=creator.id)
    asset = _asset(workspace, creator, entity_type, project=project, is_uploaded=uploaded)
    FileAsset.objects.filter(pk=asset.pk).update(draft_issue=draft)
    asset.refresh_from_db()
    assert draft.project_id is None
    assert asset.project_id == project.id
    assert not asset.is_project_accessible_to(user)
    assert not can_modify_asset(user, asset)
    client = _client(user)
    for url in (_workspace_url(workspace, asset), _project_url(workspace, project, asset)):
        for method in (client.get, client.patch, client.delete):
            with patch("plane.app.views.asset.v2.S3Storage") as storage:
                response = method(url)
            assert response.status_code == 403, response.data
            storage.assert_not_called()
    asset.refresh_from_db()
    assert asset.deleted_at is None
    assert not asset.is_deleted
    assert asset.is_uploaded == uploaded
    assert asset.project_id == project.id
    assert asset.draft_issue_id == draft.id


@pytest.mark.parametrize("first_type", [TYPES.ISSUE_DESCRIPTION, TYPES.PROJECT_COVER])
def test_mixed_bulk_cannot_stamp_and_publish_staged_cover(workspace, first_type):
    project = Project.objects.create(workspace=workspace, name="Member project", identifier="MBULK")
    user = _user(workspace, project, workspace_role=MEMBER, project_role=MEMBER)
    # FileAsset's default order is newest first: reproduce either attacker-controlled first row.
    second_type = TYPES.PROJECT_COVER if first_type == TYPES.ISSUE_DESCRIPTION else TYPES.ISSUE_DESCRIPTION
    second = _asset(workspace, user, second_type)
    first = _asset(workspace, user, first_type)
    cover = first if first_type == TYPES.PROJECT_COVER else second
    description = second if first_type == TYPES.PROJECT_COVER else first
    assert FileAsset.objects.filter(pk__in=[first.pk, second.pk]).first().pk == first.pk
    issue = Issue(name="Binding target", workspace=workspace, project=project)
    issue.save(created_by_id=user.id)
    url = f"/api/assets/v2/workspaces/{workspace.slug}/projects/{project.id}/{issue.id}/bulk/"
    response = _client(user).post(url, {"asset_ids": [str(first.id), str(second.id)]}, format="json")
    assert response.status_code == 400, response.data
    cover.refresh_from_db()
    description.refresh_from_db()
    project.refresh_from_db()
    assert cover.project_id is None
    assert cover.issue_id is None
    assert description.project_id is None
    assert description.issue_id is None
    assert project.cover_image_asset_id is None
    with patch("plane.app.views.asset.v2.S3Storage") as storage:
        assert APIClient().get(f"/api/assets/v2/static/{cover.id}/").status_code == 404
    storage.assert_not_called()


@pytest.mark.parametrize(
    "types",
    [
        (TYPES.ISSUE_DESCRIPTION, TYPES.COMMENT_DESCRIPTION),
        (TYPES.PAGE_DESCRIPTION, TYPES.DRAFT_ISSUE_DESCRIPTION),
    ],
)
def test_bulk_rejects_other_heterogeneous_batches(workspace, types):
    project = Project.objects.create(workspace=workspace, name="Mixed", identifier="MIXED")
    user = _user(workspace, project, workspace_role=ADMIN, project_role=ADMIN)
    assets = [_asset(workspace, user, entity_type) for entity_type in types]
    url = f"/api/assets/v2/workspaces/{workspace.slug}/projects/{project.id}/{project.id}/bulk/"
    response = _client(user).post(url, {"asset_ids": [str(asset.id) for asset in assets]}, format="json")
    assert response.status_code == 400, response.data
    for asset in assets:
        asset.refresh_from_db()
        assert asset.project_id is None


@pytest.mark.parametrize("workspace_role, project_role", [(MEMBER, MEMBER), (ADMIN, MEMBER), (GUEST, ADMIN)])
@pytest.mark.parametrize("source_type", [TYPES.PROJECT_COVER, TYPES.WORKSPACE_LOGO])
def test_cover_duplicate_requires_effective_target_admin(workspace, workspace_role, project_role, source_type):
    project = Project.objects.create(workspace=workspace, name="Destination", identifier="DST")
    user = _user(workspace, project, workspace_role=workspace_role, project_role=project_role)
    source = _asset(workspace, user, source_type, project if source_type == TYPES.PROJECT_COVER else None)
    staged = _asset(workspace, user, TYPES.PROJECT_COVER)
    assert source.is_project_accessible_to(user)
    before = set(FileAsset.objects.values_list("id", flat=True))
    url = f"/api/assets/v2/workspaces/{workspace.slug}/duplicate-assets/{source.id}/"
    with patch("plane.app.views.asset.v2.S3Storage") as storage:
        response = _client(user).post(
            url,
            {
                "entity_type": TYPES.PROJECT_COVER,
                "entity_id": str(project.id),
                "project_id": str(project.id),
            },
            format="json",
        )
    assert response.status_code == 403, response.data
    storage.assert_not_called()
    assert set(FileAsset.objects.values_list("id", flat=True)) == before
    staged.refresh_from_db()
    assert staged.project_id is None
    assert APIClient().get(f"/api/assets/v2/static/{staged.id}/").status_code == 404


@pytest.mark.parametrize("workspace_role", [MEMBER, ADMIN])
def test_real_target_admin_can_duplicate_cover(workspace, workspace_role):
    source_project = Project.objects.create(workspace=workspace, name="Source", identifier="SRC")
    project = Project.objects.create(workspace=workspace, name="Destination", identifier="DST")
    user = _user(workspace, project, workspace_role=workspace_role, project_role=ADMIN)
    ProjectMember.objects.create(workspace=workspace, project=source_project, member=user, role=MEMBER)
    source = _asset(workspace, user, TYPES.PROJECT_COVER, source_project)
    url = f"/api/assets/v2/workspaces/{workspace.slug}/duplicate-assets/{source.id}/"
    with patch("plane.app.views.asset.v2.S3Storage") as storage:
        response = _client(user).post(
            url,
            {
                "entity_type": TYPES.PROJECT_COVER,
                "entity_id": str(project.id),
                "project_id": str(project.id),
            },
            format="json",
        )
        assert response.status_code == 200, response.data
        duplicate = FileAsset.objects.get(pk=response.data["asset_id"])
        storage.return_value.copy_object.assert_called_once_with(source.asset, duplicate.asset.name)
        storage.return_value.generate_presigned_url.return_value = "https://storage.invalid/cover"
        assert APIClient().get(f"/api/assets/v2/static/{duplicate.id}/").status_code == 302
    assert duplicate.entity_type == TYPES.PROJECT_COVER
    assert duplicate.project_id == project.id
    assert duplicate.is_uploaded


def test_duplicate_cover_cannot_fall_back_to_source_project(workspace):
    project = Project.objects.create(workspace=workspace, name="Source", identifier="SRC")
    user = _user(workspace, project, workspace_role=ADMIN, project_role=ADMIN)
    source = _asset(workspace, user, TYPES.PROJECT_COVER, project)
    url = f"/api/assets/v2/workspaces/{workspace.slug}/duplicate-assets/{source.id}/"
    with patch("plane.app.views.asset.v2.S3Storage") as storage:
        response = _client(user).post(
            url,
            {
                "entity_type": TYPES.PROJECT_COVER,
                "project_id": str(project.id),
            },
            format="json",
        )
    assert response.status_code == 403, response.data
    storage.assert_not_called()
    assert FileAsset.objects.count() == 1
