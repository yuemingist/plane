# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from uuid import uuid4

import pytest
from rest_framework.test import APIClient

from plane.db.models import (
    LiveNodeRegistration,
    Page,
    PageAccessAck,
    PageAccessChange,
    PageAccessFence,
    PageCollection,
    PageCollectionMember,
    Project,
    ProjectMember,
    ProjectPage,
    User,
    WorkspaceMember,
)
from plane.utils.page_access_fence import finalize_change


@pytest.fixture
def wiki_scope(workspace, create_user, settings):
    settings.PAGE_LIVE_INTERNAL_SECRET = "explicit-isolated-unit-test-key-only"
    settings.PAGE_LIVE_DEPLOYMENT = "test-wiki-w1"
    fence = PageAccessFence.objects.create(workspace=workspace, protocol_enabled=True, restricted_enabled=True)
    project = Project.objects.create(workspace=workspace, name="Wiki W1", identifier="WK1")
    admin = create_user
    viewer = User.objects.create(email=f"{uuid4().hex}@example.invalid", username=uuid4().hex, is_active=True)
    WorkspaceMember.objects.get_or_create(workspace=workspace, member=admin, defaults={"role": 20})
    WorkspaceMember.objects.create(workspace=workspace, member=viewer, role=15)
    ProjectMember.objects.create(project=project, workspace=workspace, member=admin, role=20)
    viewer_member = ProjectMember.objects.create(project=project, workspace=workspace, member=viewer, role=15)
    col = PageCollection.objects.create(
        workspace=workspace, project=project, name="Private collection", position=0, visibility="restricted"
    )
    page = Page.objects.create(workspace=workspace, owned_by=admin, name="调研-可见", collection=col, position=0)
    ProjectPage.objects.create(workspace=workspace, project=project, page=page)
    viewer_client = APIClient()
    viewer_client.force_authenticate(viewer)
    return f"/api/workspaces/{workspace.slug}", project, col, page, viewer_client, viewer_member, fence


@pytest.mark.contract
@pytest.mark.django_db
def test_pending_cannot_finalize_until_every_boot_acks(session_client, wiki_scope):
    w, project, col, page, viewer, member, fence = wiki_scope
    boots = [LiveNodeRegistration.objects.create(boot_id=uuid4(), deployment="test-wiki-w1") for _ in range(2)]
    PageCollectionMember.objects.create(collection=col, project_member=member, role="editor")
    route = f"{w}/projects/{project.id}/wiki/collections/{col.id}/members/{member.id}/"
    response = session_client.put(route, {"role": "viewer"}, format="json")
    assert response.status_code == 202, response.data
    op = PageAccessChange.objects.get(pk=response.data["operation_id"])
    assert op.expected_boot_ids == sorted(str(boot.pk) for boot in boots)
    assert viewer.get(f"{w}/pages/{page.id}/").status_code == 503
    PageAccessAck.objects.create(operation=op, node=boots[0], closed_count=1)
    finalize_change(op.pk)
    assert PageAccessFence.objects.get(pk=fence.pk).pending_operation == op.pk
    assert PageCollectionMember.objects.get(collection=col, project_member=member).role == "editor"
    PageAccessAck.objects.create(operation=op, node=boots[1], closed_count=0)
    finalize_change(op.pk)
    assert not PageAccessFence.objects.get(pk=fence.pk).pending_operation
    assert viewer.get(f"{w}/pages/{page.id}/").data["capabilities"]["can_edit"] is False


@pytest.mark.contract
@pytest.mark.django_db
def test_workspace_wiki_label_visibility_and_page_threads(session_client, wiki_scope):
    w, _, col, page, viewer, member, _ = wiki_scope
    assert viewer.get(f"{w}/pages/{page.id}/").status_code == 404
    assert viewer.get(f"{w}/wiki/pages/?q=调研").data["results"] == []
    PageCollectionMember.objects.create(collection=col, project_member=member, role="viewer")
    create = session_client.post(f"{w}/wiki/page-labels/", {"name": "计划", "color": "#209039"}, format="json")
    assert create.status_code == 201, create.data
    label_id = create.data["id"]
    assert (
        session_client.put(f"{w}/pages/{page.id}/labels/", {"label_ids": [label_id]}, format="json").status_code == 200
    )
    assert len(viewer.get(f"{w}/wiki/pages/?q=调研&label_id={label_id}").data["results"]) == 1
    assert len(viewer.get(f"{w}/wiki/collections/").data["results"]) == 1
    url = f"{w}/pages/{page.id}/comment-threads/"
    response = viewer.post(url, {"kind": "page", "body": "Comment as a readonly collaborator"}, format="json")
    assert response.status_code == 201, response.data
    thread = f"{url}{response.data['id']}/"
    resolved = viewer.patch(thread, {"state": "resolved", "if_state_revision": "1"}, format="json")
    assert resolved.status_code == 200
    assert viewer.post(f"{thread}comments/", {"body": "Not yet open"}, format="json").status_code == 409
    assert viewer.patch(thread, {"state": "open", "if_state_revision": "2"}, format="json").status_code == 200
    reply = viewer.post(f"{thread}comments/", {"body": "Reply"}, format="json")
    assert reply.status_code == 201
    assert viewer.delete(f"{thread}comments/{reply.data['id']}/").status_code == 204
    assert any(row["body"] is None and row["deleted"] for row in viewer.get(f"{thread}comments/").data["results"])


@pytest.mark.contract
@pytest.mark.django_db
def test_only_uncollected_page_can_narrow_explicitly(session_client, wiki_scope):
    w, project, _, page, viewer, member, fence = wiki_scope
    LiveNodeRegistration.objects.create(boot_id=uuid4(), deployment="test-wiki-w1")
    assert (
        session_client.patch(f"{w}/pages/{page.pk}/sharing/", {"sharing_mode": "members"}, format="json").status_code
        == 403
    )
    old = Page.objects.create(workspace_id=fence.workspace_id, owned_by=page.owned_by, name="Legacy root")
    ProjectPage.objects.create(workspace_id=fence.workspace_id, project=project, page=old)
    assert viewer.get(f"{w}/pages/{old.pk}/").status_code == 200
    narrow = session_client.patch(
        f"{w}/pages/{old.pk}/sharing/",
        {
            "sharing_mode": "members",
            "members": [
                {"project_member_id": str(member.id), "role": "viewer"},
            ],
        },
        format="json",
    )
    assert narrow.status_code == 202, narrow.data
    pending = PageAccessChange.objects.get(pk=narrow.data["operation_id"])
    PageAccessAck.objects.create(operation=pending, node_id=pending.expected_boot_ids[0], closed_count=0)
    finalize_change(pending.pk)
    assert not viewer.get(f"{w}/pages/{old.pk}/").data["capabilities"]["can_edit"]
