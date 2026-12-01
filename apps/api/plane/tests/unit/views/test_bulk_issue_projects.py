# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from uuid import uuid4

import pytest
from django.db import IntegrityError
from django.urls import reverse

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
def test_requires_current_admin_or_member_on_both_projects(
    session_client, create_user, projects, missing_side, membership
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
    assert post(session_client, "bulk-copy", source, [item.id], target).status_code == 403


def test_bulk_validation_and_out_of_scope_items(session_client, projects):
    source, target = projects
    item = make_issue(source)
    outside = make_issue(target)
    for ids in [[], [item.id] * 201, ["wrong"]]:
        assert post(session_client, "bulk-copy", source, ids, target).status_code == 400
    response = post(session_client, "bulk-copy", source, [outside.id, item.id], target)
    assert response.status_code == 200
    assert response.json()["failed"] == [{"issue_id": str(outside.id), "reason": "not_found"}]


def test_no_implicit_publication(session_client, projects):
    source, target = projects
    item = make_issue(source)
    make_issue(target)
    db.DeployBoard.objects.create(project=target, entity_name="project", entity_identifier=target.id)
    assert post(session_client, "bulk-copy", source, [item.id], target).status_code == 403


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
    original = ProjectItemMapping.relink

    def fail_first(mapping, item, clone):
        if item.id == broken.id:
            raise IntegrityError("test rollback")
        return original(mapping, item, clone)

    monkeypatch.setattr(ProjectItemMapping, "relink", fail_first)
    result = post(session_client, "bulk-copy", source, [broken.id, other.id], target).json()
    assert result["failed"] == [{"issue_id": str(broken.id), "reason": "copy_failed"}]
    assert result["created"][0]["sequence_id"] == seed.sequence_id + 1
    assert not db.Issue.objects.filter(project=target, name="Broken（副本）").exists()
