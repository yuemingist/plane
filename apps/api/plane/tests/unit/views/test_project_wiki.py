# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

import pytest
from django.db import IntegrityError, close_old_connections, connections, transaction
from django.urls import reverse
from rest_framework.test import APIClient

from plane.db.models import FileAsset, Page, PageCollection, PageVersion, Project, ProjectMember, ProjectPage, User

pytestmark = [pytest.mark.unit, pytest.mark.django_db]


@pytest.fixture
def project(workspace, create_user):
    project = Project.objects.create(workspace=workspace, name="Docs", identifier="DOC", guest_view_all_features=False)
    ProjectMember.objects.create(workspace=workspace, project=project, member=create_user, role=20)
    return project


def endpoint(project, name, **kwargs):
    return reverse(name, kwargs={"slug": project.workspace.slug, "project_id": project.pk, **kwargs})


def collection(client, project, name="Manual"):
    response = client.post(
        endpoint(project, "wiki-collections"), {"name": name, "visibility": "project"}, format="json"
    )
    assert response.status_code == 201, response.data
    return response.json()


def tree(client, project, collection_id=None, **params):
    if collection_id:
        params["collection_id"] = collection_id
    return client.get(endpoint(project, "wiki-tree"), params)


def page(client, project, collection_id, name, parent_id=None):
    response = client.post(
        endpoint(project, "wiki-pages"),
        {"name": name, "collection_id": collection_id, "parent_id": parent_id},
        format="json",
    )
    assert response.status_code == 201, response.data
    return response.json()


def move(client, project, node, *, collection_id, parent_id=None, before_id=None):
    return client.post(
        endpoint(project, "wiki-page-move", page_id=node["id"]),
        {
            "from": {"collection_id": node["collection_id"], "parent_id": node["parent_id"]},
            "collection_id": collection_id,
            "parent_id": parent_id,
            "before_id": before_id,
        },
        format="json",
    )


def legacy_page(project, author, *, parent=None, access=Page.PUBLIC_ACCESS, **fields):
    page = Page.objects.create(workspace=project.workspace, owned_by=author, parent=parent, access=access, **fields)
    ProjectPage.objects.create(workspace=project.workspace, project=project, page=page)
    return page


def actor(project, role=None):
    user = User.objects.create(username="peer", email="peer@plane.so")
    if role:
        ProjectMember.objects.create(workspace=project.workspace, project=project, member=user, role=role)
    client = APIClient()
    client.force_authenticate(user=user)
    return client, user


def test_collection_crud_and_order(session_client, project):
    first, second = [collection(session_client, project, name) for name in ("One", "Two")]
    assert first["capabilities"] == {"can_edit": True, "can_manage": True}
    assert [item["position"] for item in (first, second)] == [0, 1]
    url = endpoint(project, "wiki-collection", collection_id=first["id"])
    assert session_client.get(url).json() == first
    assert session_client.patch(url, {"name": "Rename"}, format="json").json()["name"] == "Rename"
    assert session_client.patch(url, {"visibility": "project"}, format="json").status_code == 400
    assert (
        session_client.post(
            endpoint(project, "wiki-collections"), {"name": "Private", "visibility": "restricted"}, format="json"
        ).status_code
        == 400
    )
    assert (
        session_client.post(
            endpoint(project, "wiki-collections"), {"name": "Private", "collaborators": []}, format="json"
        ).status_code
        == 400
    )
    order = endpoint(project, "wiki-collection-order")
    assert session_client.put(order, {"collection_ids": [first["id"]]}, format="json").status_code == 409
    response = session_client.put(order, {"collection_ids": [second["id"], first["id"]]}, format="json")
    assert [item["id"] for item in response.json()] == [second["id"], first["id"]]
    assert session_client.delete(url).status_code == 204
    assert session_client.get(url).status_code == 404
    assert [item["id"] for item in session_client.get(endpoint(project, "wiki-collections")).json()] == [second["id"]]


def test_tree_and_subtree_move_are_atomic_and_keep_editor_deeplinks(session_client, project, monkeypatch):
    monkeypatch.setattr("plane.app.views.page.base.recent_visited_task.delay", lambda *a, **k: None)
    source, destination = [collection(session_client, project, name)["id"] for name in ("Source", "Destination")]
    root = page(session_client, project, source, "Root")
    child = page(session_client, project, source, "Child", root["id"])
    sibling = page(session_client, project, destination, "Destination sibling")
    assert tree(session_client, project, source).json()["nodes"] == [root, child]
    assert session_client.get(endpoint(project, "project-pages", page_id=child["id"])).json()["parent"] == root["id"]
    response = move(session_client, project, root, collection_id=destination, before_id=sibling["id"])
    assert response.status_code == 200, response.data
    assert tree(session_client, project, source).json()["nodes"] == []
    nodes = tree(session_client, project, destination).json()["nodes"]
    assert [node["id"] for node in nodes] == [root["id"], child["id"], sibling["id"]]
    assert [(node["parent_id"], node["position"]) for node in nodes] == [(None, 0), (root["id"], 0), (None, 1)]
    assert move(session_client, project, root, collection_id=destination).json()["code"] == "wiki_tree_changed"
    moved = move(session_client, project, nodes[0], collection_id=destination, before_id=None)
    assert moved.status_code == 200
    assert [node["id"] for node in tree(session_client, project, destination).json()["nodes"]] == [
        sibling["id"],
        root["id"],
        child["id"],
    ]
    assert Page.objects.filter(pk__in=[root["id"], child["id"]], collection_id=destination).count() == 2


def test_cycle_cross_collection_parent_and_old_mutators_denied(session_client, project):
    here, there = [collection(session_client, project, name)["id"] for name in ("Here", "There")]
    root = page(session_client, project, here, "Root")
    child = page(session_client, project, here, "Child", root["id"])
    assert move(session_client, project, root, collection_id=here, parent_id=child["id"]).json()["code"] == "wiki_cycle"
    assert move(session_client, project, root, collection_id=here, parent_id=root["id"]).json()["code"] == "wiki_cycle"
    assert (
        move(session_client, project, root, collection_id=there, parent_id=child["id"]).json()["code"]
        == "wiki_parent_scope"
    )
    legacy_url = endpoint(project, "project-pages", page_id=root["id"])
    assert session_client.patch(legacy_url, {"parent": child["id"]}, format="json").status_code == 409
    assert session_client.patch(legacy_url, {"access": Page.PRIVATE_ACCESS}, format="json").status_code == 409
    assert (
        session_client.post(
            endpoint(project, "project-pages"), {"name": "Old create", "parent": root["id"]}, format="json"
        ).status_code
        == 400
    )
    assert (
        session_client.post(endpoint(project, "page-duplicate", page_id=root["id"]), {}, format="json").status_code
        == 409
    )
    assert (
        session_client.post(
            endpoint(project, "project-page-archive-unarchive", page_id=root["id"]), {}, format="json"
        ).status_code
        == 409
    )
    assert tree(session_client, project, here).json()["nodes"] == [root, child]
    assert tree(session_client, project, there).json()["nodes"] == []


def test_leaf_archive_and_collection_delete_keeps_archived_pages(session_client, project):
    here = collection(session_client, project)["id"]
    root = page(session_client, project, here, "Root")
    assert (
        session_client.post(
            endpoint(project, "project-page-archive-unarchive", page_id=root["id"]), {}, format="json"
        ).status_code
        == 200
    )
    assert tree(session_client, project, here).json()["nodes"] == []
    response = session_client.delete(endpoint(project, "wiki-collection", collection_id=here))
    assert response.status_code == 409 and response.json()["code"] == "collection_not_empty"
    assert Page.objects.filter(pk=root["id"], archived_at__isnull=False).exists()
    assert session_client.delete(endpoint(project, "project-pages", page_id=root["id"])).status_code == 204
    assert session_client.delete(endpoint(project, "wiki-collection", collection_id=here)).status_code == 204


def test_member_can_move_only_in_same_collection_and_nonmember_is_denied(session_client, project):
    here, there = [collection(session_client, project, name)["id"] for name in ("Here", "There")]
    member, user = actor(project, 15)
    assert member.post(endpoint(project, "wiki-collections"), {"name": "For admins"}, format="json").status_code == 403
    first, second = [page(member, project, here, name) for name in ("First", "Second")]
    assert move(member, project, first, collection_id=there).status_code == 403
    assert move(member, project, first, collection_id=here, parent_id=second["id"]).status_code == 200
    ProjectMember.objects.filter(member=user, project=project).update(is_active=False)
    assert tree(member, project, here).status_code == 403


def test_unfiled_adoption_does_not_open_legacy_private_or_multi_project_pages(session_client, project, create_user):
    here = collection(session_client, project)["id"]
    other = Project.objects.create(workspace=project.workspace, name="Other", identifier="OTHER")
    shared = legacy_page(project, create_user, name="Shared")
    ProjectPage.objects.create(workspace=project.workspace, project=other, page=shared)
    root_with_child = legacy_page(project, create_user, name="Old root")
    legacy_page(project, create_user, parent=root_with_child, name="Old child")
    private = legacy_page(project, create_user, access=Page.PRIVATE_ACCESS, name="Manual draft")
    candidates = tree(session_client, project).json()["nodes"]
    assert [node["id"] for node in candidates] == [str(private.pk)]
    assert move(session_client, project, candidates[0], collection_id=here).status_code == 200
    private.refresh_from_db()
    assert private.access == Page.PRIVATE_ACCESS and str(private.collection_id) == here
    member, _ = actor(project, 15)
    assert tree(member, project, here).json()["nodes"] == []
    assert member.get(endpoint(project, "project-pages", page_id=private.pk)).status_code == 403
    for page_id in (shared.pk, root_with_child.pk):
        response = move(
            session_client, project, {"id": page_id, "collection_id": None, "parent_id": None}, collection_id=here
        )
        assert response.status_code == 409 and response.json()["code"] == "wiki_page_scope"


def test_guests_only_see_eligible_nodes_no_hidden_parent_ids_and_no_writes(session_client, project, monkeypatch):
    monkeypatch.setattr("plane.app.views.page.base.recent_visited_task.delay", lambda *a, **k: None)
    visible, invisible = [collection(session_client, project, name)["id"] for name in ("Visible", "Invisible")]
    root = page(session_client, project, visible, "Hidden parent")
    child = page(session_client, project, visible, "Guest owns")
    assert move(session_client, project, child, collection_id=visible, parent_id=root["id"]).status_code == 200
    guest, user = actor(project, 5)
    Page.objects.filter(pk=child["id"]).update(owned_by=user)
    assert [
        {"id": item["id"], "position": item["position"]}
        for item in guest.get(endpoint(project, "wiki-collections")).json()
    ] == [{"id": visible, "position": 0}]
    assert tree(guest, project, invisible).status_code == 404
    (record,) = tree(guest, project, visible).json()["nodes"]
    assert record["id"] == child["id"] and record["parent_id"] is None
    assert record["capabilities"] == {"can_edit": False, "can_move": False}
    assert guest.get(endpoint(project, "project-pages", page_id=child["id"])).json()["parent"] is None
    assert (
        guest.patch(endpoint(project, "project-pages", page_id=child["id"]), {"name": "No"}, format="json").status_code
        == 403
    )
    assert guest.patch(endpoint(project, "page-description", page_id=child["id"]), {}, format="json").status_code == 403
    assert (
        guest.get(
            f"/api/workspaces/{project.workspace.slug}/pages/{child['id']}/live-access/", {"action": "view"}
        ).json()["read_only"]
        is True
    )
    assert (
        guest.get(
            f"/api/workspaces/{project.workspace.slug}/pages/{root['id']}/live-access/", {"action": "view"}
        ).status_code
        == 404
    )
    Project.objects.filter(pk=project.pk).update(guest_view_all_features=True)
    assert len(tree(guest, project, visible).json()["nodes"]) == 2


def test_invalid_links_fail_closed_across_pages_search_assets_and_live(session_client, project, create_user):
    here = collection(session_client, project)["id"]
    result = page(session_client, project, here, "Conflicting link")
    item = Page.objects.get(pk=result["id"])
    other = Project.objects.create(workspace=project.workspace, name="Wrong scope", identifier="BAD")
    ProjectMember.objects.create(project=other, member=create_user, role=20)
    assert tree(session_client, other, here).status_code == 404
    assert move(session_client, other, result, collection_id=here).status_code == 404
    ProjectPage.objects.create(project=other, workspace=project.workspace, page=item)
    PageVersion.objects.create(workspace=project.workspace, owned_by=create_user, page=item)
    asset = FileAsset.objects.create(
        workspace=project.workspace, project=project, page=item, entity_type="PAGE_DESCRIPTION"
    )
    assert tree(session_client, project, here).json()["nodes"] == []
    assert not asset.is_project_accessible_to(create_user)
    for scope in (project, other):
        assert session_client.get(endpoint(scope, "project-pages", page_id=item.pk)).status_code == 403
        assert session_client.get(endpoint(scope, "page-description", page_id=item.pk)).status_code == 403
        assert session_client.get(endpoint(scope, "page-versions", page_id=item.pk)).status_code == 403
    assert (
        session_client.get(
            f"/api/workspaces/{project.workspace.slug}/pages/{item.pk}/live-access/?action=view"
        ).status_code
        == 404
    )
    response = session_client.get(
        f"/api/workspaces/{project.workspace.slug}/search/",
        {"search": "Conflicting", "entities": "page", "workspace_search": "true"},
    )
    assert response.json()["results"]["page"] == []


def test_cursor_rejects_stale_projection_and_read_query_bound(
    session_client, project, monkeypatch, django_assert_num_queries
):
    monkeypatch.setattr("plane.utils.wiki_tree.TREE_PAGE_SIZE", 2)
    here = collection(session_client, project)["id"]
    first = page(session_client, project, here, "Root")
    second = page(session_client, project, here, "Child", first["id"])
    third = page(session_client, project, here, "Third")
    with django_assert_num_queries(3):
        result = tree(session_client, project, here).json()
    assert [node["id"] for node in result["nodes"]] == [first["id"], second["id"]]
    assert tree(session_client, project, here, cursor=result["next_cursor"]).json()["nodes"] == [third]
    assert move(session_client, project, third, collection_id=here, before_id=first["id"]).status_code == 200
    assert tree(session_client, project, here, cursor=result["next_cursor"]).json()["code"] == "wiki_tree_changed"
    assert tree(session_client, project, here, cursor="invalid").status_code == 409


def test_private_parent_is_projected_but_cannot_be_moved_by_other_editor(session_client, project, create_user):
    here = collection(session_client, project)["id"]
    private = legacy_page(project, create_user, access=Page.PRIVATE_ACCESS, name="Private")
    root = move(
        session_client, project, {"id": private.pk, "collection_id": None, "parent_id": None}, collection_id=here
    ).json()
    child = page(session_client, project, here, "Public child", root["id"])
    member, _ = actor(project, 15)
    (projected,) = tree(member, project, here).json()["nodes"]
    assert projected["id"] == child["id"] and projected["parent_id"] is None
    assert projected["capabilities"] == {"can_edit": True, "can_move": False}
    assert move(member, project, projected, collection_id=here).status_code == 403
    assert Page.objects.get(pk=child["id"]).parent_id == private.pk


@pytest.mark.django_db(transaction=True)
def test_concurrent_reverse_moves_cannot_create_a_cycle(session_client, create_user, project):
    here = collection(session_client, project)["id"]
    first, second = [page(session_client, project, here, name) for name in ("A", "B")]
    ready = Barrier(2)

    def submit(node, parent):
        close_old_connections()
        try:
            client = APIClient()
            client.force_authenticate(user=create_user)
            ready.wait(timeout=10)
            return move(client, project, node, collection_id=here, parent_id=parent["id"]).status_code
        finally:
            connections.close_all()

    with ThreadPoolExecutor(max_workers=2) as pool:
        both = [pool.submit(submit, first, second), pool.submit(submit, second, first)]
        assert sorted(done.result(timeout=15) for done in both) == [200, 400]
    pages = tree(session_client, project, here).json()["nodes"]
    assert len(pages) == 2 and pages[0]["parent_id"] is None and pages[1]["parent_id"] == pages[0]["id"]


def test_database_rejects_unknown_collection_visibility_and_bad_placement(project, create_user):
    with pytest.raises(IntegrityError), transaction.atomic():
        PageCollection.objects.create(project=project, name="No", visibility="unknown", position=0)
    with pytest.raises(IntegrityError), transaction.atomic():
        Page.objects.create(workspace=project.workspace, owned_by=create_user, name="Orphan", position=0)
