# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""
工作项属性值端点的受限 Guest 可见性单元测试（评审 P0-01，2026-11-29）。

规则：属性值是工作项子资源，受限 Guest（GUEST + guest_view_all_features=False）
的可见性必须与工作项详情一致——仅自己创建的工作项可读（issue_hidden_from_guest）。
"""

import uuid

import pytest
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APIClient

from plane.app.permissions import ROLE
from plane.db.models import (
    Issue,
    IssueProperty,
    IssuePropertyValue,
    IssueType,
    Project,
    ProjectIssueType,
    ProjectMember,
    State,
    User,
    Workspace,
)

pytestmark = [pytest.mark.unit, pytest.mark.django_db]


# ---------- 造数 helpers（与 test_issue_property_penetration.py 同构） ----------


def make_user(email: str) -> User:
    user = User.objects.create(email=email, username=email, first_name="Test")
    user.set_password("test@123")
    user.save()
    return user


def add_member(project: Project, user: User, role: int = 20) -> ProjectMember:
    return ProjectMember.objects.create(project=project, member=user, role=role)


def make_type(workspace: Workspace, project: Project, name: str) -> IssueType:
    issue_type = IssueType.objects.create(workspace=workspace, name=name, is_active=True, level=0)
    ProjectIssueType.objects.create(project=project, issue_type=issue_type, level=0)
    return issue_type


def make_property(project: Project, name: str) -> IssueProperty:
    return IssueProperty.objects.create(
        project=project,
        workspace=project.workspace,
        name=name,
        property_type="text",
        settings={},
        is_active=True,
    )


def bind_property(issue_type: IssueType, issue_property: IssueProperty) -> None:
    from plane.db.models import IssueTypeIssueProperty

    IssueTypeIssueProperty.objects.create(issue_type=issue_type, issue_property=issue_property)


def make_issue(project: Project, name: str, type_obj=None, created_by: User | None = None) -> Issue:
    state, _ = State.objects.get_or_create(
        project=project,
        name="Backlog",
        defaults={"group": "backlog", "color": "#000000"},
    )
    issue = Issue.objects.create(project=project, name=name, state=state, type=type_obj)
    if created_by is not None:
        # BaseModel.save() 默认会把 created_by 覆写为 crum 当前用户（测试上下文为 None），
        # 显式指定创建者必须走 disable_auto_set_user。
        issue.created_by = created_by
        issue.save(update_fields=["created_by"], disable_auto_set_user=True)
    return issue


def set_value(issue: Issue, issue_property: IssueProperty, value) -> IssuePropertyValue:
    return IssuePropertyValue.objects.create(issue=issue, issue_property=issue_property, value=value)


def values_url(project: Project, issue: Issue) -> str:
    return reverse(
        "project-issue-property-values",
        kwargs={"slug": project.workspace.slug, "project_id": str(project.id), "issue_id": str(issue.id)},
    )


def login_client(user: User) -> APIClient:
    client = APIClient()
    client.force_authenticate(user=user)
    return client


# ---------- fixtures ----------


@pytest.fixture
def project(workspace):
    """默认 guest_view_all_features=False：Guest 即受限 Guest。"""
    return Project.objects.create(
        name="Guest Scope Project",
        workspace=workspace,
        identifier=f"GSP{uuid.uuid4().hex[:6].upper()}",
        is_issue_type_enabled=True,
    )


@pytest.fixture
def issue_type(project):
    return make_type(project.workspace, project, "Bug")


@pytest.fixture
def text_property(project):
    prop = make_property(project, "调研-文本属性")
    return prop


# ---------- 用例 ----------


class TestPropertyValueGuestScope:
    """属性值读取必须继承工作项可见性（P0-01 关闭标准）"""

    def test_restricted_guest_cannot_read_others_issue_values(self, project, issue_type, text_property):
        """P0-01 主负例：受限 Guest 读他人工作项属性值 → 403"""
        bind_property(issue_type, text_property)
        owner = make_user("owner@gsp.test")
        add_member(project, owner, ROLE.MEMBER.value)
        guest = make_user("guest@gsp.test")
        add_member(project, guest, ROLE.GUEST.value)
        issue = make_issue(project, "他人的工作项", type_obj=issue_type, created_by=owner)
        set_value(issue, text_property, "机密内容")

        response = login_client(guest).get(values_url(project, issue), format="json")
        assert response.status_code == status.HTTP_403_FORBIDDEN

    def test_restricted_guest_can_read_own_issue_values(self, project, issue_type, text_property):
        """不误伤：受限 Guest 读自己创建的工作项 → 200"""
        bind_property(issue_type, text_property)
        guest = make_user("guest2@gsp.test")
        add_member(project, guest, ROLE.GUEST.value)
        issue = make_issue(project, "自己的工作项", type_obj=issue_type, created_by=guest)
        set_value(issue, text_property, "自己的值")

        response = login_client(guest).get(values_url(project, issue), format="json")
        assert response.status_code == status.HTTP_200_OK
        payload = {str(row["property"]["id"]): row["value"] for row in response.data}
        assert payload[str(text_property.id)] == "自己的值"

    def test_unrestricted_guest_can_read_others_issue_values(self, workspace, issue_type, text_property):
        """不误伤：全功能 Guest（guest_view_all_features=True）读他人 → 200"""
        project = Project.objects.create(
            name="Open Guest Project",
            workspace=workspace,
            identifier=f"OGP{uuid.uuid4().hex[:6].upper()}",
            is_issue_type_enabled=True,
            guest_view_all_features=True,
        )
        owner = make_user("owner2@ogp.test")
        add_member(project, owner, ROLE.MEMBER.value)
        guest = make_user("guest3@ogp.test")
        add_member(project, guest, ROLE.GUEST.value)
        issue_type_2 = make_type(workspace, project, "Bug")
        prop = make_property(project, "调研-文本属性2")
        bind_property(issue_type_2, prop)
        issue = make_issue(project, "他人的工作项", type_obj=issue_type_2, created_by=owner)
        set_value(issue, prop, "内容")

        response = login_client(guest).get(values_url(project, issue), format="json")
        assert response.status_code == status.HTTP_200_OK

    def test_member_can_read_others_issue_values(self, project, issue_type, text_property):
        """不误伤：Member 读他人工作项 → 200"""
        bind_property(issue_type, text_property)
        owner = make_user("owner3@gsp.test")
        add_member(project, owner, ROLE.MEMBER.value)
        member = make_user("member@gsp.test")
        add_member(project, member, ROLE.MEMBER.value)
        issue = make_issue(project, "他人的工作项", type_obj=issue_type, created_by=owner)
        set_value(issue, text_property, "内容")

        response = login_client(member).get(values_url(project, issue), format="json")
        assert response.status_code == status.HTTP_200_OK

    def test_non_member_cannot_read_values(self, project, issue_type, text_property):
        """负例保持：非项目成员 → 403（allow_permission 装饰器层拒绝）"""
        bind_property(issue_type, text_property)
        owner = make_user("owner4@gsp.test")
        add_member(project, owner, ROLE.MEMBER.value)
        outsider = make_user("outsider@gsp.test")
        issue = make_issue(project, "他人的工作项", type_obj=issue_type, created_by=owner)
        set_value(issue, text_property, "机密内容")

        response = login_client(outsider).get(values_url(project, issue), format="json")
        assert response.status_code == status.HTTP_403_FORBIDDEN
