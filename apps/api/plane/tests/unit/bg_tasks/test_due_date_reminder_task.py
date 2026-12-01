# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""
截止日期提醒任务单元测试（M2 通知与提醒，2026-11-30）。

覆盖：今日截止/已过期通知、完成组豁免、未来日期不通知、当日去重、无负责人安全。
"""

from datetime import timedelta

import pytest
from django.utils import timezone

from plane.bgtasks.due_date_reminder_task import (
    SENDER_DUE_SOON,
    SENDER_DUE_TODAY,
    SENDER_OVERDUE,
    due_date_reminder,
)
from plane.db.models import (
    Issue,
    IssueAssignee,
    Notification,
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


def make_issue(project: Project, name: str, state: State, target_date=None) -> Issue:
    return Issue.objects.create(project=project, name=name, state=state, target_date=target_date)


def assign(issue: Issue, user: User) -> IssueAssignee:
    return IssueAssignee.objects.create(
        issue=issue,
        assignee=user,
        project=issue.project,
        workspace=issue.project.workspace,
    )


def notifications_for(user: User, sender: str) -> list[Notification]:
    return list(Notification.objects.filter(receiver=user, sender=sender))


@pytest.fixture
def project(workspace, create_user):
    project = Project.objects.create(
        name="Reminder Project",
        workspace=workspace,
        identifier=f"RMD{str(workspace.id)[:4].upper()}",
    )
    ProjectMember.objects.create(project=project, member=create_user, role=20)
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
def completed_state(project):
    return State.objects.create(project=project, name="Done", group="completed", color="#00ff00")


class TestDueDateReminder:
    def test_due_today_notifies_assignees(self, workspace, create_user, project, backlog_state):
        """今日截止：通知全部负责人，sender 为 due_today"""
        today = timezone.localdate()
        issue = make_issue(project, "今日截止", backlog_state, target_date=today)
        other = make_user("assignee1@rmd.test")
        assign(issue, other)

        created = due_date_reminder()
        assert created == 1
        notes = notifications_for(other, SENDER_DUE_TODAY)
        assert len(notes) == 1
        assert notes[0].entity_identifier == issue.id
        assert notes[0].data["issue"]["target_date"] == str(today)

    def test_overdue_notifies(self, workspace, create_user, project, backlog_state):
        """已过期：sender 为 overdue"""
        issue = make_issue(project, "已过期", backlog_state, target_date=timezone.localdate() - timedelta(days=3))
        other = make_user("assignee2@rmd.test")
        assign(issue, other)

        created = due_date_reminder()
        assert created == 1
        assert len(notifications_for(other, SENDER_OVERDUE)) == 1
        assert notifications_for(other, SENDER_DUE_TODAY) == []

    def test_due_tomorrow_notifies_due_soon(self, create_user, project, backlog_state):
        """提前量：明日截止 → due_soon 档"""
        issue = make_issue(project, "明日截止", backlog_state, target_date=timezone.localdate() + timedelta(days=1))
        receiver = make_user("assignee7@rmd.test")
        assign(issue, receiver)

        assert due_date_reminder() == 1
        notes = notifications_for(receiver, SENDER_DUE_SOON)
        assert len(notes) == 1
        assert notes[0].data["reminder"]["kind"] == "due_soon"

    def test_future_and_completed_ignored(self, create_user, project, backlog_state, completed_state):
        """后天及以后不通知；完成组即使过期也不通知"""
        make_issue(project, "未来", backlog_state, target_date=timezone.localdate() + timedelta(days=2))
        done = make_issue(project, "已完成", completed_state, target_date=timezone.localdate() - timedelta(days=1))
        receiver = make_user("assignee3@rmd.test")
        assign(done, receiver)

        assert due_date_reminder() == 0
        assert Notification.objects.count() == 0

    def test_dedupe_same_day(self, create_user, project, backlog_state):
        """同一天重复执行不重复通知（去重口径）"""
        issue = make_issue(project, "今日截止", backlog_state, target_date=timezone.localdate())
        receiver = make_user("assignee4@rmd.test")
        assign(issue, receiver)

        first = due_date_reminder()
        second = due_date_reminder()
        assert first == 1
        assert second == 0
        assert len(notifications_for(receiver, SENDER_DUE_TODAY)) == 1

    def test_no_assignee_safe(self, project, backlog_state):
        """无负责人的到期项：不建通知、不报错"""
        make_issue(project, "无负责人", backlog_state, target_date=timezone.localdate())
        assert due_date_reminder() == 0
        assert Notification.objects.count() == 0

    def test_multiple_assignees_each_notified(self, create_user, project, backlog_state):
        """多负责人各收一条"""
        issue = make_issue(project, "多人", backlog_state, target_date=timezone.localdate())
        u1 = make_user("a5@rmd.test")
        u2 = make_user("a6@rmd.test")
        assign(issue, u1)
        assign(issue, u2)

        assert due_date_reminder() == 2
        assert len(notifications_for(u1, SENDER_DUE_TODAY)) == 1
        assert len(notifications_for(u2, SENDER_DUE_TODAY)) == 1
