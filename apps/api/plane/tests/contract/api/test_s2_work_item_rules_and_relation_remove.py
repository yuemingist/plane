# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Contract tests for S2 external v1 API relation remove and rule parity."""

from uuid import uuid4

import pytest
from rest_framework import status

from plane.db.models import (
    APIToken,
    Issue,
    IssueAssignee,
    IssueRelation,
    Project,
    ProjectMember,
    State,
    User,
    Workflow,
    WorkflowTransition,
    Workspace,
    WorkspaceMember,
)

ADMIN, MEMBER, GUEST = 20, 15, 5
pytestmark = pytest.mark.contract


def _make_user(workspace, project, ws_role, project_role):
    uid = uuid4().hex[:8]
    user = User.objects.create(email=f"s2-{uid}@plane.so", username=f"s2_{uid}")
    user.set_password("test-password")
    user.save()
    WorkspaceMember.objects.create(workspace=workspace, member=user, role=ws_role)
    if project_role is not None:
        ProjectMember.objects.create(
            project=project, member=user, workspace=workspace, role=project_role, is_active=True
        )
    return user


def _client_for(user):
    from rest_framework.test import APIClient

    token = APIToken.objects.create(user=user, label="s2-test")
    client = APIClient()
    client.credentials(HTTP_X_API_KEY=token.token)
    return client


def test_v1_relation_remove_endpoint_and_project_scoping(db, create_user, workspace):
    project_a = Project.objects.create(
        name="Proj A", identifier="S2RELA", workspace=workspace, created_by=create_user
    )
    project_b = Project.objects.create(
        name="Proj B", identifier="S2RELB", workspace=workspace, created_by=create_user
    )
    WorkspaceMember.objects.get_or_create(workspace=workspace, member=create_user, defaults={"role": ADMIN})
    ProjectMember.objects.create(
        project=project_a, member=create_user, workspace=workspace, role=ADMIN, is_active=True
    )
    ProjectMember.objects.create(
        project=project_b, member=create_user, workspace=workspace, role=ADMIN, is_active=True
    )
    guest = _make_user(workspace, project_a, GUEST, GUEST)

    s_a = State.objects.create(name="Todo", project=project_a, workspace=workspace, group="unstarted", default=True)
    s_b = State.objects.create(name="Todo", project=project_b, workspace=workspace, group="unstarted", default=True)

    a1 = Issue(name="A1", workspace=workspace, project=project_a, state=s_a)
    a1.save(created_by_id=create_user.id)
    a2 = Issue(name="A2", workspace=workspace, project=project_a, state=s_a)
    a2.save(created_by_id=create_user.id)
    b1 = Issue(name="B1", workspace=workspace, project=project_b, state=s_b)
    b1.save(created_by_id=create_user.id)

    client = _client_for(create_user)
    guest_client = _client_for(guest)

    # Create relation via v1 POST
    create_url = f"/api/v1/workspaces/{workspace.slug}/projects/{project_a.id}/work-items/{a1.id}/relations/"
    res = client.post(create_url, {"relation_type": "blocking", "issues": [str(a2.id)]}, format="json")
    assert res.status_code == status.HTTP_201_CREATED
    assert IssueRelation.objects.filter(workspace=workspace).count() == 1

    remove_url = f"/api/v1/workspaces/{workspace.slug}/projects/{project_a.id}/work-items/{a1.id}/relations/remove/"
    # Guest forbidden
    res_guest = guest_client.post(remove_url, {"related_issue": str(a2.id)}, format="json")
    assert res_guest.status_code == status.HTTP_403_FORBIDDEN

    # Cross-project issue_id in URL rejected
    wrong_url = f"/api/v1/workspaces/{workspace.slug}/projects/{project_a.id}/work-items/{b1.id}/relations/remove/"
    assert client.post(wrong_url, {"related_issue": str(a2.id)}, format="json").status_code == status.HTTP_404_NOT_FOUND

    # Valid remove returns 204 and deletes relation
    res_del = client.post(remove_url, {"related_issue": str(a2.id)}, format="json")
    assert res_del.status_code == status.HTTP_204_NO_CONTENT
    assert IssueRelation.objects.filter(workspace=workspace).count() == 0

    # Removing already-deleted relation returns 404 cleanly
    assert client.post(remove_url, {"related_issue": str(a2.id)}, format="json").status_code == status.HTTP_404_NOT_FOUND


def test_v1_patch_enforces_workflow_transition_and_preserves_assignees(db, create_user, workspace):
    project = Project.objects.create(
        name="WF Project", identifier="S2WF", workspace=workspace, created_by=create_user
    )
    WorkspaceMember.objects.get_or_create(workspace=workspace, member=create_user, defaults={"role": ADMIN})
    ProjectMember.objects.create(
        project=project, member=create_user, workspace=workspace, role=ADMIN, is_active=True
    )
    assignee = _make_user(workspace, project, MEMBER, MEMBER)

    s_todo = State.objects.create(name="Todo", project=project, workspace=workspace, group="unstarted", default=True)
    s_prog = State.objects.create(name="In Progress", project=project, workspace=workspace, group="started")
    s_done = State.objects.create(name="Done", project=project, workspace=workspace, group="completed")

    wf = Workflow.objects.create(project=project, workspace=workspace, name="Default", is_active=True)
    WorkflowTransition.objects.create(
        workflow=wf, project=project, workspace=workspace, from_state=s_todo, to_state=s_prog
    )

    issue = Issue(name="Workflow Test", workspace=workspace, project=project, state=s_todo)
    issue.save(created_by_id=create_user.id)
    IssueAssignee.objects.create(issue=issue, assignee=assignee, project=project, workspace=workspace)

    client = _client_for(create_user)
    url = f"/api/v1/workspaces/{workspace.slug}/projects/{project.id}/work-items/{issue.id}/"

    # Disallowed direct Todo -> Done transition rejected with 400
    bad = client.patch(url, {"state": str(s_done.id)}, format="json")
    assert bad.status_code == status.HTTP_400_BAD_REQUEST

    # Allowed Todo -> In Progress succeeds and preserves existing assignees
    ok = client.patch(url, {"state": str(s_prog.id), "name": "Workflow Updated"}, format="json")
    assert ok.status_code == status.HTTP_200_OK
    assert ok.data["state"] == s_prog.id
    assert IssueAssignee.objects.filter(issue=issue, assignee=assignee).exists()
