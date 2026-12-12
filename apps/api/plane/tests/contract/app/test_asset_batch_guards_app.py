# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Draft project stamps, heterogeneous bulk writes and cover copies cannot grant access."""

from unittest.mock import patch
from uuid import uuid4

import pytest
from django.core.cache import cache
from rest_framework.test import APIClient

from plane.app.views.asset.v2 import can_modify_asset
from plane.db.models import DraftIssue, FileAsset, Issue, IssueComment, Page, Project, ProjectMember, User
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


@pytest.fixture(autouse=True)
def isolate_asset_throttle_cache():
    cache.clear()
    yield
    cache.clear()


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


@pytest.mark.parametrize(
    "entity_type", [TYPES.USER_AVATAR, TYPES.USER_COVER, TYPES.WORKSPACE_LOGO, TYPES.PROJECT_COVER]
)
@pytest.mark.parametrize("field", ["draft_issue_id", "issue_id", "comment_id", "page_id"])
def test_brand_content_binding_is_denied_before_role_or_entity_checks(create_user, entity_type, field):
    asset = FileAsset(entity_type=entity_type, user=create_user, **{field: uuid4()})
    with patch("plane.db.models.asset.WorkspaceMember.objects.filter") as membership:
        assert not asset.is_project_accessible_to(create_user)
        assert not can_modify_asset(create_user, asset)
    membership.assert_not_called()


@pytest.mark.parametrize("entity_type", [TYPES.ISSUE_ATTACHMENT, TYPES.ISSUE_DESCRIPTION])
def test_project_mutations_do_not_bypass_read_guard_for_guest_orphans(workspace, entity_type):
    project = Project.objects.create(workspace=workspace, name="Orphans", identifier="ORPHAN")
    guest = _user(workspace, project, workspace_role=GUEST, project_role=GUEST)
    asset = _asset(workspace, guest, entity_type, project, is_uploaded=False)
    assert not asset.is_project_accessible_to(guest)
    client = _client(guest)
    url = _project_url(workspace, project, asset)
    assert client.patch(url, {}, format="json").status_code == 403
    assert client.delete(url).status_code == 403
    asset.refresh_from_db()
    assert not asset.is_uploaded
    assert not asset.is_deleted


@pytest.mark.parametrize("draft_has_project", [False, True])
@pytest.mark.parametrize("uploaded", [False, True])
def test_legacy_project_cover_with_draft_is_quarantined(workspace, draft_has_project, uploaded):
    project = Project.objects.create(workspace=workspace, name="Legacy", identifier="LEGACY")
    user = _user(workspace, project, workspace_role=ADMIN, project_role=ADMIN)
    draft = DraftIssue(name="Mixed cover draft", workspace=workspace, project=project if draft_has_project else None)
    draft.save(created_by_id=user.id)
    asset = _asset(workspace, user, TYPES.PROJECT_COVER, project, is_uploaded=uploaded)
    FileAsset.objects.filter(pk=asset.pk).update(draft_issue=draft)
    asset.refresh_from_db()
    assert not asset.is_project_accessible_to(user)
    assert not can_modify_asset(user, asset)
    client = _client(user)
    for url in (_project_url(workspace, project, asset), _workspace_url(workspace, asset)):
        for method in (client.patch, client.delete):
            with patch("plane.app.views.asset.v2.get_asset_object_metadata") as metadata:
                response = method(url, {"attributes": {"name": "changed.png"}}, format="json")
            assert response.status_code == 403, response.data
            metadata.delay.assert_not_called()
            asset.refresh_from_db()
            assert asset.is_uploaded == uploaded
            assert not asset.is_deleted
            assert asset.deleted_at is None
            assert asset.attributes["name"] == "file.png"
    with patch("plane.app.views.asset.v2.S3Storage") as storage:
        response = APIClient().get(f"/api/assets/v2/static/{asset.id}/")
    assert response.status_code == 404
    assert response.data == {"error": "The requested asset could not be found."}
    storage.assert_not_called()


@pytest.mark.parametrize("bound, route", [(False, "workspace"), (True, "workspace"), (True, "project")])
def test_clean_cover_confirm_delete_and_static_control(workspace, bound, route):
    project = Project.objects.create(workspace=workspace, name="Clean cover", identifier="CLEAN")
    user = _user(workspace, project, workspace_role=ADMIN, project_role=ADMIN)
    asset = _asset(workspace, user, TYPES.PROJECT_COVER, project if bound else None, is_uploaded=False)
    assert not asset.has_invalid_brand_binding
    assert asset.is_project_accessible_to(user)
    assert can_modify_asset(user, asset)
    url = _project_url(workspace, project, asset) if route == "project" else _workspace_url(workspace, asset)
    client = _client(user)
    assert client.patch(url, {}, format="json").status_code == 204
    asset.refresh_from_db()
    assert asset.is_uploaded
    with patch("plane.app.views.asset.v2.S3Storage") as storage:
        storage.return_value.generate_presigned_url.return_value = "https://storage.invalid/cover"
        response = APIClient().get(f"/api/assets/v2/static/{asset.id}/")
    assert response.status_code == (302 if bound else 404)
    if bound:
        storage.assert_called_once()
    else:
        storage.assert_not_called()
    assert client.delete(url).status_code == 204
    asset.refresh_from_db()
    assert asset.is_deleted
    assert asset.deleted_at is not None


def _user_mutation_url(endpoint, asset):
    if endpoint == "app":
        return f"/api/assets/v2/user-assets/{asset.id}/"
    suffix = "server/" if endpoint == "server" else ""
    return f"/api/v1/assets/user-assets/{asset.id}/{suffix}"


def _profile_state(user):
    return (
        User.objects.filter(pk=user.pk).values("avatar", "cover_image", "avatar_asset_id", "cover_image_asset_id").get()
    )


@pytest.mark.parametrize("endpoint", ["app", "api", "server"])
@pytest.mark.parametrize("entity_type", [TYPES.USER_AVATAR, TYPES.USER_COVER])
@pytest.mark.parametrize("field", ["draft_issue", "issue", "comment", "page"])
@pytest.mark.parametrize("uploaded", [False, True])
def test_user_asset_mutations_reject_content_binding_without_writes(
    workspace, create_user, api_key_client, endpoint, entity_type, field, uploaded
):
    project = Project.objects.create(workspace=workspace, name="User asset", identifier="USER")
    if field == "draft_issue":
        entity = DraftIssue.objects.create(name="Draft", workspace=workspace, project=project)
    elif field == "page":
        entity = Page.objects.create(name="Page", workspace=workspace, owned_by=create_user)
    else:
        entity = Issue.objects.create(name="Issue", workspace=workspace, project=project)
        if field == "comment":
            entity = IssueComment.objects.create(
                workspace=workspace, project=project, issue=entity, comment_html="<p>Comment</p>"
            )
    asset = _asset(workspace, create_user, entity_type, is_uploaded=uploaded)
    FileAsset.objects.filter(pk=asset.pk).update(user=create_user, storage_metadata={}, **{field: entity})
    User.objects.filter(pk=create_user.pk).update(
        avatar="https://profile.invalid/avatar",
        cover_image="https://profile.invalid/cover",
        avatar_asset=asset,
        cover_image_asset=asset,
    )
    before = _profile_state(create_user)
    client = _client(create_user) if endpoint == "app" else api_key_client
    module = "plane.app.views.asset.v2" if endpoint == "app" else "plane.api.views.asset"
    for method in (client.patch, client.delete):
        with patch(f"{module}.get_asset_object_metadata") as metadata, patch.object(FileAsset, "save") as save:
            response = method(
                _user_mutation_url(endpoint, asset), {"attributes": {"name": "changed.png"}}, format="json"
            )
        assert response.status_code == 403, response.data
        assert response.data == {"error": "You don't have the required permissions."}
        metadata.delay.assert_not_called()
        save.assert_not_called()
        asset.refresh_from_db()
        assert asset.is_uploaded == uploaded
        assert not asset.is_deleted
        assert asset.deleted_at is None
        assert asset.attributes == {"name": "file.png", "type": "image/png", "size": 256}
        assert _profile_state(create_user) == before


@pytest.mark.parametrize("endpoint", ["app", "api", "server"])
def test_clean_user_avatar_mutations_remain_allowed(workspace, create_user, api_key_client, endpoint):
    asset = _asset(workspace, create_user, TYPES.USER_AVATAR, is_uploaded=False)
    FileAsset.objects.filter(pk=asset.pk).update(user=create_user)
    client = _client(create_user) if endpoint == "app" else api_key_client
    url = _user_mutation_url(endpoint, asset)
    response = client.patch(url, {"attributes": {"name": "clean.png"}}, format="json")
    assert response.status_code == 204, response.data
    asset.refresh_from_db()
    assert asset.is_uploaded
    assert asset.attributes == {"name": "clean.png"}
    # API confirmation does not link profiles; deleting an existing link must still work.
    User.objects.filter(pk=create_user.pk).update(avatar_asset=asset)
    response = client.delete(url)
    assert response.status_code == 204, response.data
    asset.refresh_from_db()
    assert asset.is_deleted
    assert asset.deleted_at is not None
    create_user.refresh_from_db()
    assert create_user.avatar_asset_id is None


@pytest.mark.parametrize("field", ["draft_issue", "issue"])
@pytest.mark.parametrize("clean_first", [False, True])
def test_homogeneous_cover_bulk_rejects_any_polluted_row(workspace, field, clean_first):
    project = Project.objects.create(workspace=workspace, name="Bulk covers", identifier="COVERS")
    user = _user(workspace, project, workspace_role=ADMIN, project_role=ADMIN)
    previous = _asset(workspace, user, TYPES.PROJECT_COVER, project)
    Project.objects.filter(pk=project.pk).update(cover_image_asset=previous)
    entity = (DraftIssue if field == "draft_issue" else Issue).objects.create(
        name="Content", workspace=workspace, project=project
    )
    # Default newest-first ordering must really put the clean cover first in that case.
    second = _asset(workspace, user, TYPES.PROJECT_COVER)
    first = _asset(workspace, user, TYPES.PROJECT_COVER)
    clean, polluted = (first, second) if clean_first else (second, first)
    FileAsset.objects.filter(pk=polluted.pk).update(**{field: entity})
    assert list(FileAsset.objects.filter(pk__in=[first.pk, second.pk])) == [first, second]
    url = f"/api/assets/v2/workspaces/{workspace.slug}/projects/{project.id}/{project.id}/bulk/"
    with patch("plane.app.views.asset.v2.ProjectBulkAssetEndpoint.save_project_cover") as save_cover:
        response = _client(user).post(url, {"asset_ids": [str(first.id), str(second.id)]}, format="json")
    assert response.status_code == 403, response.data
    save_cover.assert_not_called()
    for cover in (clean, polluted):
        cover.refresh_from_db()
        assert cover.project_id is None
        assert cover.is_uploaded
        assert not cover.is_deleted
    project.refresh_from_db()
    assert project.cover_image_asset_id == previous.id
    with patch("plane.app.views.asset.v2.S3Storage") as storage:
        response = APIClient().get(f"/api/assets/v2/static/{polluted.id}/")
    assert response.status_code == 404
    storage.assert_not_called()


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
