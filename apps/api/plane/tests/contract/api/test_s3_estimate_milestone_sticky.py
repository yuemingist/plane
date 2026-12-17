# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Contract tests for S3 v1 APIs: mounted estimate, milestone, and sticky CRUD."""

from uuid import uuid4

import pytest
from rest_framework import status

from plane.db.models import APIToken, Issue, Project, ProjectMember, State, User, WorkspaceMember

ADMIN, MEMBER, GUEST = 20, 15, 5
pytestmark = pytest.mark.contract


def _client_for(user):
    from rest_framework.test import APIClient

    token = APIToken.objects.create(user=user, label="s3-test")
    c = APIClient()
    c.credentials(HTTP_X_API_KEY=token.token)
    return c


def test_v1_estimate_mounted_crud(db, create_user, workspace):
    project = Project.objects.create(name="Est", identifier="S3EST", workspace=workspace, created_by=create_user)
    WorkspaceMember.objects.get_or_create(workspace=workspace, member=create_user, defaults={"role": ADMIN})
    ProjectMember.objects.create(project=project, member=create_user, workspace=workspace, role=ADMIN, is_active=True)

    c = _client_for(create_user)
    base = f"/api/v1/workspaces/{workspace.slug}/projects/{project.id}/estimates/"
    created = c.post(base, {"name": "故事点", "description": "S3.1", "type": "points"}, format="json")
    assert created.status_code == status.HTTP_201_CREATED
    est_id = created.data["id"]

    got = c.get(base)
    assert got.status_code == status.HTTP_200_OK
    assert got.data["id"] == est_id

    pts_url = f"{base}{est_id}/estimate-points/"
    pts = c.post(pts_url, [{"key": 0, "value": "1"}, {"key": 1, "value": "3"}], format="json")
    assert pts.status_code == status.HTTP_201_CREATED
    assert len(c.get(pts_url).data) == 2

    patched = c.patch(base, {"description": "更新"}, format="json")
    assert patched.status_code == status.HTTP_200_OK
    assert patched.data["description"] == "更新"


def test_v1_milestone_crud_link_and_scoping(db, create_user, workspace):
    project = Project.objects.create(name="Mile", identifier="S3MILE", workspace=workspace, created_by=create_user)
    other = Project.objects.create(name="Other", identifier="S3OTH", workspace=workspace, created_by=create_user)
    WorkspaceMember.objects.get_or_create(workspace=workspace, member=create_user, defaults={"role": ADMIN})
    ProjectMember.objects.create(project=project, member=create_user, workspace=workspace, role=ADMIN, is_active=True)
    ProjectMember.objects.create(project=other, member=create_user, workspace=workspace, role=ADMIN, is_active=True)

    uid = uuid4().hex[:6]
    guest = User.objects.create(email=f"g-{uid}@plane.so", username=f"g_{uid}")
    guest.set_password("pw")
    guest.save()
    WorkspaceMember.objects.create(workspace=workspace, member=guest, role=GUEST)
    ProjectMember.objects.create(project=project, member=guest, workspace=workspace, role=GUEST, is_active=True)

    st = State.objects.create(name="Todo", project=project, workspace=workspace, group="unstarted", default=True)
    issue = Issue(name="M1 item", workspace=workspace, project=project, state=st)
    issue.save(created_by_id=create_user.id)

    c = _client_for(create_user)
    gc = _client_for(guest)
    base = f"/api/v1/workspaces/{workspace.slug}/projects/{project.id}/milestones/"

    assert gc.post(base, {"name": "deny"}, format="json").status_code == status.HTTP_403_FORBIDDEN
    bad_dates = c.post(base, {"name": "bad", "start_date": "2026-12-20", "target_date": "2026-12-10"}, format="json")
    assert bad_dates.status_code == status.HTTP_400_BAD_REQUEST

    res = c.post(base, {"title": "S3 里程碑", "start_date": "2026-12-17", "target_date": "2026-12-31"}, format="json")
    assert res.status_code == status.HTTP_201_CREATED
    assert res.data["name"] == "S3 里程碑"
    assert res.data["title"] == "S3 里程碑"
    mid = res.data["id"]

    assert len(c.get(base).data["results"]) == 1
    assert c.get(f"{base}{mid}/").data["name"] == "S3 里程碑"
    patched_ms = c.patch(f"{base}{mid}/", {"title": "S3 里程碑v2"}, format="json")
    assert patched_ms.status_code == status.HTTP_200_OK
    assert patched_ms.data["name"] == "S3 里程碑v2"
    assert patched_ms.data["title"] == "S3 里程碑v2"

    link_url = f"/api/v1/workspaces/{workspace.slug}/projects/{project.id}/work-items/{issue.id}/milestone/"
    assert c.put(link_url, {"milestone_id": mid}, format="json").data["milestone_id"] == mid
    assert str(c.get(f"{base}{mid}/work-items/").data["results"][0]["id"]) == str(issue.id)

    # Cross-project isolation
    assert c.get(f"/api/v1/workspaces/{workspace.slug}/projects/{other.id}/milestones/{mid}/").status_code == status.HTTP_404_NOT_FOUND

    assert c.delete(f"{base}{mid}/").status_code == status.HTTP_204_NO_CONTENT
    issue.refresh_from_db()
    assert issue.milestone_id is None


def test_v1_sticky_owner_crud(db, create_user, workspace):
    WorkspaceMember.objects.get_or_create(workspace=workspace, member=create_user, defaults={"role": ADMIN})
    c = _client_for(create_user)
    base = f"/api/v1/workspaces/{workspace.slug}/stickies/"
    created = c.post(base, {"name": "便签1", "description_html": "<p>测试</p>"}, format="json")
    assert created.status_code == status.HTTP_201_CREATED
    sid = created.data["id"]
    assert len(c.get(base).data["results"]) == 1
    assert c.patch(f"{base}{sid}/", {"name": "便签2"}, format="json").data["name"] == "便签2"
    assert c.delete(f"{base}{sid}/").status_code == status.HTTP_204_NO_CONTENT
