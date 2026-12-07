# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from uuid import uuid4

import pytest
from django.utils import timezone

from plane.db.models import (
    Intake,
    IntakeIssue,
    Issue,
    IssueAssignee,
    Project,
    ProjectMember,
    State,
    StateGroup,
    User,
    WorkspaceMember,
)
from plane.db.models.intake import IntakeIssueStatus
from plane.utils.project_issue_summary import (
    accessible_issues,
    project_membership,
    visible_project_issues,
)

pytestmark = [pytest.mark.unit, pytest.mark.django_db]


def _make_user(prefix, *, is_active=True, is_bot=False):
    uid = uuid4().hex[:8]
    return User.objects.create(
        email=f"{prefix}-{uid}@plane.so",
        username=f"{prefix}_{uid}",
        is_active=is_active,
        is_bot=is_bot,
    )


def _make_issue(project, name, *, creator, state=None, is_draft=False, archived_at=None):
    issue = Issue(
        project=project,
        workspace=project.workspace,
        name=name,
        state=state,
        is_draft=is_draft,
        archived_at=archived_at,
    )
    issue.save(created_by_id=creator.id)
    return issue


def test_cross_project_acl_enforces_project_membership_and_guest_rules(workspace, create_user):
    p_joined = Project.objects.create(name="Joined", identifier="JND", workspace=workspace)
    p_private = Project.objects.create(name="Private", identifier="PRV", workspace=workspace, network=0)
    p_archived = Project.objects.create(
        name="Archived", identifier="ARC", workspace=workspace, archived_at=timezone.now()
    )

    state_joined = State.objects.create(project=p_joined, name="Todo", group=StateGroup.UNSTARTED.value)
    state_triage = State.all_state_objects.create(project=p_joined, name="Triage", group=StateGroup.TRIAGE.value)

    member_user = _make_user("member")
    WorkspaceMember.objects.create(workspace=workspace, member=member_user, role=15)
    ProjectMember.objects.create(project=p_joined, member=member_user, workspace=workspace, role=15)

    guest_user = _make_user("guest")
    WorkspaceMember.objects.create(workspace=workspace, member=guest_user, role=5)
    ProjectMember.objects.create(project=p_joined, member=guest_user, workspace=workspace, role=5)

    # Workspace admin who is NOT a member of p_private
    ProjectMember.objects.create(project=p_joined, member=create_user, workspace=workspace, role=20)
    ProjectMember.objects.create(project=p_archived, member=create_user, workspace=workspace, role=20)

    own_guest_issue = _make_issue(p_joined, "Guest own", creator=guest_user, state=state_joined)
    foreign_assigned = _make_issue(p_joined, "Assigned to guest", creator=member_user, state=state_joined)
    IssueAssignee.objects.create(
        issue=foreign_assigned, assignee=guest_user, project=p_joined, workspace=workspace
    )
    _make_issue(p_joined, "Draft", creator=guest_user, state=state_joined, is_draft=True)
    _make_issue(p_joined, "Triage state", creator=guest_user, state=state_triage)
    archived_issue = _make_issue(
        p_joined, "Archived issue", creator=member_user, state=state_joined, archived_at=timezone.localdate()
    )
    intake_pending = _make_issue(p_joined, "Pending intake", creator=member_user, state=state_joined)
    intake = Intake.objects.create(project=p_joined, workspace=workspace, name="Default", is_default=True)
    IntakeIssue.objects.create(
        intake=intake,
        issue=intake_pending,
        project=p_joined,
        workspace=workspace,
        status=IntakeIssueStatus.PENDING.value,
    )
    private_issue = _make_issue(p_private, "Private secret", creator=member_user)
    _make_issue(p_archived, "Archived project issue", creator=create_user)

    # Workspace admin does NOT bypass non-member private project or archived project
    admin_ids = set(accessible_issues(create_user, slug=workspace.slug).values_list("id", flat=True))
    assert admin_ids == {own_guest_issue.id, foreign_assigned.id}
    assert private_issue.id not in admin_ids

    # Restricted guest sees ONLY their own non-draft/non-triage issue; assignment does not bypass
    guest_ids = set(accessible_issues(guest_user, slug=workspace.slug).values_list("id", flat=True))
    assert guest_ids == {own_guest_issue.id}

    # Enabling guest_view_all_features opens visibility within that project
    p_joined.guest_view_all_features = True
    p_joined.save(update_fields=["guest_view_all_features"])
    guest_all_ids = set(accessible_issues(guest_user, slug=workspace.slug).values_list("id", flat=True))
    assert guest_all_ids == {own_guest_issue.id, foreign_assigned.id}

    # include_archived=True includes archived issues in active project, still excludes archived project
    archived_ids = set(
        accessible_issues(member_user, slug=workspace.slug, include_archived=True).values_list("id", flat=True)
    )
    assert archived_issue.id in archived_ids

    # include_intake=True keeps valid pending intake issues visible
    intake_ids = set(
        accessible_issues(member_user, slug=workspace.slug, include_intake=True).values_list("id", flat=True)
    )
    assert intake_pending.id in intake_ids


def test_cross_project_acl_rejects_inactive_bot_or_removed_memberships(workspace):
    project = Project.objects.create(name="Active", identifier="ACT", workspace=workspace)
    author = _make_user("author")
    WorkspaceMember.objects.create(workspace=workspace, member=author, role=15)
    ProjectMember.objects.create(project=project, member=author, workspace=workspace, role=15)
    issue = _make_issue(project, "Visible", creator=author)

    # Bot user rejected even with active memberships
    bot = _make_user("bot", is_bot=True)
    WorkspaceMember.objects.create(workspace=workspace, member=bot, role=20)
    ProjectMember.objects.create(project=project, member=bot, workspace=workspace, role=20)
    assert not accessible_issues(bot, slug=workspace.slug).exists()

    # Inactive user rejected
    inactive_user = _make_user("inactive", is_active=False)
    WorkspaceMember.objects.create(workspace=workspace, member=inactive_user, role=20)
    ProjectMember.objects.create(project=project, member=inactive_user, workspace=workspace, role=20)
    assert not accessible_issues(inactive_user, slug=workspace.slug).exists()

    # WorkspaceMember deactivated -> rejected even if ProjectMember is active
    user = _make_user("ws_inactive")
    ws_member = WorkspaceMember.objects.create(workspace=workspace, member=user, role=15, is_active=True)
    pm = ProjectMember.objects.create(project=project, member=user, workspace=workspace, role=15, is_active=True)
    assert set(accessible_issues(user, slug=workspace.slug).values_list("id", flat=True)) == {issue.id}

    ws_member.is_active = False
    ws_member.save(update_fields=["is_active"])
    assert not accessible_issues(user, slug=workspace.slug).exists()

    ws_member.is_active = True
    ws_member.save(update_fields=["is_active"])
    pm.is_active = False
    pm.save(update_fields=["is_active"])
    assert not accessible_issues(user, slug=workspace.slug).exists()

    # Backwards-compatible single-project wrapper still functions
    author_membership = project_membership(author, workspace.slug, project.id)
    assert set(visible_project_issues(author_membership).values_list("id", flat=True)) == {issue.id}


@pytest.mark.parametrize("stale_project_role", [15, 20])
def test_workspace_guest_cap_overrides_stale_higher_project_role(workspace, stale_project_role):
    project = Project.objects.create(
        name="Capped", identifier="CAP", workspace=workspace, guest_view_all_features=False
    )
    author = _make_user("cap_author")
    WorkspaceMember.objects.create(workspace=workspace, member=author, role=15)
    ProjectMember.objects.create(project=project, member=author, workspace=workspace, role=15)

    downgraded = _make_user("cap_guest")
    WorkspaceMember.objects.create(workspace=workspace, member=downgraded, role=5)
    ProjectMember.objects.create(project=project, member=downgraded, workspace=workspace, role=stale_project_role)

    own_issue = _make_issue(project, "Own under cap", creator=downgraded)
    foreign_issue = _make_issue(project, "Foreign under cap", creator=author)
    IssueAssignee.objects.create(issue=foreign_issue, assignee=downgraded, project=project, workspace=workspace)

    # Workspace Guest cannot bypass via stale ProjectMember Member/Admin role or assignment
    assert set(accessible_issues(downgraded, slug=workspace.slug).values_list("id", flat=True)) == {own_issue.id}

    # With guest_view_all_features=True, treated as Guest with view-all enabled
    project.guest_view_all_features = True
    project.save(update_fields=["guest_view_all_features"])
    assert set(accessible_issues(downgraded, slug=workspace.slug).values_list("id", flat=True)) == {
        own_issue.id,
        foreign_issue.id,
    }
