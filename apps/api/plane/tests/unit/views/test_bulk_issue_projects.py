# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from concurrent.futures import ThreadPoolExecutor
from threading import Event
from uuid import uuid4

import pytest
from django.db import IntegrityError, close_old_connections, connection, connections
from django.urls import reverse
from rest_framework.test import APIClient

from plane.db import models as db

pytestmark = [pytest.mark.unit, pytest.mark.django_db]


@pytest.fixture
def projects(workspace, create_user):
    source = db.Project.objects.create(workspace=workspace, name="Source", identifier="SRC")
    target = db.Project.objects.create(workspace=workspace, name="Target", identifier="DST")
    for project in (source, target):
        db.ProjectMember.objects.create(project=project, member=create_user, role=15)
    return source, target


def make_issue(project, name="Item", *, group="started", **kwargs):
    state, _ = db.State.objects.get_or_create(project=project, name=group, defaults={"group": group})
    return db.Issue.objects.create(project=project, name=name, state=state, **kwargs)


def post(client, action, source, ids, target=None):
    url = reverse(f"project-issues-{action}", kwargs={"slug": source.workspace.slug, "project_id": source.id})
    payload = {"issue_ids": [str(id_) for id_ in ids]}
    if target is not None:
        payload["target_project_id"] = str(target.id)
    return client.post(url, payload, format="json")


def add_links(item, target):
    retained = db.User.objects.create(email="retained@example.com", username="retained")
    inactive = db.User.objects.create(email="inactive@example.com", username="inactive")
    for user in (retained, inactive):
        db.ProjectMember.objects.create(project=item.project, member=user, role=15)
        db.ProjectMember.objects.create(project=target, member=user, role=15, is_active=user == retained)
        db.IssueAssignee.objects.create(issue=item, project=item.project, assignee=user)
    for name in ("Defect", "Source Only"):
        label = db.Label.objects.create(name=name, project=item.project, workspace=item.workspace)
        db.IssueLabel.objects.create(issue=item, label=label, project=item.project)
    target_label = db.Label.objects.create(name="Defect", project=target, workspace=target.workspace)
    return retained, target_label


def test_cross_project_copy_maps_links_and_initial_state_and_omits_children_comments_and_files(
    session_client, projects
):
    source, target = projects
    item = make_issue(source, "X" * 255, description_html="<p>Body</p>", priority="high")
    make_issue(source, "Child", parent=item)
    db.IssueComment.objects.create(issue=item, project=source, comment_html="<p>Message</p>")
    db.FileAsset.objects.create(
        issue=item,
        project=source,
        workspace=source.workspace,
        asset="path",
        entity_type=db.FileAsset.EntityTypeContext.ISSUE_ATTACHMENT,
    )
    kept, label = add_links(item, target)
    existing = make_issue(target)
    db.State.objects.create(project=target, name="Later", group="started", default=True)
    nonexistent = uuid4()
    response = post(session_client, "bulk-copy", source, [item.id, nonexistent, item.id], target)
    assert response.status_code == 200, response.data
    data = response.json()
    assert data["failed"] == [{"issue_id": str(nonexistent), "reason": "not_found"}]
    [result] = data["created"]
    assert result["source_id"] == str(item.id)
    new = db.Issue.objects.get(pk=result["new_issue_id"])
    assert new.project == target and new.workspace == target.workspace
    assert new.sequence_id == result["sequence_id"] == existing.sequence_id + 1
    assert new.name == "X" * 251 + "（副本）"
    assert new.state == existing.state and new.priority == "high" and new.description_html == "<p>Body</p>"
    assert new.parent_id is None and not new.parent_issue.exists()
    assert not new.issue_comments.exists() and not new.assets.exists()
    assert list(new.assignees.all()) == [kept] and list(new.labels.all()) == [label]
    item.refresh_from_db()
    assert item.project == source and item.parent_issue.count() == 1 and item.issue_comments.count() == 1


def test_same_project_copy_is_default(session_client, projects):
    source, _ = projects
    parent = make_issue(source, "Parent")
    child = make_issue(source, "Child", parent=parent)
    result = post(session_client, "bulk-copy", source, [child.id]).json()
    clone = db.Issue.objects.get(pk=result["created"][0]["new_issue_id"])
    assert clone.project == source and clone.parent_id is None and clone.sequence_id == child.sequence_id + 1


@pytest.mark.parametrize("missing_side", ["source", "target"])
@pytest.mark.parametrize("membership", ["guest", "inactive", "missing"])
@pytest.mark.parametrize("action", ["bulk-copy", "transfer"])
def test_requires_current_admin_or_member_on_both_projects(
    session_client, create_user, projects, action, missing_side, membership
):
    source, target = projects
    item = make_issue(source)
    make_issue(target)
    members = db.ProjectMember.objects.filter(
        project=source if missing_side == "source" else target, member=create_user
    )
    if membership == "missing":
        members.delete()
    elif membership == "inactive":
        members.update(is_active=False)
    else:
        members.update(role=5)
    assert post(session_client, action, source, [item.id], target).status_code == 403


@pytest.mark.parametrize("action", ["bulk-copy", "transfer"])
def test_bulk_validation_and_out_of_scope_items(session_client, projects, action):
    source, target = projects
    item = make_issue(source)
    outside = make_issue(target)
    for ids in [[], [item.id] * 201, ["wrong"]]:
        assert post(session_client, action, source, ids, target).status_code == 400
    response = post(session_client, action, source, [outside.id, item.id], target)
    assert response.status_code == 200
    assert response.json()["failed"] == [{"issue_id": str(outside.id), "reason": "not_found"}]


@pytest.mark.parametrize("action", ["bulk-copy", "transfer"])
def test_no_implicit_publication(session_client, projects, action):
    source, target = projects
    item = make_issue(source)
    make_issue(target)
    db.DeployBoard.objects.create(project=target, entity_name="project", entity_identifier=target.id)
    assert post(session_client, action, source, [item.id], target).status_code == 403


def test_cross_workspace_copy_is_denied_even_for_admin(session_client, create_user, projects):
    source, _ = projects
    item = make_issue(source)
    other_ws = db.Workspace.objects.create(name="Other", slug="other-bulk-ws", owner=create_user)
    other_project = db.Project.objects.create(workspace=other_ws, name="Other", identifier="OTH")
    db.ProjectMember.objects.create(project=other_project, member=create_user, role=20)
    assert post(session_client, "bulk-copy", source, [item.id], other_project).status_code == 403


def test_cross_project_copy_does_not_duplicate_item_with_inline_project_file(session_client, projects):
    source, target = projects
    blocked = make_issue(
        source,
        "Contains a source file",
        description_html='<img src="/api/assets/v2/workspaces/source/projects/old/file/">',
    )
    other = make_issue(source, "Other")
    make_issue(target)
    result = post(session_client, "bulk-copy", source, [blocked.id, other.id], target).json()
    assert result["failed"] == [{"issue_id": str(blocked.id), "reason": "project_asset_reference"}]
    assert [item["source_id"] for item in result["created"]] == [str(other.id)]


def test_copy_database_failure_rolls_back_only_affected_item(session_client, projects, monkeypatch):
    from plane.utils.bulk_issue_projects import ProjectItemMapping

    source, target = projects
    broken = make_issue(source, "Broken")
    other = make_issue(source, "Other")
    seed = make_issue(target)
    original = ProjectItemMapping.write_links

    def fail_first(mapping, items, *args):
        if items[0][0] == broken.id:
            raise IntegrityError("test rollback")
        return original(mapping, items, *args)

    monkeypatch.setattr(ProjectItemMapping, "write_links", fail_first)
    result = post(session_client, "bulk-copy", source, [broken.id, other.id], target).json()
    assert result["failed"] == [{"issue_id": str(broken.id), "reason": "copy_failed"}]
    assert result["created"][0]["sequence_id"] == seed.sequence_id + 1
    assert not db.Issue.objects.filter(project=target, name="Broken（副本）").exists()


def test_transfer_preserves_tree_and_project_content_and_rejects_orphans(session_client, create_user, projects):
    source, target = projects
    root = make_issue(source, "Root", group="completed")
    child = make_issue(source, "Child", parent=root)
    grandchild = make_issue(source, "Grandchild", parent=child)
    other = make_issue(source, "Other")
    orphan = make_issue(source, "Orphan", parent=other)
    initial = make_issue(target, "Target seed", group="backlog")
    started = db.State.objects.create(project=target, name="Working", group="started")
    kept, label = add_links(root, target)
    comment = db.IssueComment.objects.create(issue=root, project=source, comment_html="<p>Private comment</p>")
    file = db.FileAsset.objects.create(
        project=source,
        workspace=source.workspace,
        issue=root,
        asset="path",
        entity_type=db.FileAsset.EntityTypeContext.ISSUE_ATTACHMENT,
    )
    cycle = db.Cycle.objects.create(project=source, name="Source cycle", owned_by=create_user)
    module = db.Module.objects.create(project=source, name="Source module")
    db.CycleIssue.objects.create(cycle=cycle, issue=child, project=source)
    db.ModuleIssue.objects.create(module=module, issue=child, project=source)
    vote = db.IssueVote.objects.create(issue=root, project=source, actor=kept, scope=db.IssueVote.Scope.PROJECT)
    space_vote = db.IssueVote.objects.create(issue=root, project=source, actor=kept)
    response = post(session_client, "transfer", source, [grandchild.id, orphan.id, root.id], target)
    assert response.status_code == 200, response.data
    assert response.json() == {
        "transferred": 3,
        "failed": [{"issue_id": str(orphan.id), "reason": "parent_not_selected"}],
    }
    for issue in (root, child, grandchild, orphan):
        issue.refresh_from_db()
    assert {root.project_id, child.project_id, grandchild.project_id} == {target.id}
    assert child.parent_id == root.id and grandchild.parent_id == child.id and orphan.project == source
    assert (root.sequence_id, child.sequence_id, grandchild.sequence_id) == tuple(
        range(initial.sequence_id + 1, initial.sequence_id + 4)
    )
    assert root.state == initial.state and root.completed_at is None and child.state == started
    assert not child.issue_cycle.exists() and not child.issue_module.exists()
    assert list(root.issue_assignee.values_list("assignee_id", flat=True)) == [kept.id]
    assert list(root.label_issue.values_list("label_id", flat=True)) == [label.id]
    for related in (comment, file, vote):
        related.refresh_from_db()
        assert related.project == target
    assert comment.description.project == target
    assert not db.IssueVote.objects.filter(pk=space_vote.id).exists()
    assert db.IssueSequence.objects.filter(project=source, sequence=1, deleted=True, issue=None).exists()
    assert make_issue(source).sequence_id > orphan.sequence_id


def test_unsupported_subtree_is_not_partially_transferred_but_other_root_is(session_client, projects):
    source, target = projects
    bad_root = make_issue(source, "Bad root")
    bad_child = make_issue(
        source, "Bad child", parent=bad_root, description_html='<img src="/api/assets/v2/workspaces/a/projects/b/c/">'
    )
    good_root = make_issue(source, "Good root")
    make_issue(target)
    response = post(session_client, "transfer", source, [bad_child.id, good_root.id, bad_root.id], target)
    assert response.json() == {
        "transferred": 1,
        "failed": [
            {"issue_id": str(bad_child.id), "reason": "parent_not_transferred"},
            {"issue_id": str(bad_root.id), "reason": "project_asset_reference"},
        ],
    }
    assert db.Issue.objects.filter(project=source, id__in=[bad_root.id, bad_child.id]).count() == 2
    assert db.Issue.objects.filter(project=target, id=good_root.id).exists()


def test_transfer_requires_different_target_and_real_workspace(session_client, create_user, projects):
    source, _ = projects
    item = make_issue(source)
    assert post(session_client, "transfer", source, [item.id]).status_code == 400
    assert post(session_client, "transfer", source, [item.id], source).status_code == 400
    other_ws = db.Workspace.objects.create(name="Other", slug="other-bulk-ws", owner=create_user)
    other_project = db.Project.objects.create(workspace=other_ws, name="Other", identifier="OTH")
    db.ProjectMember.objects.create(project=other_project, member=create_user, role=20)
    assert post(session_client, "transfer", source, [item.id], other_project).status_code == 403


def test_transfer_database_failure_rolls_back_subtree_only(session_client, projects, monkeypatch):
    source, target = projects
    root = make_issue(source, "Root")
    child = make_issue(source, "Child", parent=root)
    good = make_issue(source, "Good")
    seed = make_issue(target)
    from plane.utils import bulk_issue_projects as service

    original = service.rebind_dependencies

    def fail_first(scope, *args):
        if root.id in scope["issue_id__in"]:
            raise IntegrityError("test rollback")
        return original(scope, *args)

    monkeypatch.setattr(service, "rebind_dependencies", fail_first)
    result = post(session_client, "transfer", source, [root.id, good.id], target).json()
    assert result == {"transferred": 1, "failed": [{"issue_id": str(root.id), "reason": "transfer_failed"}]}
    assert db.Issue.objects.filter(project=source, id__in=[root.id, child.id]).count() == 2
    assert db.Issue.objects.get(pk=good.id).sequence_id == seed.sequence_id + 1


def threaded_request(user, make_request):
    close_old_connections()
    try:
        client = APIClient()
        client.force_authenticate(user=user)
        return make_request(client)
    finally:
        connections.close_all()


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("external_api", [False, True])
def test_edit_already_in_flight_finishes_before_transfer(projects, create_user, monkeypatch, external_api):
    from plane.api.views import issue as api_issue
    from plane.app.views.issue import base as app_issue, bulk_projects
    from plane.utils.project_issue_lock import scope_key

    source, target = projects
    item = make_issue(source)
    make_issue(target)
    before_save, release, transfer_ready = Event(), Event(), Event()
    module = api_issue if external_api else app_issue
    save = module.save_issue_from_patch
    lock = bulk_projects.exclusive_project_issue_scope

    def pause_save(serializer):
        before_save.set()
        assert release.wait(timeout=10)
        return save(serializer)

    def observe_exclusive_scope(*project_ids):
        transfer_ready.set()
        return lock(*project_ids)

    monkeypatch.setattr(module, "save_issue_from_patch", pause_save)
    monkeypatch.setattr(bulk_projects, "exclusive_project_issue_scope", observe_exclusive_scope)
    path = "api/v1" if external_api else "api"
    url = f"/{path}/workspaces/{source.workspace.slug}/projects/{source.id}/issues/{item.id}/"
    with ThreadPoolExecutor(max_workers=2) as pool:
        edit = pool.submit(
            threaded_request, create_user, lambda client: client.patch(url, {"name": "Edited"}, format="json")
        )
        try:
            assert before_save.wait(timeout=5), edit.result(timeout=1).data
            move = pool.submit(
                threaded_request, create_user, lambda client: post(client, "transfer", source, [item.id], target)
            )
            assert transfer_ready.wait(timeout=5)
            # On a third connection, the paused request has the source's shared lock.
            with connection.cursor() as cursor:
                cursor.execute("SELECT pg_try_advisory_xact_lock(%s, %s)", scope_key(source.id))
                assert cursor.fetchone() == (False,)
        finally:
            release.set()
        assert edit.result(timeout=10).status_code in (200, 204)
        assert move.result(timeout=10).json() == {"transferred": 1, "failed": []}
    item.refresh_from_db()
    assert item.project_id == target.id and item.name == "Edited"


@pytest.mark.django_db(transaction=True)
@pytest.mark.parametrize("operation", ["patch", "child_create"])
def test_old_project_mutations_recheck_scope_after_transfer(projects, create_user, monkeypatch, operation):
    from plane.utils.bulk_issue_projects import ProjectItemMapping
    from plane.utils.project_issue_lock import scope_key

    source, target = projects
    item = make_issue(source, "Original")
    make_issue(target)
    moving, release = Event(), Event()
    real_transfer = ProjectItemMapping.transfer

    def pause_move(mapping, items):
        moving.set()
        assert release.wait(timeout=10)
        return real_transfer(mapping, items)

    monkeypatch.setattr(ProjectItemMapping, "transfer", pause_move)
    url = f"/api/workspaces/{source.workspace.slug}/projects/{source.id}/issues/"

    def old_project_action(client):
        if operation == "patch":
            return client.patch(f"{url}{item.id}/", {"name": "Stale"}, format="json")
        return client.post(url, {"name": "Late child", "parent_id": str(item.id)}, format="json")

    with ThreadPoolExecutor(max_workers=2) as pool:
        move = pool.submit(
            threaded_request, create_user, lambda client: post(client, "transfer", source, [item.id], target)
        )
        try:
            assert moving.wait(timeout=5), move.result(timeout=1).data
            with connection.cursor() as cursor:
                cursor.execute("SELECT pg_try_advisory_xact_lock_shared(%s, %s)", scope_key(source.id))
                assert cursor.fetchone() == (False,)
            edit = pool.submit(threaded_request, create_user, old_project_action)
        finally:
            release.set()
        assert move.result(timeout=10).json() == {"transferred": 1, "failed": []}
        assert edit.result(timeout=10).status_code == (404 if operation == "patch" else 400)
    item.refresh_from_db()
    assert item.project_id == target.id and item.name == "Original"
    assert not item.parent_issue.exists()


def test_source_activity_queued_before_transfer_does_not_write_to_moved_item(session_client, create_user, projects):
    from plane.bgtasks.issue_activities_task import issue_activity

    source, target = projects
    item = make_issue(source)
    make_issue(target)
    assert post(session_client, "transfer", source, [item.id], target).json()["transferred"] == 1
    issue_activity(
        type="issue.activity.updated",
        requested_data='{"name":"Stale"}',
        current_instance='{"name":"Old"}',
        project_id=str(source.id),
        issue_id=str(item.id),
        actor_id=str(create_user.id),
        epoch=1,
    )
    assert not db.IssueActivity.objects.filter(issue=item).exists()
