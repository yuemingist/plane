# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""
截止日期提醒（M2 通知与提醒，2026-11-30；2026-12-01 补提前量）。

每日扫描未完成工作项：
- 明日截止（target_date == 明天）→ 通知全部负责人（提前量档 due_soon）
- 今日截止（target_date == 今天）→ 通知全部负责人
- 已过期（target_date < 今天）→ 通知全部负责人（每 issue 每日每档最多一条，按 sender+receiver+issue 当日去重）

口径说明：target_date 是无时区 DateField，按实例默认时区（TIME_ZONE）的 localdate 计算
「今天」；通知写入站内信箱（Notification），邮件通知不在此任务范围。
"""

# Third party imports
from datetime import timedelta

# Third party imports
from celery import shared_task
from django.db.models import Q
from django.utils import timezone

# Module imports
from plane.db.models import Issue, IssueAssignee, Notification
from plane.utils.exception_logger import log_exception

SENDER_DUE_TODAY = "in_app:due_date_reminder:due_today"
SENDER_DUE_SOON = "in_app:due_date_reminder:due_soon"
SENDER_OVERDUE = "in_app:due_date_reminder:overdue"


def _reminder_kind(issue, today) -> str:
    """三档提醒口径：明日截止（提前量）/ 今日截止 / 已过期。"""
    if issue.target_date < today:
        return "overdue"
    if issue.target_date == today:
        return "due_today"
    return "due_soon"


def _issue_notification_data(issue, today) -> dict:
    return {
        "issue": {
            "id": str(issue.id),
            "name": str(issue.name),
            "identifier": str(issue.project.identifier),
            "sequence_id": issue.sequence_id,
            "state_name": issue.state.name,
            "state_group": issue.state.group,
            "target_date": str(issue.target_date) if issue.target_date else None,
        },
        "reminder": {"kind": _reminder_kind(issue, today)},
    }


def _notifications_already_sent_today(issue, receiver_id: str, sender: str) -> bool:
    """当日去重：同一 issue+receiver+sender 当天已发过则跳过（任务重跑/重启不重复打扰）。"""
    start_of_day = timezone.now().replace(hour=0, minute=0, second=0, microsecond=0)
    return Notification.objects.filter(
        entity_identifier=issue.id,
        receiver_id=receiver_id,
        sender=sender,
        created_at__gte=start_of_day,
    ).exists()


def due_date_reminder():
    today = timezone.localdate()
    tomorrow = today + timedelta(days=1)
    issues = (
        Issue.issue_objects.filter(
            target_date__isnull=False,
            archived_at__isnull=True,
        )
        .filter(
            # 明日截止（提前量）+ 今日截止 + 已过期；完成/取消组不再打扰
            Q(target_date=today) | Q(target_date=tomorrow) | Q(target_date__lt=today)
        )
        .exclude(state__group__in=["completed", "cancelled"])
        .select_related("project", "state", "project__workspace")
    )

    created = 0
    for issue in issues:
        kind = _reminder_kind(issue, today)
        sender = {"overdue": SENDER_OVERDUE, "due_today": SENDER_DUE_TODAY, "due_soon": SENDER_DUE_SOON}[kind]
        receiver_ids = IssueAssignee.objects.filter(issue=issue, deleted_at__isnull=True).values_list(
            "assignee_id", flat=True
        )
        payload = _issue_notification_data(issue, today)
        title = {
            "overdue": f"工作项已过期: {issue.name}",
            "due_today": f"工作项今日截止: {issue.name}",
            "due_soon": f"工作项明日截止: {issue.name}",
        }[kind]
        for receiver_id in receiver_ids:
            if _notifications_already_sent_today(issue, str(receiver_id), sender):
                continue
            Notification.objects.create(
                workspace=issue.project.workspace,
                project=issue.project,
                sender=sender,
                receiver_id=receiver_id,
                entity_identifier=issue.id,
                entity_name="issue",
                title=title,
                message={
                    "html": f"<p>{title}</p>",
                    "stripped": title,
                },
                data=payload,
            )
            created += 1
    return created


@shared_task
def send_due_date_reminders():
    try:
        return due_date_reminder()
    except Exception as e:
        log_exception(e)
        return 0
