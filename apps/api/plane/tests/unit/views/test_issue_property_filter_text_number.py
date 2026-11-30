# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""
自定义属性筛选深化单元测试（M2 属性贯穿，2026-11-30）。

覆盖：文本属性 contains（大小写不敏感、组内 OR）、数值属性 gt/lt（含区间 AND）、
操作符与属性类型不匹配的防御性空匹配、非数值值行跳过。
"""

import json
import uuid

import pytest
from django.urls import reverse
from rest_framework import status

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


def make_property(project: Project, name: str, property_type: str) -> IssueProperty:
    return IssueProperty.objects.create(
        project=project,
        workspace=project.workspace,
        name=name,
        property_type=property_type,
        settings={},
        is_active=True,
    )


def bind_property(issue_type: IssueType, issue_property: IssueProperty) -> None:
    from plane.db.models import IssueTypeIssueProperty

    IssueTypeIssueProperty.objects.create(issue_type=issue_type, issue_property=issue_property)


def make_issue(project: Project, name: str, type_obj=None) -> Issue:
    state, _ = State.objects.get_or_create(
        project=project,
        name="Backlog",
        defaults={"group": "backlog", "color": "#000000"},
    )
    return Issue.objects.create(project=project, name=name, state=state, type=type_obj)


def set_value(issue: Issue, issue_property: IssueProperty, value) -> IssuePropertyValue:
    return IssuePropertyValue.objects.create(issue=issue, issue_property=issue_property, value=value)


def issues_list_url(project: Project) -> str:
    return reverse("project-issue", kwargs={"slug": project.workspace.slug, "project_id": str(project.id)})


def filters_payload(**conditions) -> str:
    """rich filters JSON：leaf 条件 AND 组合（与前端 TWorkItemFilterExpression 同构）"""
    return json.dumps({"and": [dict([condition]) for condition in conditions.items()]})


# ---------- fixtures ----------


@pytest.fixture
def enabled_project(workspace, create_user):
    project = Project.objects.create(
        name="M2 Filter Project",
        workspace=workspace,
        identifier=f"MFP{uuid.uuid4().hex[:6].upper()}",
    )
    add_member(project, create_user, role=20)
    project.is_issue_type_enabled = True
    project.save(update_fields=["is_issue_type_enabled"])
    return project


@pytest.fixture
def issue_type(enabled_project):
    return make_type(enabled_project.workspace, enabled_project, "Bug")


@pytest.fixture
def text_property(enabled_project):
    return make_property(enabled_project, "调研-文本属性", "text")


@pytest.fixture
def decimal_property(enabled_project):
    return make_property(enabled_project, "调研-数值属性", "decimal")


# ---------- 用例 ----------


class TestCustomPropertyTextContains:
    def test_contains_case_insensitive(self, session_client, enabled_project, issue_type, text_property):
        """contains 命中不区分大小写（Python 侧统一 lower 后匹配）"""
        bind_property(issue_type, text_property)
        hit = make_issue(enabled_project, "命中", type_obj=issue_type)
        set_value(hit, text_property, " quarterly Review 记录 ")
        make_issue(enabled_project, "不命中", type_obj=issue_type)
        set_value(make_issue(enabled_project, "其他值", type_obj=issue_type), text_property, "weekly")

        response = session_client.get(
            issues_list_url(enabled_project),
            {"filters": filters_payload(**{f"customproperty_{text_property.id}__contains": "review"})},
            format="json",
        )
        assert response.status_code == status.HTTP_200_OK
        assert {row["name"] for row in response.data["results"]} == {"命中"}

    def test_contains_multiple_needles_or(self, session_client, enabled_project, issue_type, text_property):
        """同一 contains 条件多取值：组内 OR（任一子串命中）"""
        bind_property(issue_type, text_property)
        make_issue(enabled_project, "含A", type_obj=issue_type)
        set_value(make_issue(enabled_project, "载体A", type_obj=issue_type), text_property, "alpha plan")
        set_value(make_issue(enabled_project, "载体B", type_obj=issue_type), text_property, "beta plan")

        response = session_client.get(
            issues_list_url(enabled_project),
            {"filters": filters_payload(**{f"customproperty_{text_property.id}__contains": ["alpha", "beta"]})},
            format="json",
        )
        assert response.status_code == status.HTTP_200_OK
        assert {row["name"] for row in response.data["results"]} == {"载体A", "载体B"}

    def test_contains_type_mismatch_empty(self, session_client, enabled_project, issue_type, decimal_property):
        """contains 打到数值属性：操作符与类型不匹配 → 空匹配（防御性，不泄露行）"""
        bind_property(issue_type, decimal_property)
        target = make_issue(enabled_project, "数值载体", type_obj=issue_type)
        set_value(target, decimal_property, 42)
        make_issue(enabled_project, "无值", type_obj=issue_type)

        response = session_client.get(
            issues_list_url(enabled_project),
            {"filters": filters_payload(**{f"customproperty_{decimal_property.id}__contains": "42"})},
            format="json",
        )
        assert response.status_code == status.HTTP_200_OK
        assert response.data["results"] == []


class TestCustomPropertyNumberCompare:
    def test_gt_and_lt(self, session_client, enabled_project, issue_type, decimal_property):
        """gt / lt 单条件命中；非数值值行跳过"""
        bind_property(issue_type, decimal_property)
        make_issue(enabled_project, "高值", type_obj=issue_type)
        set_value(make_issue(enabled_project, "载体10", type_obj=issue_type), decimal_property, 10)
        set_value(make_issue(enabled_project, "载体5", type_obj=issue_type), decimal_property, 5)
        set_value(make_issue(enabled_project, "非数值", type_obj=issue_type), decimal_property, "待定")

        response = session_client.get(
            issues_list_url(enabled_project),
            {"filters": filters_payload(**{f"customproperty_{decimal_property.id}__gt": 8})},
            format="json",
        )
        assert response.status_code == status.HTTP_200_OK
        assert {row["name"] for row in response.data["results"]} == {"载体10"}

        response = session_client.get(
            issues_list_url(enabled_project),
            {"filters": filters_payload(**{f"customproperty_{decimal_property.id}__lt": 8})},
            format="json",
        )
        assert response.status_code == status.HTTP_200_OK
        assert {row["name"] for row in response.data["results"]} == {"载体5"}

    def test_range_and(self, session_client, enabled_project, issue_type, decimal_property):
        """同属性 gt+lt 两个条件：AND 语义（区间）"""
        bind_property(issue_type, decimal_property)
        set_value(make_issue(enabled_project, "载体3", type_obj=issue_type), decimal_property, 3)
        set_value(make_issue(enabled_project, "载体5", type_obj=issue_type), decimal_property, 5)
        set_value(make_issue(enabled_project, "载体9", type_obj=issue_type), decimal_property, 9)

        payload = filters_payload(
            **{
                f"customproperty_{decimal_property.id}__gt": 4,
                f"customproperty_{decimal_property.id}__lt": 8,
            }
        )
        response = session_client.get(issues_list_url(enabled_project), {"filters": payload}, format="json")
        assert response.status_code == status.HTTP_200_OK
        assert {row["name"] for row in response.data["results"]} == {"载体5"}

    def test_compare_on_text_property_empty(self, session_client, enabled_project, issue_type, text_property):
        """gt 打到文本属性：空匹配（防御性）"""
        bind_property(issue_type, text_property)
        target = make_issue(enabled_project, "文本载体", type_obj=issue_type)
        set_value(target, text_property, "abc")

        response = session_client.get(
            issues_list_url(enabled_project),
            {"filters": filters_payload(**{f"customproperty_{text_property.id}__gt": 1})},
            format="json",
        )
        assert response.status_code == status.HTTP_200_OK
        assert response.data["results"] == []


class TestMultiValueRegression:
    def test_in_multi_values_or(self, session_client, enabled_project, issue_type, text_property):
        """多值 __in 回归（MultiValueCSVWidget）：同一 leaf 两个值都参与匹配，不再取尾折叠"""
        bind_property(issue_type, text_property)
        set_value(make_issue(enabled_project, "载体A", type_obj=issue_type), text_property, "alpha plan")
        set_value(make_issue(enabled_project, "载体B", type_obj=issue_type), text_property, "beta plan")
        make_issue(enabled_project, "无值", type_obj=issue_type)

        response = session_client.get(
            issues_list_url(enabled_project),
            {"filters": filters_payload(**{f"customproperty_{text_property.id}__in": ["alpha plan", "beta plan"]})},
            format="json",
        )
        assert response.status_code == status.HTTP_200_OK
        assert {row["name"] for row in response.data["results"]} == {"载体A", "载体B"}


class TestMixedConditions:
    def test_text_and_number_cross_property_and(
        self, session_client, enabled_project, issue_type, text_property, decimal_property
    ):
        """跨属性组合：文本 contains AND 数值 gt（组间 AND，同一工作项需同时满足）"""
        bind_property(issue_type, text_property)
        bind_property(issue_type, decimal_property)
        both = make_issue(enabled_project, "双命中载体", type_obj=issue_type)
        set_value(both, text_property, "urgent 需求")
        set_value(both, decimal_property, 7)
        only_text = make_issue(enabled_project, "只文本", type_obj=issue_type)
        set_value(only_text, text_property, "urgent 需求")
        only_number = make_issue(enabled_project, "只数值", type_obj=issue_type)
        set_value(only_number, decimal_property, 9)
        make_issue(enabled_project, "无值", type_obj=issue_type)

        response = session_client.get(
            issues_list_url(enabled_project),
            {
                "filters": filters_payload(
                    **{
                        f"customproperty_{text_property.id}__contains": "urgent",
                        f"customproperty_{decimal_property.id}__gt": 5,
                    }
                )
            },
            format="json",
        )
        assert response.status_code == status.HTTP_200_OK
        assert {row["name"] for row in response.data["results"]} == {"双命中载体"}
