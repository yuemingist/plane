# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Contract tests for S5 v1 APIs: Search, Saved Views, Space snapshot W16, strict-2.6-safe Page/Wiki reads & W06 templates, Notifications & Reminders."""

from uuid import uuid4

import pytest
from rest_framework import status

from plane.db.models import (
    APIToken,
    Notification,
    Page,
    PageAccessFence,
    Project,
    ProjectMember,
    ProjectPage,
    State,
    User,
    UserNotificationPreference,
    WorkspaceMember,
)

ADMIN, MEMBER, GUEST = 20, 15, 5
pytestmark = pytest.mark.contract


def _client(user):
    from rest_framework.test import APIClient

    token = APIToken.objects.create(user=user, label="s5-test")
    c = APIClient()
    c.credentials(HTTP_X_API_KEY=token.token)
    return c


def _setup(create_user, workspace, ident="S5A"):
    project = Project.objects.create(name=f"Proj-{ident}", identifier=ident, workspace=workspace, created_by=create_user)
    WorkspaceMember.objects.get_or_create(workspace=workspace, member=create_user, defaults={"role": ADMIN})
    ProjectMember.objects.create(project=project, member=create_user, workspace=workspace, role=ADMIN, is_active=True)
    todo = State.objects.create(name="Todo", project=project, workspace=workspace, group="unstarted", default=True)
    return project, todo


def test_s5_1_search_views_and_published_snapshot(db, create_user, workspace):
    project, todo = _setup(create_user, workspace, "S51")
    uid = uuid4().hex[:6]
    m2 = User.objects.create(email=f"m-{uid}@plane.so", username=f"m_{uid}")
    m2.set_password("pw")
    m2.save()
    WorkspaceMember.objects.create(workspace=workspace, member=m2, role=MEMBER)
    ProjectMember.objects.create(project=project, member=m2, workspace=workspace, role=MEMBER, is_active=True)

    c = _client(create_user)
    wbase = f"/api/v1/workspaces/{workspace.slug}"
    pbase = f"{wbase}/projects/{project.id}"

    wi = c.post(f"{pbase}/work-items/", {"name": "S5SearchableAuthBug", "state": str(todo.id)}, format="json")
    assert wi.status_code == status.HTTP_201_CREATED

    # Q02 Global search / project issue search / advanced search
    gs = c.get(f"{wbase}/search/?search=S5SearchableAuthBug")
    assert gs.status_code == status.HTTP_200_OK

    # Saved View CRUD + Members share + Publish snapshot W16 + Anonymous public snapshot
    v = c.post(f"{pbase}/views/", {"name": "S5 Open Bugs", "access": 1, "filters": {}}, format="json")
    assert v.status_code == status.HTTP_201_CREATED
    vid = v.data["id"]

    # Private view cannot publish; set access=1 (PROJECT) and share member m2
    sh = c.put(f"{pbase}/views/{vid}/members/", {"member_ids": [str(m2.id)]}, format="json")
    assert sh.status_code == status.HTTP_200_OK

    pub = c.post(f"{pbase}/views/{vid}/publish/", {}, format="json")
    assert pub.status_code in (status.HTTP_200_OK, status.HTTP_201_CREATED)
    anchor = pub.data["anchor"]

    from rest_framework.test import APIClient

    anon = APIClient()
    meta = anon.get(f"/api/v1/public/anchor/{anchor}/view/meta/")
    assert meta.status_code == status.HTTP_200_OK
    assert meta.data["read_only"] is True
    snap_items = anon.get(f"/api/v1/public/anchor/{anchor}/view/issues/")
    assert snap_items.status_code == status.HTTP_200_OK

    # Workspace view CRUD
    wv = c.post(f"{wbase}/views/", {"name": "WS S5 View", "filters": {}}, format="json")
    assert wv.status_code in (status.HTTP_200_OK, status.HTTP_201_CREATED)
    assert len(c.get(f"{wbase}/views/").data) >= 1


def test_s5_2_strict_26_page_metadata_and_w06_templates(db, create_user, workspace):
    project, _ = _setup(create_user, workspace, "S52")
    uid = uuid4().hex[:6]
    outsider = User.objects.create(email=f"out-{uid}@plane.so", username=f"out_{uid}")
    outsider.set_password("pw")
    outsider.save()
    WorkspaceMember.objects.create(workspace=workspace, member=outsider, role=MEMBER)
    ProjectMember.objects.create(project=project, member=outsider, workspace=workspace, role=MEMBER, is_active=True)

    # Create a public page and a private page by owner; check outsider only sees public metadata and writes to pages/ are blocked (405)
    pub_page = Page.objects.create(workspace=workspace, name="Public Doc", owned_by=create_user, access=0)
    priv_page = Page.objects.create(workspace=workspace, name="Private Doc", owned_by=create_user, access=1)
    ProjectPage.objects.create(workspace=workspace, project=project, page=pub_page)
    ProjectPage.objects.create(workspace=workspace, project=project, page=priv_page)

    oc = _client(outsider)
    c = _client(create_user)
    wbase = f"/api/v1/workspaces/{workspace.slug}"
    pbase = f"{wbase}/projects/{project.id}"

    # Read metadata allowed; outsider does not see owner's private page; direct POST write blocked (405) by 2.6 gate
    listed = oc.get(f"{pbase}/pages/")
    assert listed.status_code == status.HTTP_200_OK
    listed_ids = {str(p["id"]) for p in (listed.data["results"] if isinstance(listed.data, dict) else listed.data)}
    assert str(pub_page.id) in listed_ids
    assert str(priv_page.id) not in listed_ids
    assert c.post(f"{pbase}/pages/", {"name": "Blocked"}, format="json").status_code == status.HTTP_405_METHOD_NOT_ALLOWED

    # Wiki collections & tree read-only
    assert c.get(f"{pbase}/wiki/tree/").status_code == status.HTTP_200_OK
    assert c.get(f"{pbase}/wiki/collections/").status_code == status.HTTP_200_OK

    # W06 PageTemplate create & instantiate (respects 2.6 schema_v2_write_enabled=False -> v1 page)
    tpl = c.post(
        f"{pbase}/page-templates/",
        {"name": "Incident SOP", "page_title": "Postmortem", "description_html": "<p>Summary</p>"},
        format="json",
    )
    assert tpl.status_code == status.HTTP_201_CREATED
    inst = c.post(f"{pbase}/page-templates/{tpl.data['id']}/instantiate/", {"project_id": str(project.id)}, format="json")
    assert inst.status_code in (status.HTTP_200_OK, status.HTTP_201_CREATED)
    fence = PageAccessFence.objects.filter(workspace=workspace).first()
    if fence is None or not fence.schema_v2_write_enabled:
        created_page = Page.objects.get(pk=inst.data["id"])
        assert created_page.content_schema_version in (None, 1)

    # W06 Workspace ProjectTemplate create & instantiate
    ptpl = c.post(
        f"{wbase}/project-templates/",
        {
            "name": "Scrum Base",
            "default_project_name": "Sprint App",
            "states_config": [{"name": "Todo", "group": "unstarted", "default": True}],
        },
        format="json",
    )
    assert ptpl.status_code == status.HTTP_201_CREATED
    new_proj = c.post(
        f"{wbase}/project-templates/{ptpl.data['id']}/instantiate/",
        {"name": "Instantiated Proj", "identifier": f"T{uid[:4].upper()}"},
        format="json",
    )
    assert new_proj.status_code == status.HTTP_201_CREATED


def test_s5_3_notifications_preferences_and_reminders(db, create_user, workspace):
    from plane.db.models import Issue, Profile

    Profile.objects.get_or_create(user=create_user)

    project, todo = _setup(create_user, workspace, "S53")
    issue = Issue(name="S5 Reminder Target", workspace=workspace, project=project, state=todo)
    issue.save(created_by_id=create_user.id)
    UserNotificationPreference.objects.get_or_create(user=create_user)
    notif = Notification.objects.create(
        workspace=workspace,
        project=project,
        receiver=create_user,
        triggered_by=create_user,
        title="Due soon",
        sender="due_soon",
        entity_name="issue",
        entity_identifier=issue.id,
        data={"issue": {"name": "S5 Reminder Target"}},
    )

    c = _client(create_user)
    wbase = f"/api/v1/workspaces/{workspace.slug}"
    pbase = f"{wbase}/projects/{project.id}"

    assert c.get(f"{wbase}/users/notifications/unread/").data["total_unread_notifications_count"] >= 1
    assert c.post(f"{wbase}/users/notifications/{notif.id}/read/", {}, format="json").status_code == status.HTTP_200_OK
    assert c.post(f"{wbase}/users/notifications/default-view/reset/", {}, format="json").status_code == status.HTTP_200_OK

    pref = c.patch("/api/v1/users/me/notification-preferences/", {"email_notification": False}, format="json")
    assert pref.status_code == status.HTTP_200_OK
    assert c.get("/api/v1/users/me/settings/").status_code == status.HTTP_200_OK

    rem = c.patch(
        f"{pbase}/due-date-reminder-settings/",
        {"enabled": True, "lead_days": 3, "in_app_enabled": True, "email_enabled": False},
        format="json",
    )
    assert rem.status_code == status.HTTP_200_OK
    assert rem.data["lead_days"] == 3
