# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""
批量整理端点单元测试（M2 批次二契约 B，2026-12-01）。

覆盖：四字段整体替换、逐项失败隔离（not_found/forbidden）、引用实体项目归属校验、
受限 Guest 可见性、未知字段/空请求 400。
"""

import uuid

import pytest
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APIClient

from plane.app.permissions import ROLE
from plane.db.models import (
    Issue,
    IssueAssignee,
    IssueLabel,
    Label,
    Project,
    ProjectMember,
    State,
    User,
)

pytestmark = [pytest.mark.unit, pytest.mark.django_db]


def make_user(email: str) -> User:
    user = User.objects.create(email=email, username=email, first_name="Test")
    user.set_password("test@123")
    user.save()
    return user


def add_member(project: Project, user: User, role: int = 20) -> ProjectMember:
    return ProjectMember.objects.create(project=project, member=user, role=role)


def make_issue(project: Project, name: str, state: State, created_by: User | None = None) -> Issue:
    issue = Issue.objects.create(project=project, name=name, state=state)
    if created_by is not None:
        issue.created_by = created_by
        issue.save(update_fields=["created_by"], disable_auto_set_user=True)
    return issue


def bulk_url(project: Project) -> str:
    return reverse(
        "project-issues-bulk-edit",
        kwargs={"slug": project.workspace.slug, "project_id": str(project.id)},
    )


def login_client(user: User) -> APIClient:
    client = APIClient()
    client.force_authenticate(user=user)
    return client


@pytest.fixture
def project(workspace, create_user):
    project = Project.objects.create(
        name="Bulk Edit Project",
        workspace=workspace,
        identifier=f"BEP{uuid.uuid4().hex[:6].upper()}",
    )
    add_member(project, create_user, ROLE.ADMIN.value)
    return project


@pytest.fixture
def backlog_state(project):
    state, _ = State.objects.get_or_create(
        project=project,
        name="Backlog",
        defaults={"group": "backlog", "color": "#000000"},
    )
    return state


@pytest.fixture
def progress_state(project):
    return State.objects.create(project=project, name="In Progress", group="started", color="#00ff00")


@pytest.fixture
def bug_label(project):
    return Label.objects.create(project=project, workspace=project.workspace, name="Bug", sort_order=10000)


@pytest.fixture
def urgent_label(project):
    return Label.objects.create(project=project, workspace=project.workspace, name="Urgent", sort_order=10001)


class TestBulkEditHappyPath:
    def test_admin_updates_all_four_fields(
        self, create_user, project, backlog_state, progress_state, bug_label, urgent_label
    ):
        """管理员批量改状态/优先级/负责人/标签：全字段替换语义"""
        admin = create_user
        member = make_user("member1@bep.test")
        add_member(project, member, ROLE.MEMBER.value)
        i1 = make_issue(project, "批量A", backlog_state)
        i2 = make_issue(project, "批量B", backlog_state)

        response = login_client(admin).post(
            bulk_url(project),
            {
                "issue_ids": [str(i1.id), str(i2.id)],
                "fields": {
                    "state_id": str(progress_state.id),
                    "priority": "high",
                    "assignee_ids": [str(member.id)],
                    "label_ids": [str(bug_label.id), str(urgent_label.id)],
                },
            },
            format="json",
        )
        assert response.status_code == status.HTTP_200_OK
        assert response.data["updated"] == 2
        assert response.data["failed"] == []

        i1.refresh_from_db()
        assert i1.state_id == progress_state.id
        assert i1.priority == "high"
        assert set(IssueAssignee.objects.filter(issue=i1).values_list("assignee_id", flat=True)) == {member.id}
        assert set(IssueLabel.objects.filter(issue=i1).values_list("label_id", flat=True)) == {
            bug_label.id,
            urgent_label.id,
        }

    def test_replacement_not_append(self, create_user, project, backlog_state, bug_label, urgent_label):
        """标签再次批量改：旧标签被替换（不是追加）"""
        admin = create_user
        issue = make_issue(project, "替换语义", backlog_state)
        IssueLabel.objects.create(issue=issue, label=bug_label, project=project, workspace=project.workspace)

        response = login_client(admin).post(
            bulk_url(project),
            {"issue_ids": [str(issue.id)], "fields": {"label_ids": [str(urgent_label.id)]}},
            format="json",
        )
        assert response.status_code == status.HTTP_200_OK
        assert set(IssueLabel.objects.filter(issue=issue).values_list("label_id", flat=True)) == {urgent_label.id}


def test_bulk_edit_sets_clears_and_leaves_omitted_dates(session_client, project, backlog_state):
    issue = make_issue(project, "Dates", backlog_state)
    response = session_client.post(
        bulk_url(project),
        {"issue_ids": [str(issue.id)], "fields": {"start_date": "2028-02-29", "target_date": "2028-03-01"}},
        format="json",
    )
    assert response.json() == {"updated": 1, "failed": []}
    issue.refresh_from_db()
    assert issue.start_date.isoformat() == "2028-02-29" and issue.target_date.isoformat() == "2028-03-01"
    response = session_client.post(
        bulk_url(project), {"issue_ids": [str(issue.id)], "fields": {"start_date": None}}, format="json"
    )
    assert response.json() == {"updated": 1, "failed": []}
    issue.refresh_from_db()
    assert issue.start_date is None and issue.target_date.isoformat() == "2028-03-01"


@pytest.mark.parametrize("value", ["2027-02-29", "2028-2-09", "2028-02-09T00:00:00Z", "", 20280209])
def test_invalid_date_rejects_entire_batch(session_client, project, backlog_state, value):
    issue = make_issue(project, "Dates", backlog_state)
    response = session_client.post(
        bulk_url(project),
        {
            "issue_ids": [str(issue.id)],
            "fields": {"priority": "high", "start_date": "2028-02-01", "target_date": value},
        },
        format="json",
    )
    assert response.status_code == 400
    issue.refresh_from_db()
    assert issue.priority == "none" and issue.start_date is None and issue.target_date is None


class TestBulkEditPermissionAndScope:
    def test_restricted_guest_own_issue_ok_others_forbidden(self, project, backlog_state, progress_state):
        """受限 Guest：自己的工作项可改，他人的 403（issue_hidden_from_guest）"""
        owner = make_user("owner@bep.test")
        add_member(project, owner, ROLE.MEMBER.value)
        guest = make_user("guest@bep.test")
        add_member(project, guest, ROLE.GUEST.value)
        own = make_issue(project, "自己的", backlog_state, created_by=guest)
        others = make_issue(project, "他人的", backlog_state, created_by=owner)

        response = login_client(guest).post(
            bulk_url(project),
            {"issue_ids": [str(own.id), str(others.id)], "fields": {"priority": "low"}},
            format="json",
        )
        assert response.status_code == status.HTTP_200_OK
        assert response.data["updated"] == 1
        failed = {f["issue_id"]: f["reason"] for f in response.data["failed"]}
        assert failed[str(others.id)] == "forbidden"
        own.refresh_from_db()
        assert own.priority == "low"
        others.refresh_from_db()
        assert others.priority == "none"

    def test_nonexistent_issue_reported_not_found(self, create_user, project, backlog_state):
        """不存在的 id：不中断整批，单独报 not_found"""
        admin = create_user
        issue = make_issue(project, "存在", backlog_state)
        ghost = uuid.uuid4()

        response = login_client(admin).post(
            bulk_url(project),
            {"issue_ids": [str(issue.id), str(ghost)], "fields": {"priority": "high"}},
            format="json",
        )
        assert response.status_code == status.HTTP_200_OK
        assert response.data["updated"] == 1
        assert response.data["failed"] == [{"issue_id": str(ghost), "reason": "not_found"}]

    def test_unrestricted_guest_can_edit(self, workspace, backlog_state):
        """全功能 Guest（guest_view_all_features=True）可编辑"""
        project = Project.objects.create(
            name="Open Bulk Project",
            workspace=workspace,
            identifier=f"OBP{uuid.uuid4().hex[:6].upper()}",
            guest_view_all_features=True,
        )
        owner = make_user("o@obp.test")
        add_member(project, owner, ROLE.MEMBER.value)
        guest = make_user("g@obp.test")
        add_member(project, guest, ROLE.GUEST.value)
        state = State.objects.create(project=project, name="Backlog", group="backlog", color="#000")
        issue = make_issue(project, "可编辑", state)

        response = login_client(guest).post(
            bulk_url(project),
            {"issue_ids": [str(issue.id)], "fields": {"priority": "medium"}},
            format="json",
        )
        assert response.status_code == status.HTTP_200_OK
        assert response.data["updated"] == 1


class TestBulkEditValidation:
    def test_invalid_state_id_400(self, create_user, project, backlog_state):
        """state 不属于本项目 → 整批 400"""
        other_state = State.objects.create(
            project=Project.objects.create(
                name="Other", workspace=project.workspace, identifier=f"OTR{uuid.uuid4().hex[:6].upper()}"
            ),
            name="Foreign",
            group="started",
            color="#000",
        )
        issue = make_issue(project, "载体", backlog_state)
        response = login_client(create_user).post(
            bulk_url(project),
            {"issue_ids": [str(issue.id)], "fields": {"state_id": str(other_state.id)}},
            format="json",
        )
        assert response.status_code == status.HTTP_400_BAD_REQUEST

    def test_assignee_not_member_400(self, create_user, project, backlog_state):
        """负责人非项目活跃成员 → 400"""
        issue = make_issue(project, "载体", backlog_state)
        outsider = make_user("outsider@bep.test")
        response = login_client(create_user).post(
            bulk_url(project),
            {"issue_ids": [str(issue.id)], "fields": {"assignee_ids": [str(outsider.id)]}},
            format="json",
        )
        assert response.status_code == status.HTTP_400_BAD_REQUEST

    def test_unknown_field_400(self, create_user, project, backlog_state):
        issue = make_issue(project, "载体", backlog_state)
        response = login_client(create_user).post(
            bulk_url(project),
            {"issue_ids": [str(issue.id)], "fields": {"cycle_id": "x"}},
            format="json",
        )
        assert response.status_code == status.HTTP_400_BAD_REQUEST

    def test_invalid_priority_400(self, create_user, project, backlog_state):
        issue = make_issue(project, "载体", backlog_state)
        response = login_client(create_user).post(
            bulk_url(project),
            {"issue_ids": [str(issue.id)], "fields": {"priority": "超高"}},
            format="json",
        )
        assert response.status_code == status.HTTP_400_BAD_REQUEST

    def test_empty_body_400(self, create_user, project, backlog_state):
        response = login_client(create_user).post(bulk_url(project), {"issue_ids": [], "fields": {}}, format="json")
        assert response.status_code == status.HTTP_400_BAD_REQUEST
