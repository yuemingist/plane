# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from datetime import timedelta
from uuid import uuid4

import pytest
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from plane.db.models import (
    Issue,
    Notification,
    NotificationInboxPreference,
    Page,
    PageAccessFence,
    PageCollection,
    PageCollectionMember,
    Profile,
    Project,
    ProjectMember,
    ProjectPage,
    User,
    Workspace,
    WorkspaceMember,
)
from plane.utils.search_projection import sync_search_projection

pytestmark = [pytest.mark.contract, pytest.mark.django_db]


def _make_user(prefix, *, first_name="", last_name="", display_name=""):
    uid = uuid4().hex[:8]
    return User.objects.create(
        email=f"{prefix}-{uid}@plane.so",
        username=f"{prefix}_{uid}",
        first_name=first_name or prefix,
        last_name=last_name or "Tester",
        display_name=display_name or f"{prefix} {uid}",
    )


def _client_for(user):
    client = APIClient()
    client.force_authenticate(user=user)
    return client


def _default_view_url(slug):
    return f"/api/workspaces/{slug}/users/notifications/default-view/"


def _notifications_url(slug):
    return f"/api/workspaces/{slug}/users/notifications/"


def _create_issue_notice(
    workspace,
    project,
    issue,
    receiver,
    actor,
    *,
    title="Issue update",
    message_stripped="Issue update",
    sender="in_app:issue_activities:subscribed",
    data=None,
    read_at=None,
):
    return Notification.objects.create(
        workspace=workspace,
        project=project,
        receiver=receiver,
        triggered_by=actor,
        entity_name="issue",
        entity_identifier=issue.id,
        title=title,
        message_stripped=message_stripped,
        sender=sender,
        data=data or {"issue": {"id": str(issue.id), "name": issue.name}},
        read_at=read_at,
    )


def _create_page_notice(
    workspace,
    page,
    receiver,
    actor,
    *,
    title="Stale Snapshot Page Title",
    message_stripped="",
    kind="page.edited",
    data_extra=None,
):
    payload = {"kind": kind, "count": 1}
    if data_extra:
        payload.update(data_extra)
    return Notification.objects.create(
        workspace=workspace,
        project=None,
        receiver=receiver,
        triggered_by=actor,
        entity_name="page",
        entity_identifier=page.id,
        title=title,
        message_stripped=message_stripped,
        sender="page",
        data=payload,
    )


def test_default_view_crud_isolation_and_validation(workspace, create_user):
    other_ws = Workspace.objects.create(name="Other WS", slug=f"other-{uuid4().hex[:6]}", owner=create_user)
    WorkspaceMember.objects.get_or_create(workspace=workspace, member=create_user, defaults={"role": 20})
    WorkspaceMember.objects.get_or_create(workspace=other_ws, member=create_user, defaults={"role": 20})

    other_user = _make_user("other_member")
    ws_member_other = WorkspaceMember.objects.create(workspace=workspace, member=other_user, role=15)

    outsider = _make_user("outsider")

    # Unauthenticated -> 401
    anon = APIClient()
    assert anon.get(_default_view_url(workspace.slug)).status_code == status.HTTP_401_UNAUTHORIZED

    # Non-workspace member -> 403
    outsider_client = _client_for(outsider)
    assert outsider_client.get(_default_view_url(workspace.slug)).status_code == status.HTTP_403_FORBIDDEN
    assert (
        outsider_client.patch(_default_view_url(workspace.slug), {"default_tab": "mentions"}, format="json").status_code
        == status.HTTP_403_FORBIDDEN
    )

    # Initial GET returns system defaults without creating DB rows
    client_a = _client_for(create_user)
    init_resp = client_a.get(_default_view_url(workspace.slug))
    assert init_resp.status_code == status.HTTP_200_OK
    assert init_resp.data["default_tab"] == "all"
    assert init_resp.data["default_order_by"] == "-created_at"
    assert init_resp.data["is_default"] is True
    assert init_resp.data["default_filters"] == {
        "type": {"assigned": False, "created": False, "subscribed": False},
        "entity": "all",
        "snoozed": False,
        "archived": False,
        "read": False,
    }
    assert not NotificationInboxPreference.objects.filter(workspace=workspace, user=create_user).exists()

    # PATCH saves custom default view for (workspace, user)
    patch_resp = client_a.patch(
        _default_view_url(workspace.slug),
        {
            "default_tab": "mentions",
            "default_order_by": "unread",
            "default_filters": {
                "type": {"assigned": True, "created": False, "subscribed": True},
                "entity": "page",
                "read": True,
            },
        },
        format="json",
    )
    assert patch_resp.status_code == status.HTTP_200_OK
    assert patch_resp.data["default_tab"] == "mentions"
    assert patch_resp.data["default_order_by"] == "unread"
    assert patch_resp.data["default_filters"]["type"] == {"assigned": True, "created": False, "subscribed": True}
    assert patch_resp.data["default_filters"]["entity"] == "page"
    assert patch_resp.data["default_filters"]["read"] is True
    assert patch_resp.data["is_default"] is False

    # Other workspace for same user remains default
    other_ws_resp = client_a.get(_default_view_url(other_ws.slug))
    assert other_ws_resp.status_code == status.HTTP_200_OK
    assert other_ws_resp.data["default_tab"] == "all"
    assert other_ws_resp.data["is_default"] is True

    # Other user in same workspace remains default
    client_b = _client_for(other_user)
    other_user_resp = client_b.get(_default_view_url(workspace.slug))
    assert other_user_resp.status_code == status.HTTP_200_OK
    assert other_user_resp.data["default_tab"] == "all"
    assert other_user_resp.data["is_default"] is True

    # Invalid inputs and disallowed fields -> 400
    invalid_payloads = [
        {"default_tab": "mentioned"},
        {"default_tab": "unknown"},
        {"default_order_by": "unread_first"},
        {"default_order_by": "created_by__password"},
        {"default_filters": {"q": "secret"}},
        {"default_filters": {"cursor": "10:0:0"}},
        {"default_filters": {"entity": "bad_entity"}},
        {"default_filters": {"snoozed": "true"}},
        {"default_filters": {"type": {"unknown": True}}},
        {"user": str(other_user.id), "default_tab": "all"},
        {"workspace": str(other_ws.id), "default_tab": "all"},
    ]
    for bad_payload in invalid_payloads:
        bad_resp = client_a.patch(_default_view_url(workspace.slug), bad_payload, format="json")
        assert bad_resp.status_code == status.HTTP_400_BAD_REQUEST, bad_payload

    # DELETE resets preference back to system default, and subsequent PATCH works
    del_resp = client_a.delete(_default_view_url(workspace.slug))
    assert del_resp.status_code == status.HTTP_200_OK
    assert del_resp.data["default_tab"] == "all"
    assert del_resp.data["default_order_by"] == "-created_at"
    assert del_resp.data["is_default"] is True

    re_patch = client_a.patch(
        _default_view_url(workspace.slug),
        {"default_order_by": "created_at"},
        format="json",
    )
    assert re_patch.status_code == status.HTTP_200_OK
    assert re_patch.data["default_order_by"] == "created_at"

    reset_resp = client_a.post(_default_view_url(workspace.slug) + "reset/", {}, format="json")
    assert reset_resp.status_code == status.HTTP_200_OK
    assert reset_resp.data["is_default"] is True

    # issue-only entity filter preference is strictly persisted and returned
    issue_only_resp = client_a.patch(
        _default_view_url(workspace.slug),
        {"default_filters": {"entity": "issue"}},
        format="json",
    )
    assert issue_only_resp.status_code == status.HTTP_200_OK
    assert issue_only_resp.data["default_filters"]["entity"] == "issue"
    assert client_a.get(_default_view_url(workspace.slug)).data["default_filters"]["entity"] == "issue"

    # Deactivated workspace member loses access
    ws_member_other.is_active = False
    ws_member_other.save(update_fields=["is_active"])
    assert client_b.get(_default_view_url(workspace.slug)).status_code == status.HTTP_403_FORBIDDEN

    # Profile.notification_view_mode remains compatible
    Profile.objects.get_or_create(user=create_user)
    prof_resp = client_a.patch("/api/users/me/profile/", {"notification_view_mode": "compact"}, format="json")
    assert prof_resp.status_code == status.HTTP_200_OK
    assert prof_resp.data["notification_view_mode"] == "compact"


def test_notification_search_cjk_key_security_and_acl_revocation(workspace, create_user):
    project_a = Project.objects.create(name="Alpha", identifier="WEB", workspace=workspace)
    project_b = Project.objects.create(name="Beta", identifier="API", workspace=workspace)
    ProjectMember.objects.create(project=project_a, member=create_user, workspace=workspace, role=20)
    ProjectMember.objects.create(project=project_b, member=create_user, workspace=workspace, role=20)

    receiver = _make_user("inbox_search_user", display_name="Receiver")
    actor_cjk = _make_user("actor_zhang", first_name="张", last_name="三", display_name="张三工")
    WorkspaceMember.objects.create(workspace=workspace, member=receiver, role=15)
    pm_a = ProjectMember.objects.create(project=project_a, member=receiver, workspace=workspace, role=15)
    ProjectMember.objects.create(project=project_b, member=receiver, workspace=workspace, role=15)

    issue_cjk = Issue(project=project_a, workspace=workspace, name="年度调研-进度跟踪", sequence_id=12)
    issue_cjk.save(created_by_id=create_user.id)
    issue_other = Issue(project=project_a, workspace=workspace, name="Unrelated bug", sequence_id=99)
    issue_other.save(created_by_id=create_user.id)

    n_issue = _create_issue_notice(
        workspace,
        project_a,
        issue_cjk,
        receiver,
        actor_cjk,
        title="评论了工作项",
        message_stripped="请确认安全基线",
        data={
            "issue": {"id": str(issue_cjk.id), "name": "Legacy"},
            "secret_internal_token": "DO_NOT_SEARCH_ME",
        },
    )
    _create_issue_notice(
        workspace,
        project_a,
        issue_other,
        receiver,
        create_user,
        title="Other notice",
        message_stripped="Something else",
        data={"secret_internal_token": "DO_NOT_SEARCH_ME"},
    )

    PageAccessFence.objects.create(workspace=workspace, protocol_enabled=True, restricted_enabled=True)
    collection = PageCollection.objects.create(
        workspace=workspace, project=project_a, name="Wiki", position=0, visibility="restricted"
    )
    PageCollectionMember.objects.create(collection=collection, project_member=pm_a, role="viewer")
    page = Page.objects.create(
        workspace=workspace,
        collection=collection,
        owned_by=create_user,
        name="新版安全文档",
        position=0,
    )
    ProjectPage.objects.create(workspace=workspace, project=project_a, page=page)
    n_page = _create_page_notice(
        workspace,
        page,
        receiver,
        actor_cjk,
        title="已过期旧快照标题",
        message_stripped="",
        data_extra={"secret_page_blob": "HIDDEN_SNAPSHOT_BLOB"},
    )

    client = _client_for(receiver)
    url = _notifications_url(workspace.slug)

    # CJK substring and multi-term AND search (returns bounded paginated shape)
    resp_cjk = client.get(url, {"search": "调研"})
    assert resp_cjk.status_code == status.HTTP_200_OK
    assert [str(row["id"]) for row in resp_cjk.data["results"]] == [str(n_issue.id)]

    resp_multi = client.get(url, {"q": "调研 进度"})
    assert resp_multi.status_code == status.HTTP_200_OK
    assert [str(row["id"]) for row in resp_multi.data["results"]] == [str(n_issue.id)]

    # Case-insensitive Issue identifier-sequence search
    issue_cjk.refresh_from_db()
    issue_key_lower = f"web-{issue_cjk.sequence_id}".lower()
    resp_key = client.get(url, {"search": issue_key_lower})
    assert resp_key.status_code == status.HTTP_200_OK
    assert [str(row["id"]) for row in resp_key.data["results"]] == [str(n_issue.id)]

    # Triggered_by name search matches both issue and page notices
    resp_actor = client.get(url, {"search": "张三工"})
    assert resp_actor.status_code == status.HTTP_200_OK
    assert {str(row["id"]) for row in resp_actor.data["results"]} == {str(n_issue.id), str(n_page.id)}

    # Page matches live_page_title, NEVER old snapshot title or raw data blobs
    resp_live_page = client.get(url, {"search": "新版安全文档"})
    assert resp_live_page.status_code == status.HTTP_200_OK
    assert [str(row["id"]) for row in resp_live_page.data["results"]] == [str(n_page.id)]
    assert resp_live_page.data["results"][0]["title"] == "新版安全文档"

    resp_stale_page = client.get(url, {"search": "已过期旧快照标题"})
    assert resp_stale_page.status_code == status.HTTP_200_OK
    assert resp_stale_page.data["results"] == []

    resp_raw_data = client.get(url, {"search": "DO_NOT_SEARCH_ME"})
    assert resp_raw_data.status_code == status.HTTP_200_OK
    assert resp_raw_data.data["results"] == []

    resp_raw_page_data = client.get(url, {"search": "HIDDEN_SNAPSHOT_BLOB"})
    assert resp_raw_page_data.status_code == status.HTTP_200_OK
    assert resp_raw_page_data.data["results"] == []

    # Revoking page ACL and moving issue to another project immediately hides them from search & list
    PageCollectionMember.objects.filter(collection=collection, project_member=pm_a).delete()
    assert client.get(url, {"search": "新版安全文档"}).data["results"] == []

    Issue.objects.filter(pk=issue_cjk.pk).update(project=project_b)
    assert client.get(url, {"search": issue_key_lower}).data["results"] == []
    assert client.get(url, {"search": "调研"}).data["results"] == []

    # Legacy unpaginated client compatibility when no new params or cursor are passed
    legacy_resp = client.get(url)
    assert legacy_resp.status_code == status.HTTP_200_OK
    assert isinstance(legacy_resp.data, list)


def test_notification_search_rejects_raw_snapshot_fields_hidden_text_urls_and_stale_projections(
    workspace, create_user
):
    project = Project.objects.create(name="SecProj", identifier="SEC", workspace=workspace)
    ProjectMember.objects.create(project=project, member=create_user, workspace=workspace, role=20)
    receiver = _make_user("sec_receiver", display_name="Sec Receiver")
    actor = _make_user("sec_actor", display_name="安全触发人")
    WorkspaceMember.objects.create(workspace=workspace, member=receiver, role=15)
    pm = ProjectMember.objects.create(project=project, member=receiver, workspace=workspace, role=15)

    issue_html = (
        '<p>工作项安全正文</p>'
        '<span style="display:none">CSS_HIDDEN_ISSUE_SECRET</span>'
        '<div hidden>ATTR_HIDDEN_ISSUE_SECRET</div>'
        '<p>https://bare-issue.example.com/private?token=123</p>'
    )
    issue = Issue(
        project=project,
        workspace=workspace,
        name="可信工作项标题",
        description_html=issue_html,
    )
    issue.save(created_by_id=create_user.id)
    sync_search_projection(issue, trusted=True)

    # Put hidden text & bare URLs directly in historical Notification.title and Notification.message_stripped
    n_issue = _create_issue_notice(
        workspace,
        project,
        issue,
        receiver,
        actor,
        title="LEGACY_RAW_TITLE https://raw-title.example.com/secret?k=1",
        message_stripped="LEGACY_RAW_STRIPPED https://raw-stripped.example.com/secret?k=2",
        sender="in_app:issue_activities:assigned",
    )

    PageAccessFence.objects.create(workspace=workspace, protocol_enabled=True, restricted_enabled=True)
    collection = PageCollection.objects.create(
        workspace=workspace, project=project, name="SecWiki", position=0, visibility="restricted"
    )
    PageCollectionMember.objects.create(collection=collection, project_member=pm, role="viewer")
    page_html = (
        '<p>页面安全正文</p>'
        '<span style="visibility:hidden">CSS_HIDDEN_PAGE_SECRET</span>'
        '<p>https://bare-page.example.com/internal</p>'
    )
    page = Page.objects.create(
        workspace=workspace,
        collection=collection,
        owned_by=create_user,
        name="可信页面标题",
        description_html=page_html,
        position=0,
    )
    ProjectPage.objects.create(workspace=workspace, project=project, page=page)
    sync_search_projection(page, trusted=True)

    n_page = _create_page_notice(
        workspace,
        page,
        receiver,
        actor,
        title="LEGACY_PAGE_TITLE https://page-title.example.com/secret",
        message_stripped="LEGACY_PAGE_STRIPPED https://page-stripped.example.com/secret",
    )

    client = _client_for(receiver)
    url = _notifications_url(workspace.slug)

    # Trusted projections & live entity titles match cleanly
    assert [str(r["id"]) for r in client.get(url, {"search": "工作项安全正文"}).data["results"]] == [str(n_issue.id)]
    assert [str(r["id"]) for r in client.get(url, {"search": "页面安全正文"}).data["results"]] == [str(n_page.id)]
    assert [str(r["id"]) for r in client.get(url, {"search": "可信工作项标题"}).data["results"]] == [str(n_issue.id)]
    assert [str(r["id"]) for r in client.get(url, {"search": "可信页面标题"}).data["results"]] == [str(n_page.id)]

    # Historical raw Notification.title / Notification.message_stripped / hidden CSS / bare URLs MUST NOT match
    for forbidden in (
        "LEGACY_RAW_TITLE",
        "LEGACY_RAW_STRIPPED",
        "raw-title.example.com",
        "raw-stripped.example.com",
        "CSS_HIDDEN_ISSUE_SECRET",
        "ATTR_HIDDEN_ISSUE_SECRET",
        "bare-issue.example.com",
        "LEGACY_PAGE_TITLE",
        "LEGACY_PAGE_STRIPPED",
        "page-title.example.com",
        "page-stripped.example.com",
        "CSS_HIDDEN_PAGE_SECRET",
        "bare-page.example.com",
    ):
        assert client.get(url, {"search": forbidden}).data["results"] == [], f"Unexpected hit for {forbidden}"

    # Stale projection (description_html modified without re-projecting) fails closed for body text
    Issue.objects.filter(pk=issue.pk).update(description_html="<p>改后未重新投射正文</p>")
    assert client.get(url, {"search": "工作项安全正文"}).data["results"] == []
    assert client.get(url, {"search": "改后未重新投射正文"}).data["results"] == []
    # Live title remains searchable
    assert [str(r["id"]) for r in client.get(url, {"search": "可信工作项标题"}).data["results"]] == [str(n_issue.id)]

    # Untrusted page projection (trusted=False -> safe_text == "") fails closed for body text
    sync_search_projection(page, trusted=False)
    assert client.get(url, {"search": "页面安全正文"}).data["results"] == []


def test_notification_ordering_pagination_and_mark_all_read(workspace, create_user):
    project = Project.objects.create(name="SortProj", identifier="SRT", workspace=workspace)
    ProjectMember.objects.create(project=project, member=create_user, workspace=workspace, role=20)
    receiver = _make_user("sort_user")
    WorkspaceMember.objects.create(workspace=workspace, member=receiver, role=15)
    ProjectMember.objects.create(project=project, member=receiver, workspace=workspace, role=15)

    issue = Issue(project=project, workspace=workspace, name="Sort target")
    issue.save(created_by_id=create_user.id)

    now = timezone.now()
    n1 = _create_issue_notice(
        workspace, project, issue, receiver, create_user, title="First", read_at=now - timedelta(minutes=1)
    )
    n2 = _create_issue_notice(workspace, project, issue, receiver, create_user, title="Second unread", read_at=None)
    n3 = _create_issue_notice(
        workspace, project, issue, receiver, create_user, title="Third", read_at=now - timedelta(minutes=2)
    )
    n_mention = _create_issue_notice(
        workspace,
        project,
        issue,
        receiver,
        create_user,
        title="Mentioned notice",
        sender="in_app:issue_activities:mentioned",
        read_at=None,
    )

    Notification.objects.filter(pk=n1.pk).update(
        created_at=now - timedelta(hours=3), updated_at=now - timedelta(minutes=5)
    )
    Notification.objects.filter(pk=n2.pk).update(
        created_at=now - timedelta(hours=2), updated_at=now - timedelta(hours=2)
    )
    Notification.objects.filter(pk=n3.pk).update(
        created_at=now - timedelta(hours=1), updated_at=now - timedelta(minutes=1)
    )

    client = _client_for(receiver)
    url = _notifications_url(workspace.slug)

    # 1. -created_at (newest first)
    desc_resp = client.get(url, {"order_by": "-created_at"})
    assert desc_resp.status_code == status.HTTP_200_OK
    assert [str(r["id"]) for r in desc_resp.data["results"]] == [str(n3.id), str(n2.id), str(n1.id)]

    # 2. created_at (oldest first)
    asc_resp = client.get(url, {"order_by": "created_at"})
    assert asc_resp.status_code == status.HTTP_200_OK
    assert [str(r["id"]) for r in asc_resp.data["results"]] == [str(n1.id), str(n2.id), str(n3.id)]

    # 3. -updated_at (recently updated first: n3, n1, n2)
    upd_resp = client.get(url, {"order_by": "-updated_at"})
    assert upd_resp.status_code == status.HTTP_200_OK
    assert [str(r["id"]) for r in upd_resp.data["results"]] == [str(n3.id), str(n1.id), str(n2.id)]

    # 4. unread (unread first, then -created_at: n2 first, then n3, n1)
    unread_resp = client.get(url, {"order_by": "unread"})
    assert unread_resp.status_code == status.HTTP_200_OK
    assert [str(r["id"]) for r in unread_resp.data["results"]] == [str(n2.id), str(n3.id), str(n1.id)]

    # Cursor pagination works with new ordering without duplicates
    page1 = client.get(url, {"order_by": "created_at", "per_page": 2, "cursor": "2:0:0"})
    assert page1.status_code == status.HTTP_200_OK
    assert [str(r["id"]) for r in page1.data["results"]] == [str(n1.id), str(n2.id)]
    assert page1.data["next_page_results"] is True

    page2 = client.get(url, {"order_by": "created_at", "per_page": 2, "cursor": page1.data["next_cursor"]})
    assert page2.status_code == status.HTTP_200_OK
    assert [str(r["id"]) for r in page2.data["results"]] == [str(n3.id)]
    assert page2.data["next_page_results"] is False

    # Invalid order_by, search > 200 chars, invalid per_page/cursor -> 400
    for bad_params in (
        {"order_by": "created_by__password"},
        {"order_by": "unread_first"},
        {"order_by": "--created_at"},
        {"search": "x" * 201},
        {"order_by": "-created_at", "per_page": 999},
        {"order_by": "-created_at", "cursor": "bad-cursor"},
    ):
        assert client.get(url, bad_params).status_code == status.HTTP_400_BAD_REQUEST, bad_params

    # mark-all-read scoped to mentioned=False leaves mention notification unread
    mark_resp = client.post(url + "mark-all-read/", {"mentioned": False}, format="json")
    assert mark_resp.status_code == status.HTTP_200_OK
    counts = client.get(url + "unread/").data
    assert counts["total_unread_notifications_count"] == 0
    assert counts["mention_unread_notifications_count"] == 1
    n_mention.refresh_from_db()
    assert n_mention.read_at is None
