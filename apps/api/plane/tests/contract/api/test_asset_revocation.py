# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Revocation and effective Guest caps apply independently of endpoint permissions."""

from unittest import mock

import pytest

from plane.app.views.asset.v2 import can_bind_asset, can_modify_asset, get_entity_project_id
from plane.db.models import FileAsset, Issue, IssueComment, Page, Project, ProjectMember, ProjectPage, WorkspaceMember
from plane.tests.contract.api.test_generic_asset_patch_scope import _attachment, asset_detail_url
from plane.tests.factories import UserFactory

TYPES = FileAsset.EntityTypeContext


@pytest.fixture
def project(db, workspace, create_user):
    project = Project.objects.create(name="Asset security", identifier="AST", workspace=workspace)
    ProjectMember.objects.create(workspace=workspace, project=project, member=create_user, role=20)
    return project


def make_asset(workspace, project, user, entity_type):
    asset = _attachment(workspace, project, user, is_uploaded=False)
    FileAsset.objects.filter(pk=asset.pk).update(entity_type=entity_type)
    asset.refresh_from_db()
    return asset


@pytest.mark.contract
@pytest.mark.django_db
@pytest.mark.parametrize("entity_type", [TYPES.PAGE_DESCRIPTION, TYPES.ISSUE_ATTACHMENT])
@pytest.mark.parametrize("revoked", ["workspace_removed", "workspace_inactive", "project_removed", "project_inactive"])
def test_revoked_uploader_cannot_confirm_or_read(api_key_client, workspace, project, create_user, entity_type, revoked):
    asset = make_asset(workspace, project, create_user, entity_type)
    issue = Issue.objects.create(name="Binding target", workspace=workspace, project=project)
    model = WorkspaceMember if revoked.startswith("workspace") else ProjectMember
    members = model.objects.filter(member=create_user, workspace=workspace)
    if revoked.endswith("removed"):
        members.delete()
    else:
        members.update(is_active=False)
    assert not can_modify_asset(create_user, asset)
    assert not asset.is_project_accessible_to(create_user)
    assert not can_bind_asset(create_user, workspace.id, {"issue_id": issue.id})
    assert get_entity_project_id(create_user, {"issue_id": issue.id}) is None
    response = api_key_client.patch(asset_detail_url(workspace.slug, asset.id), {}, format="json")
    assert response.status_code == 403
    assert api_key_client.get(asset_detail_url(workspace.slug, asset.id)).status_code == 403
    asset.refresh_from_db()
    assert not asset.is_uploaded


@pytest.mark.contract
@pytest.mark.django_db
@pytest.mark.parametrize("stale_role", [15, 20])
def test_workspace_guest_cannot_use_stale_project_role(api_key_client, workspace, project, create_user, stale_role):
    WorkspaceMember.objects.filter(workspace=workspace, member=create_user).update(role=5)
    ProjectMember.objects.filter(project=project, member=create_user).update(role=stale_role)
    Project.objects.filter(pk=project.pk).update(guest_view_all_features=False)
    issue = Issue.objects.create(name="Other's issue", workspace=workspace, project=project)
    Issue.objects.filter(pk=issue.pk).update(created_by=UserFactory())
    issue.refresh_from_db()
    comment = IssueComment.objects.create(workspace=workspace, project=project, issue=issue, comment_html="<p>x</p>")
    asset = make_asset(workspace, project, create_user, TYPES.ISSUE_ATTACHMENT)
    FileAsset.objects.filter(pk=asset.pk).update(issue=issue)
    asset.refresh_from_db()
    assert not asset.is_project_accessible_to(create_user)
    assert not can_modify_asset(create_user, asset)
    assert api_key_client.patch(asset_detail_url(workspace.slug, asset.id), {}, format="json").status_code == 403
    assert api_key_client.get(asset_detail_url(workspace.slug, asset.id)).status_code == 403
    for binding in ({"issue_id": issue.id}, {"comment_id": comment.id}):
        assert not can_bind_asset(create_user, workspace.id, binding)
        assert not can_bind_asset(create_user, workspace.id, binding, project.id)
        assert get_entity_project_id(create_user, binding) is None
    page = Page.objects.create(name="Page", workspace=workspace, owned_by=issue.created_by)
    ProjectPage.objects.create(workspace=workspace, project=project, page=page)
    assert not can_bind_asset(create_user, workspace.id, {"page_id": page.id})
    assert get_entity_project_id(create_user, {"page_id": page.id}) is None
    for entity_type in (TYPES.PAGE_DESCRIPTION, TYPES.PROJECT_COVER):
        asset = make_asset(workspace, project, create_user, entity_type)
        assert not can_modify_asset(create_user, asset)
        assert api_key_client.patch(asset_detail_url(workspace.slug, asset.id), {}, format="json").status_code == 403


@pytest.mark.contract
@pytest.mark.django_db
@pytest.mark.parametrize("entity_type", [TYPES.ISSUE_ATTACHMENT, TYPES.ISSUE_DESCRIPTION, TYPES.COMMENT_DESCRIPTION])
def test_legacy_orphans_are_not_readable(workspace, create_user, entity_type):
    asset = make_asset(workspace, None, create_user, entity_type)
    assert not asset.is_project_accessible_to(create_user)
    assert not asset.is_project_accessible_to(UserFactory())


@pytest.mark.contract
@pytest.mark.django_db
@pytest.mark.parametrize("role", [5, 15, 20])
@pytest.mark.parametrize("membership", ["active", "inactive", "removed"])
def test_orphan_attachment_cannot_be_confirmed_by_any_uploader_role(
    api_key_client, workspace, create_user, role, membership
):
    asset = make_asset(workspace, None, create_user, TYPES.ISSUE_ATTACHMENT)
    members = WorkspaceMember.objects.filter(workspace=workspace, member=create_user)
    members.update(role=role, is_active=membership != "inactive")
    if membership == "removed":
        members.delete()
    assert not asset.is_project_accessible_to(create_user)
    assert api_key_client.patch(asset_detail_url(workspace.slug, asset.id), {}, format="json").status_code == 403
    assert api_key_client.get(asset_detail_url(workspace.slug, asset.id)).status_code == 403
    asset.refresh_from_db()
    assert not asset.is_uploaded


@pytest.mark.contract
@pytest.mark.django_db
@pytest.mark.parametrize("stale_role", [5, 15, 20])
def test_guest_unbound_attachment_needs_real_issue_scope(api_key_client, workspace, project, create_user, stale_role):
    WorkspaceMember.objects.filter(workspace=workspace, member=create_user).update(role=5)
    ProjectMember.objects.filter(project=project, member=create_user).update(role=stale_role)
    asset = make_asset(workspace, project, create_user, TYPES.ISSUE_ATTACHMENT)
    assert not asset.is_project_accessible_to(create_user)
    assert api_key_client.patch(asset_detail_url(workspace.slug, asset.id), {}, format="json").status_code == 403
    asset.refresh_from_db()
    assert not asset.is_uploaded


@pytest.mark.contract
@pytest.mark.django_db
def test_cross_project_stamp_cannot_mask_entity(api_key_client, workspace, project, create_user):
    other = Project.objects.create(name="Other", identifier="OTH", workspace=workspace)
    issue = Issue.objects.create(name="Other issue", workspace=workspace, project=other)
    asset = make_asset(workspace, project, create_user, TYPES.ISSUE_ATTACHMENT)
    FileAsset.objects.filter(pk=asset.pk).update(issue=issue)
    asset.refresh_from_db()
    assert not asset.is_project_accessible_to(create_user)
    assert not can_modify_asset(create_user, asset)
    assert not can_bind_asset(create_user, workspace.id, {"issue_id": issue.id}, project.id)
    assert api_key_client.patch(asset_detail_url(workspace.slug, asset.id), {}, format="json").status_code == 403


@pytest.mark.contract
@pytest.mark.django_db
@pytest.mark.parametrize(
    "entity_type", [TYPES.ISSUE_ATTACHMENT, TYPES.PAGE_DESCRIPTION, TYPES.WORKSPACE_LOGO, TYPES.PROJECT_COVER]
)
def test_normal_upload_confirmation_remains_available(api_key_client, workspace, project, create_user, entity_type):
    asset = make_asset(workspace, project if entity_type != TYPES.WORKSPACE_LOGO else None, create_user, entity_type)
    with mock.patch("plane.api.views.asset.get_asset_object_metadata"):
        response = api_key_client.patch(asset_detail_url(workspace.slug, asset.id), {}, format="json")
    assert response.status_code == 204, response.data
    asset.refresh_from_db()
    assert asset.is_uploaded


@pytest.mark.contract
@pytest.mark.django_db
def test_page_binding_is_not_issue_confirmation_bypass(api_key_client, workspace, project, create_user):
    page = Page.objects.create(name="Locked", workspace=workspace, owned_by=create_user, is_locked=True)
    ProjectPage.objects.create(workspace=workspace, project=project, page=page)
    asset = make_asset(workspace, project, create_user, TYPES.PAGE_DESCRIPTION)
    FileAsset.objects.filter(pk=asset.pk).update(page=page)
    asset.refresh_from_db()
    assert not can_modify_asset(create_user, asset)
    assert api_key_client.patch(asset_detail_url(workspace.slug, asset.id), {}, format="json").status_code == 403


@pytest.mark.contract
@pytest.mark.django_db
@pytest.mark.parametrize("entity_type", [TYPES.DRAFT_ISSUE_ATTACHMENT, TYPES.DRAFT_ISSUE_DESCRIPTION])
@pytest.mark.parametrize("revoked", ["workspace", "project"])
def test_draft_reads_require_active_memberships(workspace, project, create_user, entity_type, revoked):
    asset = make_asset(workspace, project, create_user, entity_type)
    assert asset.is_project_accessible_to(create_user)
    model = WorkspaceMember if revoked == "workspace" else ProjectMember
    model.objects.filter(member=create_user, workspace=workspace).update(is_active=False)
    assert not asset.is_project_accessible_to(create_user)


@pytest.mark.contract
@pytest.mark.django_db
def test_effective_guest_can_bind_own_page_but_not_others(workspace, project, create_user):
    WorkspaceMember.objects.filter(workspace=workspace, member=create_user).update(role=5)
    Project.objects.filter(pk=project.pk).update(guest_view_all_features=False)
    own_page = Page.objects.create(name="Own", workspace=workspace, owned_by=create_user)
    ProjectPage.objects.create(workspace=workspace, project=project, page=own_page)
    binding = {"page_id": own_page.id}
    assert can_bind_asset(create_user, workspace.id, binding)
    assert get_entity_project_id(create_user, binding) == project.id
    asset = make_asset(workspace, project, create_user, TYPES.PAGE_DESCRIPTION)
    FileAsset.objects.filter(pk=asset.pk).update(page=own_page)
    asset.refresh_from_db()
    assert asset.is_project_accessible_to(create_user)
    assert can_modify_asset(create_user, asset)


@pytest.mark.contract
@pytest.mark.django_db
@pytest.mark.parametrize(
    "entity_type", [TYPES.ISSUE_ATTACHMENT, TYPES.PAGE_DESCRIPTION, TYPES.WORKSPACE_LOGO, TYPES.PROJECT_COVER]
)
def test_app_upload_then_confirm(session_client, workspace, project, create_user, entity_type):
    url = f"/api/assets/v2/workspaces/{workspace.slug}/"
    issue = Issue.objects.create(name="Upload target", workspace=workspace, project=project)
    entity_id = str(issue.id) if entity_type == TYPES.ISSUE_ATTACHMENT else ""
    if entity_type == TYPES.PROJECT_COVER:
        entity_id = str(project.id)
    payload = {
        "name": "upload.png",
        "type": "image/png",
        "size": 100,
        "entity_type": entity_type,
        "entity_identifier": entity_id,
    }
    with mock.patch("plane.app.views.asset.v2.S3Storage") as storage:
        storage.return_value.generate_presigned_post.return_value = {"url": "https://storage.invalid"}
        response = session_client.post(url, payload, format="json")
    assert response.status_code == 200, response.data
    asset = FileAsset.objects.get(pk=response.data["asset_id"])
    assert not asset.is_uploaded
    with mock.patch("plane.app.views.asset.v2.get_asset_object_metadata"):
        response = session_client.patch(f"{url}{asset.id}/", {}, format="json")
    assert response.status_code == 204, response.data
    asset.refresh_from_db()
    assert asset.is_uploaded
