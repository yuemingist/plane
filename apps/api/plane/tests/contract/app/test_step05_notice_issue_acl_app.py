# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from uuid import uuid4

import pytest
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from plane.db.models import (
    Intake,
    IntakeIssue,
    Issue,
    Notification,
    Project,
    ProjectMember,
    State,
    StateGroup,
    User,
    WorkspaceMember,
)
from plane.db.models.intake import IntakeIssueStatus
from plane.utils.page_notifications import notice_queryset

pytestmark = [pytest.mark.contract, pytest.mark.django_db]


def _make_user(prefix):
    uid = uuid4().hex[:8]
    return User.objects.create(email=f"{prefix}-{uid}@plane.so", username=f"{prefix}_{uid}")


def _client_for(user):
    client = APIClient()
    client.force_authenticate(user=user)
    return client


def _create_issue_notification(workspace, project, issue, receiver, actor, title="Issue update"):
    return Notification.objects.create(
        workspace=workspace,
        project=project,
        receiver=receiver,
        triggered_by=actor,
        entity_name="issue",
        entity_identifier=issue.id,
        title=title,
        sender="issue.activity.updated",
        message_stripped=title,
    )


def test_issue_notifications_revalidate_membership_demotion_transfer_and_deletion(workspace, create_user):
    project_a = Project.objects.create(name="Project A", identifier="PA", workspace=workspace)
    project_b = Project.objects.create(name="Project B", identifier="PB", workspace=workspace)
    ProjectMember.objects.create(project=project_a, member=create_user, workspace=workspace, role=20)
    ProjectMember.objects.create(project=project_b, member=create_user, workspace=workspace, role=20)

    receiver = _make_user("receiver")
    ws_member = WorkspaceMember.objects.create(workspace=workspace, member=receiver, role=15)
    pm_a = ProjectMember.objects.create(project=project_a, member=receiver, workspace=workspace, role=15)
    ProjectMember.objects.create(project=project_b, member=receiver, workspace=workspace, role=15)

    foreign_issue = Issue(project=project_a, workspace=workspace, name="Foreign issue")
    foreign_issue.save(created_by_id=create_user.id)
    own_issue = Issue(project=project_a, workspace=workspace, name="Own issue")
    own_issue.save(created_by_id=receiver.id)

    n_foreign = _create_issue_notification(workspace, project_a, foreign_issue, receiver, create_user, "Foreign")
    n_own = _create_issue_notification(workspace, project_a, own_issue, receiver, create_user, "Own")

    client = _client_for(receiver)
    endpoint = f"/api/workspaces/{workspace.slug}/users/notifications/"

    # Initially both notifications are visible
    assert len(client.get(endpoint).data) == 2
    assert client.get(endpoint + "unread/").data["total_unread_notifications_count"] == 2

    # Demote to restricted guest -> foreign notification disappears, own remains
    pm_a.role = 5
    pm_a.save(update_fields=["role"])
    ids = {str(row["id"]) for row in client.get(endpoint).data}
    assert ids == {str(n_own.id)}
    assert client.get(endpoint + f"{n_foreign.id}/").status_code == status.HTTP_404_NOT_FOUND
    assert client.get(endpoint + "unread/").data["total_unread_notifications_count"] == 1

    # Restore member role, then transfer foreign_issue to project_b -> stale notification pointing to project_a vanishes
    pm_a.role = 15
    pm_a.save(update_fields=["role"])
    assert len(client.get(endpoint).data) == 2
    Issue.objects.filter(pk=foreign_issue.pk).update(project=project_b)
    ids = {str(row["id"]) for row in client.get(endpoint).data}
    assert ids == {str(n_own.id)}

    # Soft-delete own_issue -> disappears
    Issue.objects.filter(pk=own_issue.pk).update(deleted_at=timezone.now())
    assert client.get(endpoint).data == []
    assert client.get(endpoint + f"{n_own.id}/").status_code == status.HTTP_404_NOT_FOUND
    assert client.get(endpoint + "unread/").data["total_unread_notifications_count"] == 0

    # Leaving workspace hides all notifications
    Issue.all_objects.filter(pk=own_issue.pk).update(deleted_at=None)
    assert len(client.get(endpoint).data) == 1
    ws_member.is_active = False
    ws_member.save(update_fields=["is_active"])
    assert client.get(endpoint).status_code == status.HTTP_403_FORBIDDEN
    assert not notice_queryset(receiver, workspace.slug).exists()


def test_valid_intake_issue_notifications_remain_visible_under_acl(workspace, create_user):
    project = Project.objects.create(name="Intake Proj", identifier="INT", workspace=workspace, intake_view=True)
    ProjectMember.objects.create(project=project, member=create_user, workspace=workspace, role=20)
    triage_state = State.all_state_objects.create(
        project=project, workspace=workspace, name="Triage", group=StateGroup.TRIAGE.value
    )
    intake = Intake.objects.create(project=project, workspace=workspace, name="Default", is_default=True)

    receiver = _make_user("member")
    WorkspaceMember.objects.create(workspace=workspace, member=receiver, role=15)
    pm = ProjectMember.objects.create(project=project, member=receiver, workspace=workspace, role=15)

    intake_issue_obj = Issue(project=project, workspace=workspace, name="Intake item", state=triage_state)
    intake_issue_obj.save(created_by_id=create_user.id)
    IntakeIssue.objects.create(
        intake=intake,
        issue=intake_issue_obj,
        project=project,
        workspace=workspace,
        status=IntakeIssueStatus.PENDING.value,
    )
    note = _create_issue_notification(workspace, project, intake_issue_obj, receiver, create_user, "Intake ping")

    client = _client_for(receiver)
    endpoint = f"/api/workspaces/{workspace.slug}/users/notifications/"
    rows = client.get(endpoint).data
    assert [str(row["id"]) for row in rows] == [str(note.id)]

    # Removing project membership hides intake notification too
    pm.is_active = False
    pm.save(update_fields=["is_active"])
    assert client.get(endpoint).data == []


@pytest.mark.parametrize("stale_project_role", [15, 20])
def test_workspace_guest_downgrade_caps_issue_notifications_despite_stale_project_role(
    workspace, create_user, stale_project_role
):
    project = Project.objects.create(
        name="Cap Notice", identifier="CN", workspace=workspace, guest_view_all_features=False
    )
    ProjectMember.objects.create(project=project, member=create_user, workspace=workspace, role=20)

    receiver = _make_user("ws_guest_cap")
    ws_member = WorkspaceMember.objects.create(workspace=workspace, member=receiver, role=15)
    ProjectMember.objects.create(project=project, member=receiver, workspace=workspace, role=stale_project_role)

    foreign_issue = Issue(project=project, workspace=workspace, name="Foreign cap")
    foreign_issue.save(created_by_id=create_user.id)
    own_issue = Issue(project=project, workspace=workspace, name="Own cap")
    own_issue.save(created_by_id=receiver.id)

    n_foreign = _create_issue_notification(workspace, project, foreign_issue, receiver, create_user, "Foreign")
    n_own = _create_issue_notification(workspace, project, own_issue, receiver, create_user, "Own")

    client = _client_for(receiver)
    endpoint = f"/api/workspaces/{workspace.slug}/users/notifications/"
    assert {str(row["id"]) for row in client.get(endpoint).data} == {str(n_foreign.id), str(n_own.id)}

    # Workspace role downgraded to Guest (5) while ProjectMember still has 15/20
    ws_member.role = 5
    ws_member.save(update_fields=["role"])

    assert {str(row["id"]) for row in client.get(endpoint).data} == {str(n_own.id)}
    assert client.get(endpoint + f"{n_foreign.id}/").status_code == status.HTTP_404_NOT_FOUND
    assert client.get(endpoint + "unread/").data["total_unread_notifications_count"] == 1

    # When project allows guest_view_all_features=True, Guest sees both notifications
    project.guest_view_all_features = True
    project.save(update_fields=["guest_view_all_features"])
    assert {str(row["id"]) for row in client.get(endpoint).data} == {str(n_foreign.id), str(n_own.id)}
