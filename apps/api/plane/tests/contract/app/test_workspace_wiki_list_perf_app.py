# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from datetime import timedelta
from uuid import UUID, uuid4

import pytest
from django.utils import timezone
from rest_framework.test import APIClient

from plane.db.models import (
    LiveNodeRegistration,
    Page,
    PageAccessAck,
    PageAccessChange,
    PageAccessFence,
    PageCollection,
    PageCollectionMember,
    PageShareMember,
    Project,
    ProjectMember,
    ProjectPage,
    User,
    WikiPageLabel,
    WikiPageLabelAssignment,
    Workspace,
    WorkspaceMember,
)
from plane.utils.page_access_fence import finalize_change
from plane.utils.page_policy import accessible_pages

pytestmark = [pytest.mark.contract, pytest.mark.django_db]


def login(user):
    client = APIClient()
    client.force_login(user)
    return client


def fixture_user():
    return User.objects.create(username=uuid4().hex, email=f"{uuid4().hex}@example.invalid", is_active=True)


def link(page, project):
    return ProjectPage.objects.create(page=page, project=project, workspace_id=project.workspace_id)


def make_page(project, owner, name, *, collection=None, **kwargs):
    page = Page.objects.create(
        workspace_id=project.workspace_id,
        owned_by=owner,
        name=name,
        collection=collection,
        position=0 if collection else None,
        **kwargs,
    )
    link(page, project)
    return page


def member(project, user, role):
    return ProjectMember.objects.create(project=project, workspace_id=project.workspace_id, member=user, role=role)


@pytest.fixture
def wiki(workspace, create_user, settings):
    settings.PAGE_LIVE_INTERNAL_SECRET = "unit-test-wiki-list-fence-key"
    settings.PAGE_LIVE_DEPLOYMENT = "wiki-list-perf-contract"
    fence = PageAccessFence.objects.create(workspace=workspace, protocol_enabled=True, restricted_enabled=True)
    p = Project.objects.create(workspace=workspace, name="Main Wiki", identifier="WIKI")
    member(p, create_user, 20)
    reader = fixture_user()
    WorkspaceMember.objects.create(workspace=workspace, member=reader, role=15)
    reader_member = member(p, reader, 15)
    url = f"/api/workspaces/{workspace.slug}/wiki/pages/"
    return workspace, p, create_user, reader, reader_member, url, fence


def test_wiki_list_keyset_paginates_after_acl_keyword_and_labels_with_eight_queries(
    wiki, django_assert_max_num_queries
):
    workspace, project, admin, reader, _, url, _ = wiki
    client = login(reader)
    visible = [Page(workspace=workspace, owned_by=admin, name=f"Same keyword public {i}") for i in range(105)]
    denied = [
        Page(workspace=workspace, owned_by=admin, name=f"Same keyword denied {i}", access=Page.PRIVATE_ACCESS)
        for i in range(60)
    ]
    Page.objects.bulk_create([*visible, *denied])
    ProjectPage.objects.bulk_create(
        [ProjectPage(workspace=workspace, project=project, page=page) for page in [*visible, *denied]]
    )
    now = timezone.now()
    Page.objects.filter(pk__in=[page.pk for page in visible]).update(updated_at=now - timedelta(seconds=1))
    Page.objects.filter(pk__in=[page.pk for page in denied]).update(updated_at=now)
    ordered = sorted([page.pk for page in visible], reverse=True)

    for filters in ({}, {"q": "sAME keyWORD"}):
        cursor = None
        for i in (0, 50, 100):
            params = {**filters, **({"cursor": cursor} if cursor else {})}
            # Count actual Django session authentication and endpoint SQL on the primary.
            with django_assert_max_num_queries(8, using="default"):
                response = client.get(url, params)
            assert response.status_code == 200, response.data
            assert response.headers["Cache-Control"] == "private, no-store"
            assert [page["id"] for page in response.data["results"]] == ordered[i : i + 50]
            cursor = response.data["next_cursor"]
            assert bool(cursor) == (i != 100)

    tag_a = WikiPageLabel.objects.create(workspace=workspace, name="A", normalized_name="a", color="#FF0000")
    tag_b = WikiPageLabel.objects.create(workspace=workspace, name="B", normalized_name="b", color="#00FF00")
    for pg, lab in ((visible[0], tag_a), (visible[1], tag_b), (denied[0], tag_a)):
        WikiPageLabelAssignment.objects.create(page=pg, label=lab)
    response = client.get(url, {"label_id": [str(tag_a.pk), str(tag_b.pk)], "q": "keyword"})
    assert response.status_code == 200, response.data
    assert {row["id"]: row["label_ids"] for row in response.data["results"]} == {
        visible[0].pk: [tag_a.pk],
        visible[1].pk: [tag_b.pk],
    }
    assert response.data["next_cursor"] is None
    assert client.get(url, {"label_id": str(uuid4())}).data == {"results": [], "next_cursor": None}
    first = client.get(url).data["next_cursor"]
    assert client.get(url, {"cursor": first, "q": "keyword"}).status_code == 409
    assert login(admin).get(url, {"cursor": first}).status_code == 409


def test_workspace_wiki_projection_preserves_acl_bridge_parent_roles_and_private_views(wiki):
    workspace, p, admin, reader, reader_member, url, _ = wiki
    guest_bridge = Project.objects.create(
        id=UUID(int=1), workspace=workspace, name="Guest bridge", identifier="GB", guest_view_all_features=True
    )
    member(guest_bridge, reader, 5)
    member(guest_bridge, admin, 20)
    visible_parent = make_page(guest_bridge, admin, "Parent only in Guest bridge")
    multi = make_page(p, admin, "Multiple legacy bridges", parent=visible_parent)
    link(multi, guest_bridge)
    private = make_page(p, reader, "Own private", access=Page.PRIVATE_ACCESS)
    blocked_private = make_page(p, admin, "Other private", access=Page.PRIVATE_ACCESS)
    shared = make_page(p, admin, "Members viewer", sharing_mode="members")
    PageShareMember.objects.create(page=shared, project_member=reader_member, role="viewer")
    no_share = make_page(p, admin, "Members not shared", sharing_mode="members")
    shared_col = PageCollection.objects.create(
        workspace=workspace, project=p, name="Scoped", position=0, visibility="restricted"
    )
    PageCollectionMember.objects.create(collection=shared_col, project_member=reader_member, role="editor")
    restricted = make_page(p, admin, "Restricted editor", collection=shared_col)
    denied_col = PageCollection.objects.create(
        workspace=workspace, project=p, name="Hidden", position=1, visibility="restricted"
    )
    hidden = make_page(p, reader, "Restricted owner without grant", collection=denied_col)
    malformed = make_page(p, admin, "Scoped page with bad second bridge", collection=shared_col)
    link(malformed, guest_bridge)
    archive = make_page(p, admin, "Archived page", archived_at=timezone.localdate())
    soft_deleted = make_page(p, admin, "Soft deleted")
    soft_deleted.delete()
    inactive = Project.objects.create(
        workspace=workspace, name="Archived bridge", identifier="AB", archived_at=timezone.now()
    )
    member(inactive, reader, 15)
    inactive_page = make_page(inactive, admin, "From archived project")
    other_ws = Workspace.objects.create(owner=admin, slug="wiki-perf-other", name="Other workspace")
    other_project = Project.objects.create(workspace=other_ws, name="Foreign", identifier="FRGN")
    foreign_page = make_page(other_project, admin, "Other workspace")
    link(foreign_page, p)  # deliberately malformed cross-domain ProjectPage

    client = login(reader)

    def rows(**params):
        response = client.get(url, params)
        assert response.status_code == 200, response.data
        return {row["id"]: row for row in response.data["results"]}

    got = rows()
    assert set(got) == {visible_parent.pk, multi.pk, private.pk, shared.pk, restricted.pk}
    assert set(got) == set(
        accessible_pages(reader, workspace_id=workspace.pk)
        .filter(archived_at__isnull=True)
        .values_list("id", flat=True)
    )
    assert (
        not {
            blocked_private.pk,
            no_share.pk,
            hidden.pk,
            malformed.pk,
            soft_deleted.pk,
            inactive_page.pk,
            foreign_page.pk,
        }
        & got.keys()
    )
    assert got[multi.pk]["project_id"] == p.pk and got[multi.pk]["parent_id"] is None
    assert got[multi.pk]["capabilities"]["can_edit"] is True
    guest_view = rows(project_id=str(guest_bridge.pk))[multi.pk]
    assert guest_view["project_id"] == guest_bridge.pk and guest_view["parent_id"] == visible_parent.pk
    assert not any(guest_view["capabilities"][cap] for cap in ("can_edit", "can_export", "can_share"))
    assert got[shared.pk]["capabilities"]["can_edit"] is False
    assert got[restricted.pk]["capabilities"]["can_edit"] is True
    assert got[private.pk]["capabilities"]["can_edit"] is True
    assert rows(view="private").keys() == {private.pk}
    assert rows(view="shared").keys() == {shared.pk, restricted.pk}
    assert rows(view="archived").keys() == {archive.pk}
    assert not rows(collection_id=str(denied_col.pk))
    assert not rows(project_id=str(other_project.pk))
    allowed_admin = login(admin).get(url, {"collection_id": str(denied_col.pk)})
    assert [row["id"] for row in allowed_admin.data["results"]] == [hidden.pk]

    # Workspace-role Guest cannot use a stale Member bridge after downgrade; their valid Guest bridge still works.
    WorkspaceMember.objects.filter(workspace=workspace, member=reader).update(role=5)
    assert rows().keys() == {visible_parent.pk, multi.pk}
    Project.objects.filter(pk=guest_bridge.pk).update(guest_view_all_features=False)
    own_guest_page = make_page(guest_bridge, reader, "Own Guest page", access=Page.PRIVATE_ACCESS)
    got = rows()
    assert got.keys() == {own_guest_page.pk} and got[own_guest_page.pk]["capabilities"]["can_edit"] is False


def test_wiki_list_fence_and_grants_do_not_revive_after_reinvite(wiki, settings, django_assert_num_queries):
    workspace, p, admin, reader, reader_member, url, fence = wiki
    col = PageCollection.objects.create(
        workspace=workspace, project=p, name="Restricted", position=0, visibility="restricted"
    )
    page = make_page(p, admin, "Confidential grant", collection=col)
    PageCollectionMember.objects.create(collection=col, project_member=reader_member, role="viewer")
    node = LiveNodeRegistration.objects.create(boot_id=uuid4(), deployment=settings.PAGE_LIVE_DEPLOYMENT)
    client = login(reader)
    cursor_pages = Page.objects.bulk_create(
        [Page(workspace=workspace, owned_by=admin, name=f"Cursor sample {i}") for i in range(51)]
    )
    ProjectPage.objects.bulk_create([ProjectPage(workspace=workspace, project=p, page=pg) for pg in cursor_pages])
    params = {"q": "Confidential grant"}
    cursor = client.get(url, {"q": "Cursor sample"}).data["next_cursor"]
    assert cursor
    assert [row["id"] for row in client.get(url, params).data["results"]] == [page.pk]
    admin_client = login(admin)
    release = admin_client.delete(
        f"/api/workspaces/{workspace.slug}/projects/{p.pk}/wiki/collections/{col.pk}/members/{reader_member.pk}/"
    )
    assert release.status_code == 202, release.data
    assert release.headers["Retry-After"] == "1"  # Existing operation polling advice.

    wiki_root = url.removesuffix("pages/")
    reads = [url, f"{wiki_root}collections/", f"{wiki_root}page-labels/"]
    outsider = login(fixture_user())
    anonymous = APIClient()
    for endpoint in reads:
        # Two session/user lookups and two fence/member lookups; no extra query for the header.
        with django_assert_num_queries(4, using="default"):
            pending = client.get(endpoint)
        assert pending.status_code == 503
        assert pending.json() == {"code": "page_acl_pending"}
        assert pending.headers["Retry-After"] == "1"
        with django_assert_num_queries(4, using="default"):
            pending_head = client.head(endpoint)
        assert pending_head.status_code == 503 and pending_head.content == b""
        assert pending_head.headers["Retry-After"] == "1"
        for requester, status in ((anonymous, 401), (outsider, 404)):
            denied = requester.get(endpoint)
            assert denied.status_code == status
            assert "Retry-After" not in denied.headers

    write = admin_client.post(f"{wiki_root}page-labels/", {"name": "Pending label", "color": "#00FF00"})
    ticket = admin_client.post(f"/api/workspaces/{workspace.slug}/pages/{page.pk}/live-token/", {}, format="json")
    for response in (write, ticket):
        assert response.status_code == 503 and response.json() == {"code": "page_acl_pending"}
        assert "Retry-After" not in response.headers
    op = PageAccessChange.objects.get(pk=release.data["operation_id"])
    PageAccessAck.objects.create(operation=op, node=node, closed_count=0)
    finalize_change(op.pk)
    for endpoint in reads:
        for method in (client.get, client.head):
            recovered = method(endpoint)
            assert recovered.status_code == 200
            assert "Retry-After" not in recovered.headers
    assert client.get(url, params).data == {"results": [], "next_cursor": None}
    stale = client.get(url, {"q": "Cursor sample", "cursor": cursor})
    assert stale.status_code == 409 and stale.data["code"] == "wiki_tree_changed"

    # A separate grant still tied to an old enrollment is never effective for a new membership ID.
    PageCollectionMember.objects.create(collection=col, project_member=reader_member, role="editor")
    ProjectMember.objects.filter(pk=reader_member.pk).update(is_active=False, deleted_at=timezone.now())
    ProjectMember.objects.bulk_create([ProjectMember(workspace=workspace, project=p, member=reader, role=15)])
    assert client.get(url, params).data == {"results": [], "next_cursor": None}
    fence.refresh_from_db()
    assert fence.pending_operation is None
