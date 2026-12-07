# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from datetime import datetime, timedelta, timezone as dt_timezone
from unittest.mock import MagicMock, patch
from uuid import uuid4

import pytest
from django.db import OperationalError
from django.utils import timezone

from plane.bgtasks.due_date_reminder_task import (
    LEASE_DURATION,
    PHASE_LEASE_PRE_SMTP,
    PHASE_SMTP_SUBMITTING,
    SENDER_DUE_SOON,
    SENDER_DUE_TODAY,
    SENDER_OVERDUE,
    SMTP_TIMEOUT_SECONDS,
    _cas_update_delivery,
    _default_send_email,
    claim_due_date_email_deliveries,
    due_date_reminder,
    process_due_date_email_outbox,
)
from plane.db.models import (
    DueDateReminderDelivery,
    Intake,
    IntakeIssue,
    Issue,
    IssueAssignee,
    Notification,
    Profile,
    Project,
    ProjectDueDateReminderSetting,
    ProjectMember,
    ReminderChannel,
    ReminderDeliveryStatus,
    ReminderKind,
    State,
    StateGroup,
    User,
    UserNotificationPreference,
    WorkspaceMember,
)
from plane.db.models.intake import IntakeIssueStatus

pytestmark = [pytest.mark.unit, pytest.mark.django_db]


def make_user(email: str, *, is_active=True, is_bot=False, language="en") -> User:
    uid = uuid4().hex[:8]
    user = User.objects.create(
        email=email,
        username=f"{email.split('@')[0]}_{uid}",
        first_name="Test",
        is_active=is_active,
        is_bot=is_bot,
    )
    user.set_password("test@123")
    user.save()
    Profile.objects.update_or_create(user=user, defaults={"language": language})
    return user


def add_member(workspace, project: Project, user: User, *, role=15, ws_active=True, pm_active=True):
    WorkspaceMember.objects.update_or_create(
        workspace=workspace,
        member=user,
        defaults={"role": role, "is_active": ws_active},
    )
    ProjectMember.objects.update_or_create(
        workspace=workspace,
        project=project,
        member=user,
        defaults={"role": role, "is_active": pm_active},
    )


def make_issue(
    project: Project, name: str, state: State, target_date=None, *, created_by=None, is_draft=False
) -> Issue:
    issue = Issue(
        project=project,
        workspace=project.workspace,
        name=name,
        state=state,
        target_date=target_date,
        is_draft=is_draft,
    )
    issue.save(created_by_id=created_by.id if created_by else None)
    return issue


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
        timezone="UTC",
    )
    ProjectMember.objects.create(project=project, workspace=workspace, member=create_user, role=20, is_active=True)
    ProjectDueDateReminderSetting.objects.create(
        workspace=workspace,
        project=project,
        enabled=True,
        lead_days=1,
        in_app_enabled=True,
        email_enabled=False,
    )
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
    def test_disabled_project_produces_no_reminders(self, workspace, project, backlog_state):
        ProjectDueDateReminderSetting.objects.filter(project=project).update(enabled=False)
        receiver = make_user("disabled@rmd.test")
        add_member(workspace, project, receiver, role=15)
        issue = make_issue(project, "Disabled", backlog_state, target_date=timezone.localdate())
        assign(issue, receiver)

        assert due_date_reminder() == 0
        assert Notification.objects.count() == 0

    def test_due_today_and_lead_days_configurable(self, workspace, project, backlog_state):
        ProjectDueDateReminderSetting.objects.filter(project=project).update(lead_days=3)
        today = timezone.localdate()
        receiver = make_user("lead3@rmd.test")
        add_member(workspace, project, receiver, role=15)

        i_due_soon = make_issue(project, "3 days", backlog_state, target_date=today + timedelta(days=3))
        i_due_2 = make_issue(project, "2 days", backlog_state, target_date=today + timedelta(days=2))
        i_due_today = make_issue(project, "Today", backlog_state, target_date=today)
        i_overdue_1 = make_issue(project, "Overdue 1", backlog_state, target_date=today - timedelta(days=1))
        i_overdue_5 = make_issue(project, "Overdue 5", backlog_state, target_date=today - timedelta(days=5))
        for item in (i_due_soon, i_due_2, i_due_today, i_overdue_1, i_overdue_5):
            assign(item, receiver)

        assert due_date_reminder() == 3
        assert [n.entity_identifier for n in notifications_for(receiver, SENDER_DUE_SOON)] == [i_due_soon.id]
        assert [n.entity_identifier for n in notifications_for(receiver, SENDER_DUE_TODAY)] == [i_due_today.id]
        assert [n.entity_identifier for n in notifications_for(receiver, SENDER_OVERDUE)] == [i_overdue_1.id]

    def test_future_completed_draft_archived_triage_ignored(self, workspace, project, backlog_state, completed_state):
        today = timezone.localdate()
        receiver = make_user("ignore@rmd.test")
        add_member(workspace, project, receiver, role=15)
        cancelled = State.objects.create(project=project, name="Cancelled", group="cancelled", color="#999999")
        triage = State.all_state_objects.create(project=project, name="Triage", group=StateGroup.TRIAGE.value)
        intake = Intake.objects.create(project=project, workspace=workspace, name="Default", is_default=True)

        i_done = make_issue(project, "Done", completed_state, target_date=today)
        i_cancel = make_issue(project, "Cancel", cancelled, target_date=today)
        i_draft = make_issue(project, "Draft", backlog_state, target_date=today, is_draft=True)
        i_archived = make_issue(project, "Archived", backlog_state, target_date=today)
        Issue.objects.filter(pk=i_archived.pk).update(archived_at=timezone.now())
        i_triage = make_issue(project, "Triage", triage, target_date=today)
        i_pending = make_issue(project, "Pending Intake", backlog_state, target_date=today)
        IntakeIssue.objects.create(
            project=project,
            workspace=workspace,
            intake=intake,
            issue=i_pending,
            status=IntakeIssueStatus.PENDING.value,
        )
        for item in (i_done, i_cancel, i_draft, i_archived, i_triage, i_pending):
            assign(item, receiver)

        assert due_date_reminder() == 0
        assert Notification.objects.count() == 0

    def test_project_timezone_cross_midnight_accuracy(self, workspace, create_user):
        # At 2026-12-08 15:00 UTC:
        # - Pacific/Honolulu (UTC-10) is 2026-12-08 05:00 -> local today = 2026-12-08
        # - Pacific/Kiritimati (UTC+14) is 2026-12-09 05:00 -> local today = 2026-12-09
        fixed_now = datetime(2026, 12, 8, 15, 0, tzinfo=dt_timezone.utc)

        p_west = Project.objects.create(name="West", identifier="WST", workspace=workspace, timezone="Pacific/Honolulu")
        p_east = Project.objects.create(
            name="East", identifier="EST", workspace=workspace, timezone="Pacific/Kiritimati"
        )
        ProjectDueDateReminderSetting.objects.create(workspace=workspace, project=p_west, enabled=True, lead_days=1)
        ProjectDueDateReminderSetting.objects.create(workspace=workspace, project=p_east, enabled=True, lead_days=1)

        s_west = State.objects.create(project=p_west, name="Todo", group="unstarted", color="#000000")
        s_east = State.objects.create(project=p_east, name="Todo", group="unstarted", color="#000000")

        user = make_user("tz@rmd.test")
        add_member(workspace, p_west, user, role=15)
        add_member(workspace, p_east, user, role=15)

        target = datetime(2026, 12, 9, tzinfo=dt_timezone.utc).date()
        issue_west = make_issue(p_west, "West Tomorrow", s_west, target_date=target)
        issue_east = make_issue(p_east, "East Today", s_east, target_date=target)
        assign(issue_west, user)
        assign(issue_east, user)

        with patch("plane.bgtasks.due_date_reminder_task.timezone.now", return_value=fixed_now):
            created = due_date_reminder()

        assert created == 2
        assert [n.entity_identifier for n in notifications_for(user, SENDER_DUE_SOON)] == [issue_west.id]
        assert [n.entity_identifier for n in notifications_for(user, SENDER_DUE_TODAY)] == [issue_east.id]

    def test_idempotent_rerun_and_reschedule_retriggers(self, workspace, project, backlog_state):
        today = timezone.localdate()
        user = make_user("dedupe@rmd.test")
        add_member(workspace, project, user, role=15)
        issue = make_issue(project, "<script>alert(1)</script>", backlog_state, target_date=today + timedelta(days=1))
        assign(issue, user)

        assert due_date_reminder() == 1
        assert due_date_reminder() == 0
        notes = notifications_for(user, SENDER_DUE_SOON)
        assert len(notes) == 1
        assert "&lt;script&gt;alert(1)&lt;/script&gt;" in notes[0].message["html"]
        assert "<script>" not in notes[0].message["html"]

        # Reschedule target_date to today -> triggers due_today for new target_date
        Issue.objects.filter(pk=issue.pk).update(target_date=today)
        assert due_date_reminder() == 1
        assert len(notifications_for(user, SENDER_DUE_TODAY)) == 1

    def test_acl_filters_removed_inactive_bot_and_restricted_guest(
        self, workspace, create_user, project, backlog_state
    ):
        today = timezone.localdate()
        project.guest_view_all_features = False
        project.save(update_fields=["guest_view_all_features"])

        active_member = make_user("member@rmd.test")
        removed_member = make_user("removed@rmd.test")
        inactive_user = make_user("inactive@rmd.test", is_active=False)
        bot_user = make_user("bot@rmd.test", is_bot=True)
        guest_user = make_user("guest@rmd.test")

        add_member(workspace, project, active_member, role=15)
        add_member(workspace, project, removed_member, role=15, pm_active=False)
        add_member(workspace, project, inactive_user, role=15)
        add_member(workspace, project, bot_user, role=15)
        add_member(workspace, project, guest_user, role=5)

        foreign_issue = make_issue(project, "Foreign", backlog_state, target_date=today, created_by=create_user)
        guest_own_issue = make_issue(project, "Guest Own", backlog_state, target_date=today, created_by=guest_user)

        for u in (active_member, removed_member, inactive_user, bot_user, guest_user):
            assign(foreign_issue, u)
        assign(guest_own_issue, guest_user)

        created = due_date_reminder()
        assert created == 2
        assert len(notifications_for(active_member, SENDER_DUE_TODAY)) == 1
        assert notifications_for(removed_member, SENDER_DUE_TODAY) == []
        assert notifications_for(inactive_user, SENDER_DUE_TODAY) == []
        assert notifications_for(bot_user, SENDER_DUE_TODAY) == []
        guest_notes = notifications_for(guest_user, SENDER_DUE_TODAY)
        assert [n.entity_identifier for n in guest_notes] == [guest_own_issue.id]

    def test_email_channel_respects_preference_and_smtp_fallback(self, workspace, project, backlog_state):
        today = timezone.localdate()
        ProjectDueDateReminderSetting.objects.filter(project=project).update(email_enabled=True, in_app_enabled=True)

        opted_in = make_user("optin@rmd.test", language="zh-CN")
        opted_out = make_user("optout@rmd.test")
        add_member(workspace, project, opted_in, role=15)
        add_member(workspace, project, opted_out, role=15)
        UserNotificationPreference.objects.create(user=opted_in, due_date_reminder_email=True)
        UserNotificationPreference.objects.create(user=opted_out, due_date_reminder_email=False)

        issue = make_issue(project, "Email Test", backlog_state, target_date=today)
        assign(issue, opted_in)
        assign(issue, opted_out)

        # 1. SMTP unconfigured -> safely skips email, in-app still succeeds
        with patch(
            "plane.bgtasks.due_date_reminder_task.get_email_configuration",
            return_value=("", "", "", 587, "1", "0", "Team <a@b.c>"),
        ):
            sent_emails = []
            assert due_date_reminder(email_sender=sent_emails.append) == 2
            assert sent_emails == []
            assert DueDateReminderDelivery.objects.filter(channel=ReminderChannel.EMAIL).count() == 0

        # 2. SMTP configured -> sends only to opted_in, and rerun sends 0
        with patch(
            "plane.bgtasks.due_date_reminder_task.get_email_configuration",
            return_value=("smtp.test", "user", "pass", 587, "1", "0", "Team <a@b.c>"),
        ):
            sent_emails = []
            assert due_date_reminder(email_sender=sent_emails.append) == 0  # in-app already sent above
            assert len(sent_emails) == 1
            assert sent_emails[0].to == ["optin@rmd.test"]
            assert (
                DueDateReminderDelivery.objects.filter(
                    recipient=opted_in, channel=ReminderChannel.EMAIL, status=ReminderDeliveryStatus.SENT
                ).count()
                == 1
            )
            assert due_date_reminder(email_sender=sent_emails.append) == 0
            assert len(sent_emails) == 1

    def test_email_failure_isolation_retry_and_unknown_guard(self, workspace, project, backlog_state):
        today = timezone.localdate()
        ProjectDueDateReminderSetting.objects.filter(project=project).update(email_enabled=True, in_app_enabled=False)

        u_pre_fail = make_user("prefail@rmd.test")
        u_ambig = make_user("ambig@rmd.test")
        u_ok = make_user("ok@rmd.test")
        for u in (u_pre_fail, u_ambig, u_ok):
            add_member(workspace, project, u, role=15)
            UserNotificationPreference.objects.create(user=u, due_date_reminder_email=True)

        issue = make_issue(project, "Multi Email", backlog_state, target_date=today)
        for u in (u_pre_fail, u_ambig, u_ok):
            assign(issue, u)

        def flaky_sender(msg):
            if msg.to == ["prefail@rmd.test"]:
                raise ConnectionRefusedError("smtp down")
            if msg.to == ["ambig@rmd.test"]:
                raise RuntimeError("socket dropped after DATA")

        with patch(
            "plane.bgtasks.due_date_reminder_task.get_email_configuration",
            return_value=("smtp.test", "u", "p", 587, "1", "0", "Team <a@b.c>"),
        ):
            due_date_reminder(email_sender=flaky_sender)

        d_pre = DueDateReminderDelivery.objects.get(recipient=u_pre_fail, channel=ReminderChannel.EMAIL)
        d_ambig = DueDateReminderDelivery.objects.get(recipient=u_ambig, channel=ReminderChannel.EMAIL)
        d_ok = DueDateReminderDelivery.objects.get(recipient=u_ok, channel=ReminderChannel.EMAIL)

        assert d_pre.status == ReminderDeliveryStatus.FAILED
        assert d_pre.next_retry_at is not None
        assert d_ambig.status == ReminderDeliveryStatus.UNKNOWN
        assert d_ok.status == ReminderDeliveryStatus.SENT

        # Make pre-send failed row eligible for retry; ambiguous UNKNOWN row must NOT be retried!
        DueDateReminderDelivery.objects.filter(pk=d_pre.pk).update(next_retry_at=timezone.now() - timedelta(seconds=1))
        retried_to = []
        with patch(
            "plane.bgtasks.due_date_reminder_task.get_email_configuration",
            return_value=("smtp.test", "u", "p", 587, "1", "0", "Team <a@b.c>"),
        ):
            process_due_date_email_outbox(email_sender=lambda msg: retried_to.extend(msg.to))

        assert retried_to == ["prefail@rmd.test"]
        d_pre.refresh_from_db()
        d_ambig.refresh_from_db()
        assert d_pre.status == ReminderDeliveryStatus.SENT
        assert d_ambig.status == ReminderDeliveryStatus.UNKNOWN

    def test_email_revalidates_before_send_and_lease_claim_is_exclusive(self, workspace, project, backlog_state):
        today = timezone.localdate()
        ProjectDueDateReminderSetting.objects.filter(project=project).update(email_enabled=True, in_app_enabled=False)
        user = make_user("revoke@rmd.test")
        add_member(workspace, project, user, role=15)
        UserNotificationPreference.objects.create(user=user, due_date_reminder_email=True)
        issue = make_issue(project, "Revoked", backlog_state, target_date=today)
        assign(issue, user)

        # Create PENDING row directly via claim test
        delivery = DueDateReminderDelivery.objects.create(
            workspace=workspace,
            project=project,
            issue=issue,
            recipient=user,
            kind=ReminderKind.DUE_TODAY,
            target_date=today,
            occurrence_day=today,
            channel=ReminderChannel.EMAIL,
            status=ReminderDeliveryStatus.PENDING,
            next_retry_at=timezone.now(),
        )
        claimed_first = claim_due_date_email_deliveries(batch_size=10)
        claimed_second = claim_due_date_email_deliveries(batch_size=10)
        assert len(claimed_first) == 1
        assert claimed_second == []

        # Remove project membership before send -> revalidation cancels without sending
        ProjectMember.objects.filter(project=project, member=user).update(is_active=False)
        sent = []
        with patch(
            "plane.bgtasks.due_date_reminder_task.get_email_configuration",
            return_value=("smtp.test", "u", "p", 587, "1", "0", "Team <a@b.c>"),
        ):
            from plane.bgtasks.due_date_reminder_task import deliver_due_date_email

            outcome = deliver_due_date_email(*claimed_first[0], email_sender=sent.append)
        assert outcome == ReminderDeliveryStatus.CANCELLED
        assert sent == []
        delivery.refresh_from_db()
        assert delivery.status == ReminderDeliveryStatus.CANCELLED


@pytest.mark.unit
@pytest.mark.django_db(transaction=True)
def test_concurrent_workers_in_app_and_email_claim_are_race_safe(workspace, create_user):
    from concurrent.futures import ThreadPoolExecutor
    from django.db import connections

    project = Project.objects.create(name="Race", workspace=workspace, identifier=f"RC{str(workspace.id)[:4].upper()}")
    ProjectMember.objects.create(project=project, workspace=workspace, member=create_user, role=20, is_active=True)
    ProjectDueDateReminderSetting.objects.create(
        workspace=workspace,
        project=project,
        enabled=True,
        lead_days=1,
        in_app_enabled=True,
        email_enabled=True,
    )
    state = State.objects.create(project=project, name="Todo", group="unstarted", color="#000000")
    user = make_user("race@rmd.test")
    add_member(workspace, project, user, role=15)
    UserNotificationPreference.objects.create(user=user, due_date_reminder_email=True)
    today = timezone.localdate()
    issue = make_issue(project, "Race item", state, target_date=today, created_by=create_user)
    assign(issue, user)

    def run_worker(_idx):
        connections.close_all()
        try:
            with patch(
                "plane.bgtasks.due_date_reminder_task.get_email_configuration",
                return_value=("", "", "", 587, "1", "0", "Team <a@b.c>"),
            ):
                return due_date_reminder()
        finally:
            connections.close_all()

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(run_worker, range(2)))

    assert sum(results) == 1
    assert Notification.objects.filter(receiver=user, entity_identifier=issue.id).count() == 1
    assert (
        DueDateReminderDelivery.objects.filter(
            issue=issue, recipient=user, channel=ReminderChannel.IN_APP
        ).count()
        == 1
    )


def test_email_retry_cancels_when_crossed_midnight_or_lead_days_changed(workspace, create_user):
    project = Project.objects.create(
        name="Window",
        workspace=workspace,
        identifier=f"WN{str(workspace.id)[:4].upper()}",
        timezone="UTC",
    )
    ProjectMember.objects.create(project=project, workspace=workspace, member=create_user, role=20, is_active=True)
    setting = ProjectDueDateReminderSetting.objects.create(
        workspace=workspace,
        project=project,
        enabled=True,
        lead_days=3,
        in_app_enabled=False,
        email_enabled=True,
    )
    state = State.objects.create(project=project, name="Todo", group="unstarted", color="#000000")
    user = make_user("window@rmd.test")
    add_member(workspace, project, user, role=15)
    UserNotificationPreference.objects.create(user=user, due_date_reminder_email=True)

    day_one_now = datetime(2026, 12, 8, 23, 55, tzinfo=dt_timezone.utc)
    day_one = day_one_now.date()
    issue_today = make_issue(project, "Today item", state, target_date=day_one, created_by=create_user)
    issue_soon = make_issue(
        project, "Soon item", state, target_date=day_one + timedelta(days=3), created_by=create_user
    )
    assign(issue_today, user)
    assign(issue_soon, user)

    d_today = DueDateReminderDelivery.objects.create(
        workspace=workspace,
        project=project,
        issue=issue_today,
        recipient=user,
        kind=ReminderKind.DUE_TODAY,
        target_date=day_one,
        occurrence_day=day_one,
        channel=ReminderChannel.EMAIL,
        status=ReminderDeliveryStatus.FAILED,
        next_retry_at=day_one_now,
    )
    d_soon = DueDateReminderDelivery.objects.create(
        workspace=workspace,
        project=project,
        issue=issue_soon,
        recipient=user,
        kind=ReminderKind.DUE_SOON,
        target_date=day_one + timedelta(days=3),
        occurrence_day=day_one + timedelta(days=3),
        channel=ReminderChannel.EMAIL,
        status=ReminderDeliveryStatus.PENDING,
        next_retry_at=day_one_now,
    )

    # Admin changes lead_days from 3 -> 1, and clock crosses midnight into Dec 9
    setting.lead_days = 1
    setting.save(update_fields=["lead_days"])
    day_two_now = datetime(2026, 12, 9, 0, 5, tzinfo=dt_timezone.utc)

    sent = []
    with (
        patch("plane.bgtasks.due_date_reminder_task.timezone.now", return_value=day_two_now),
        patch(
            "plane.bgtasks.due_date_reminder_task.get_email_configuration",
            return_value=("smtp.test", "u", "p", 587, "1", "0", "Team <a@b.c>"),
        ),
    ):
        stats = process_due_date_email_outbox(email_sender=sent.append)

    assert sent == []
    assert stats["cancelled"] == 2
    d_today.refresh_from_db()
    d_soon.refresh_from_db()
    assert d_today.status == ReminderDeliveryStatus.CANCELLED
    assert d_today.error_code == "window_mismatch"
    assert d_soon.status == ReminderDeliveryStatus.CANCELLED
    assert d_soon.error_code == "window_mismatch"


def test_invalid_smtp_config_isolates_email_without_blocking_in_app(workspace, create_user):
    project = Project.objects.create(
        name="BadSMTP",
        workspace=workspace,
        identifier=f"BS{str(workspace.id)[:4].upper()}",
        timezone="UTC",
    )
    ProjectMember.objects.create(project=project, workspace=workspace, member=create_user, role=20, is_active=True)
    ProjectDueDateReminderSetting.objects.create(
        workspace=workspace,
        project=project,
        enabled=True,
        lead_days=1,
        in_app_enabled=True,
        email_enabled=True,
    )
    state = State.objects.create(project=project, name="Todo", group="unstarted", color="#000000")
    user = make_user("badsmtp@rmd.test")
    add_member(workspace, project, user, role=15)
    UserNotificationPreference.objects.create(user=user, due_date_reminder_email=True)
    today = timezone.localdate()
    issue = make_issue(project, "Still gets in-app", state, target_date=today, created_by=create_user)
    assign(issue, user)

    # 1. Invalid EMAIL_PORT string must not raise or block in-app notifications
    with patch(
        "plane.bgtasks.due_date_reminder_task.get_email_configuration",
        return_value=("smtp.test", "u", "p", "not-a-port", "1", "0", "Team <a@b.c>"),
    ):
        created = due_date_reminder()

    assert created == 1
    assert len(notifications_for(user, SENDER_DUE_TODAY)) == 1
    email_row = DueDateReminderDelivery.objects.get(issue=issue, recipient=user, channel=ReminderChannel.EMAIL)
    assert email_row.status == ReminderDeliveryStatus.FAILED
    assert email_row.error_code == "smtp_config_invalid"

    # 2. Exception from get_email_configuration() itself also leaves in-app intact
    issue2 = make_issue(project, "Second in-app", state, target_date=today, created_by=create_user)
    assign(issue2, user)
    with patch(
        "plane.bgtasks.due_date_reminder_task.get_email_configuration",
        side_effect=RuntimeError("decrypt failed"),
    ):
        created2 = due_date_reminder()

    assert created2 == 1
    assert Notification.objects.filter(receiver=user, entity_identifier=issue2.id).count() == 1


def test_per_item_lease_prevents_earlier_timeout_from_tainting_unattempted_rows_and_sets_timeout(
    workspace, create_user
):
    project = Project.objects.create(
        name="Lease",
        workspace=workspace,
        identifier=f"LS{str(workspace.id)[:4].upper()}",
        timezone="UTC",
    )
    ProjectMember.objects.create(project=project, workspace=workspace, member=create_user, role=20, is_active=True)
    ProjectDueDateReminderSetting.objects.create(
        workspace=workspace,
        project=project,
        enabled=True,
        lead_days=1,
        in_app_enabled=False,
        email_enabled=True,
    )
    state = State.objects.create(project=project, name="Todo", group="unstarted", color="#000000")
    u1 = make_user("slow1@rmd.test")
    u2 = make_user("fast2@rmd.test")
    for u in (u1, u2):
        add_member(workspace, project, u, role=15)
        UserNotificationPreference.objects.create(user=u, due_date_reminder_email=True)

    base_now = datetime(2026, 12, 8, 10, 0, tzinfo=dt_timezone.utc)
    today = base_now.date()
    issue = make_issue(project, "Serial lease", state, target_date=today, created_by=create_user)
    assign(issue, u1)
    assign(issue, u2)

    d1 = DueDateReminderDelivery.objects.create(
        workspace=workspace,
        project=project,
        issue=issue,
        recipient=u1,
        kind=ReminderKind.DUE_TODAY,
        target_date=today,
        occurrence_day=today,
        channel=ReminderChannel.EMAIL,
        status=ReminderDeliveryStatus.PENDING,
        next_retry_at=base_now,
    )
    d2 = DueDateReminderDelivery.objects.create(
        workspace=workspace,
        project=project,
        issue=issue,
        recipient=u2,
        kind=ReminderKind.DUE_TODAY,
        target_date=today,
        occurrence_day=today,
        channel=ReminderChannel.EMAIL,
        status=ReminderDeliveryStatus.PENDING,
        next_retry_at=base_now,
    )

    clock = {"now": base_now}

    def fake_now():
        return clock["now"]

    def slow_then_fast_sender(msg):
        if msg.to == ["slow1@rmd.test"]:
            # While u1 is claimed and sending, u2 must still be PENDING (not pre-claimed)
            assert DueDateReminderDelivery.objects.get(pk=d2.pk).status == ReminderDeliveryStatus.PENDING
            # Simulate a stall exceeding LEASE_DURATION before ambiguous timeout
            clock["now"] = base_now + LEASE_DURATION + timedelta(seconds=30)
            raise TimeoutError("smtp read timed out")
        assert DueDateReminderDelivery.objects.get(pk=d1.pk).status == ReminderDeliveryStatus.UNKNOWN
        assert DueDateReminderDelivery.objects.get(pk=d2.pk).status == ReminderDeliveryStatus.PROCESSING

    with (
        patch("plane.bgtasks.due_date_reminder_task.timezone.now", side_effect=fake_now),
        patch(
            "plane.bgtasks.due_date_reminder_task.get_email_configuration",
            return_value=("smtp.test", "u", "p", 587, "1", "0", "Team <a@b.c>"),
        ),
    ):
        stats = process_due_date_email_outbox(email_sender=slow_then_fast_sender)

    d1.refresh_from_db()
    d2.refresh_from_db()
    assert stats["claimed"] == 2
    assert d1.status == ReminderDeliveryStatus.UNKNOWN
    assert d2.status == ReminderDeliveryStatus.SENT

    # Verify _default_send_email passes an explicit finite timeout to get_connection
    with patch("plane.bgtasks.due_date_reminder_task.get_connection") as mock_conn:
        mock_conn.return_value.send_messages.return_value = 1
        _default_send_email(
            object(),
            {
                "host": "smtp.test",
                "port": 587,
                "username": "u",
                "password": "p",
                "use_tls": True,
                "use_ssl": False,
            },
        )
        assert mock_conn.call_args.kwargs["timeout"] == SMTP_TIMEOUT_SECONDS


def test_pre_smtp_crash_recovers_for_retry_while_in_smtp_crash_marks_unknown(workspace, create_user):
    project = Project.objects.create(
        name="CrashPhase",
        workspace=workspace,
        identifier=f"CP{str(workspace.id)[:4].upper()}",
        timezone="UTC",
    )
    ProjectMember.objects.create(project=project, workspace=workspace, member=create_user, role=20, is_active=True)
    ProjectDueDateReminderSetting.objects.create(
        workspace=workspace,
        project=project,
        enabled=True,
        lead_days=1,
        in_app_enabled=False,
        email_enabled=True,
    )
    state = State.objects.create(project=project, name="Todo", group="unstarted", color="#000000")
    u_pre = make_user("precrash@rmd.test")
    u_in_smtp = make_user("insmtpcrash@rmd.test")
    for u in (u_pre, u_in_smtp):
        add_member(workspace, project, u, role=15)
        UserNotificationPreference.objects.create(user=u, due_date_reminder_email=True)

    t0 = datetime(2026, 12, 8, 10, 0, tzinfo=dt_timezone.utc)
    today = t0.date()
    issue = make_issue(project, "Crash test", state, target_date=today, created_by=create_user)
    assign(issue, u_pre)
    assign(issue, u_in_smtp)

    d_pre = DueDateReminderDelivery.objects.create(
        workspace=workspace,
        project=project,
        issue=issue,
        recipient=u_pre,
        kind=ReminderKind.DUE_TODAY,
        target_date=today,
        occurrence_day=today,
        channel=ReminderChannel.EMAIL,
        status=ReminderDeliveryStatus.PENDING,
        next_retry_at=t0,
    )
    d_in_smtp = DueDateReminderDelivery.objects.create(
        workspace=workspace,
        project=project,
        issue=issue,
        recipient=u_in_smtp,
        kind=ReminderKind.DUE_TODAY,
        target_date=today,
        occurrence_day=today,
        channel=ReminderChannel.EMAIL,
        status=ReminderDeliveryStatus.PENDING,
        next_retry_at=t0,
    )

    # 1. Claim d_pre lease and simulate process crash BEFORE entering SMTP submission
    with patch("plane.bgtasks.due_date_reminder_task.timezone.now", return_value=t0):
        claimed_pre = claim_due_date_email_deliveries(batch_size=1)
        assert len(claimed_pre) == 1
        d_pre.refresh_from_db()
        assert d_pre.status == ReminderDeliveryStatus.PROCESSING
        assert d_pre.error_code == PHASE_LEASE_PRE_SMTP

        # Simulate d_in_smtp having already entered SMTP submission before crashing
        claimed_in = claim_due_date_email_deliveries(batch_size=1)
        assert len(claimed_in) == 1
        DueDateReminderDelivery.objects.filter(pk=d_in_smtp.pk).update(error_code=PHASE_SMTP_SUBMITTING)

    # 2. Advance past LEASE_DURATION and run outbox recovery + delivery
    t1 = t0 + LEASE_DURATION + timedelta(seconds=10)
    sent_to = []
    with (
        patch("plane.bgtasks.due_date_reminder_task.timezone.now", return_value=t1),
        patch(
            "plane.bgtasks.due_date_reminder_task.get_email_configuration",
            return_value=("smtp.test", "u", "p", 587, "1", "0", "Team <a@b.c>"),
        ),
    ):
        stats = process_due_date_email_outbox(email_sender=lambda msg: sent_to.extend(msg.to))

    d_pre.refresh_from_db()
    d_in_smtp.refresh_from_db()
    assert sent_to == ["precrash@rmd.test"]
    assert stats["sent"] == 1
    assert d_pre.status == ReminderDeliveryStatus.SENT
    assert d_pre.attempt_count == 2
    assert d_in_smtp.status == ReminderDeliveryStatus.UNKNOWN
    assert d_in_smtp.error_code == "lease_expired"


def test_phase_cas_operational_error_closes_connection_skips_send_and_retries_safely(workspace, create_user):
    project = Project.objects.create(
        name="PhaseCAS",
        workspace=workspace,
        identifier=f"PC{str(workspace.id)[:4].upper()}",
        timezone="UTC",
    )
    ProjectMember.objects.create(project=project, workspace=workspace, member=create_user, role=20, is_active=True)
    ProjectDueDateReminderSetting.objects.create(
        workspace=workspace,
        project=project,
        enabled=True,
        lead_days=1,
        in_app_enabled=False,
        email_enabled=True,
    )
    state = State.objects.create(project=project, name="Todo", group="unstarted", color="#000000")
    user = make_user("phasecas@rmd.test")
    add_member(workspace, project, user, role=15)
    UserNotificationPreference.objects.create(user=user, due_date_reminder_email=True)

    t0 = datetime(2026, 12, 8, 10, 0, tzinfo=dt_timezone.utc)
    today = t0.date()
    issue = make_issue(project, "CAS failure item", state, target_date=today, created_by=create_user)
    assign(issue, user)

    delivery = DueDateReminderDelivery.objects.create(
        workspace=workspace,
        project=project,
        issue=issue,
        recipient=user,
        kind=ReminderKind.DUE_TODAY,
        target_date=today,
        occurrence_day=today,
        channel=ReminderChannel.EMAIL,
        status=ReminderDeliveryStatus.PENDING,
        next_retry_at=t0,
    )

    real_cas = _cas_update_delivery
    mock_connection = MagicMock()
    mock_connection.send_messages.return_value = 1

    def flaky_phase_cas(delivery_id, attempt_id, **fields):
        if fields.get("error_code") == PHASE_SMTP_SUBMITTING:
            raise OperationalError("transient DB error during phase transition")
        return real_cas(delivery_id, attempt_id, **fields)

    with (
        patch("plane.bgtasks.due_date_reminder_task.timezone.now", return_value=t0),
        patch(
            "plane.bgtasks.due_date_reminder_task.get_email_configuration",
            return_value=("smtp.test", "u", "p", 587, "1", "0", "Team <a@b.c>"),
        ),
        patch("plane.bgtasks.due_date_reminder_task.get_connection", return_value=mock_connection),
        patch("plane.bgtasks.due_date_reminder_task._cas_update_delivery", side_effect=flaky_phase_cas),
    ):
        stats = process_due_date_email_outbox()

    mock_connection.open.assert_called_once()
    mock_connection.close.assert_called_once()
    mock_connection.send_messages.assert_not_called()
    assert stats["failed"] == 1
    assert stats["unknown"] == 0

    delivery.refresh_from_db()
    assert delivery.status == ReminderDeliveryStatus.FAILED
    assert delivery.error_code == "pre_smtp_phase_update_failed"
    assert delivery.next_retry_at is not None

    # Once transient DB error clears and retry time is reached, outbox retries and sends cleanly
    t1 = delivery.next_retry_at + timedelta(seconds=1)
    mock_connection.reset_mock()
    with (
        patch("plane.bgtasks.due_date_reminder_task.timezone.now", return_value=t1),
        patch(
            "plane.bgtasks.due_date_reminder_task.get_email_configuration",
            return_value=("smtp.test", "u", "p", 587, "1", "0", "Team <a@b.c>"),
        ),
        patch("plane.bgtasks.due_date_reminder_task.get_connection", return_value=mock_connection),
    ):
        retry_stats = process_due_date_email_outbox()

    mock_connection.open.assert_called_once()
    mock_connection.send_messages.assert_called_once()
    mock_connection.close.assert_called_once()
    assert retry_stats["sent"] == 1
    delivery.refresh_from_db()
    assert delivery.status == ReminderDeliveryStatus.SENT
    assert delivery.attempt_count == 2
