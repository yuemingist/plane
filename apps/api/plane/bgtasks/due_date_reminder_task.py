# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Configurable project due-date reminder scanner and durable dual-channel delivery."""

import logging
import os
import smtplib
import uuid
from datetime import date, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from celery import shared_task
from django.conf import settings
from django.core.mail import EmailMultiAlternatives, get_connection
from django.db import IntegrityError, transaction
from django.db.models import F, Q
from django.template.loader import render_to_string
from django.utils import timezone
from django.utils.html import escape

from plane.db.models import (
    DueDateReminderDelivery,
    Issue,
    IssueAssignee,
    Notification,
    ProjectDueDateReminderSetting,
    ReminderChannel,
    ReminderDeliveryStatus,
    ReminderKind,
    StateGroup,
    UserNotificationPreference,
)
from plane.license.utils.instance_value import get_email_configuration
from plane.utils.email import generate_plain_text_from_html
from plane.utils.exception_logger import log_exception
from plane.utils.project_issue_summary import accessible_issues, base_issue_queryset

logger = logging.getLogger("plane.worker")

SENDER_DUE_TODAY = "in_app:due_date_reminder:due_today"
SENDER_DUE_SOON = "in_app:due_date_reminder:due_soon"
SENDER_OVERDUE = "in_app:due_date_reminder:overdue"

SENDER_BY_KIND = {
    ReminderKind.DUE_TODAY: SENDER_DUE_TODAY,
    ReminderKind.DUE_SOON: SENDER_DUE_SOON,
    ReminderKind.OVERDUE: SENDER_OVERDUE,
}

MAX_EMAIL_ATTEMPTS = 3
LEASE_DURATION = timedelta(seconds=90)
SMTP_TIMEOUT_SECONDS = 15
RETRY_BACKOFFS = (timedelta(minutes=5), timedelta(minutes=15), timedelta(minutes=30))

PHASE_LEASE_PRE_SMTP = "lease_pre_smtp"
PHASE_SMTP_SUBMITTING = "smtp_submitting"

PRE_SEND_SMTP_ERRORS = (
    smtplib.SMTPConnectError,
    smtplib.SMTPAuthenticationError,
    smtplib.SMTPHeloError,
    smtplib.SMTPSenderRefused,
    smtplib.SMTPRecipientsRefused,
    ConnectionRefusedError,
)


class PreSendEmailError(Exception):
    """Raised when email preparation or connection setup fails before wire transmission."""


def _project_local_date(project, now_utc) -> date:
    fallback_tz = getattr(settings, "TIME_ZONE", "UTC") or "UTC"
    tz_name = getattr(project, "timezone", None) or fallback_tz
    try:
        tz = ZoneInfo(tz_name)
    except (ZoneInfoNotFoundError, ValueError):
        tz = ZoneInfo(fallback_tz)
    return now_utc.astimezone(tz).date()


def _reminder_kind_for_dates(target_date: date, *, due_soon_date: date, due_today_date: date, overdue_date: date):
    if target_date == due_today_date:
        return ReminderKind.DUE_TODAY
    if target_date == overdue_date:
        return ReminderKind.OVERDUE
    if target_date == due_soon_date:
        return ReminderKind.DUE_SOON
    return None


def _occurrence_day_for(kind: str, target_date: date, local_today: date) -> date:
    if kind == ReminderKind.OVERDUE:
        return local_today
    return target_date


def _is_chinese_language(user) -> bool:
    profile = getattr(user, "profile", None)
    language = getattr(profile, "language", "") or ""
    return str(language).lower().startswith("zh")


def _reminder_title(issue_name: str, kind: str, lead_days: int, *, is_chinese: bool) -> str:
    if is_chinese:
        if kind == ReminderKind.DUE_TODAY:
            return f"工作项今日截止: {issue_name}"
        if kind == ReminderKind.OVERDUE:
            return f"工作项已逾期 1 天: {issue_name}"
        if lead_days == 1:
            return f"工作项明日截止: {issue_name}"
        return f"工作项将在 {lead_days} 天后截止: {issue_name}"

    if kind == ReminderKind.DUE_TODAY:
        return f"Work item due today: {issue_name}"
    if kind == ReminderKind.OVERDUE:
        return f"Work item overdue by 1 day: {issue_name}"
    if lead_days == 1:
        return f"Work item due tomorrow: {issue_name}"
    return f"Work item due in {lead_days} days: {issue_name}"


def _reminder_label(kind: str, lead_days: int, *, is_chinese: bool) -> str:
    if is_chinese:
        if kind == ReminderKind.DUE_TODAY:
            return "今日截止"
        if kind == ReminderKind.OVERDUE:
            return "已逾期 1 天"
        if lead_days == 1:
            return "明日截止"
        return f"距截止还有 {lead_days} 天"

    if kind == ReminderKind.DUE_TODAY:
        return "Due today"
    if kind == ReminderKind.OVERDUE:
        return "Overdue by 1 day"
    if lead_days == 1:
        return "Due tomorrow"
    return f"Due in {lead_days} days"


def _issue_notification_data(issue, kind: str, lead_days: int) -> dict:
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
        "reminder": {
            "kind": kind,
            "lead_days": lead_days,
            "target_date": str(issue.target_date) if issue.target_date else None,
        },
    }


def _has_valid_email(user) -> bool:
    email = getattr(user, "email", None)
    return isinstance(email, str) and "@" in email and bool(email.strip())


def _user_allows_due_date_email(user_id) -> bool:
    pref = (
        UserNotificationPreference.objects.using("default")
        .filter(user_id=user_id, deleted_at__isnull=True)
        .order_by("-created_at")
        .values_list("due_date_reminder_email", flat=True)
        .first()
    )
    return pref is True


def _resolve_email_configuration_with_status() -> tuple[dict | None, str | None]:
    try:
        (
            email_host,
            email_host_user,
            email_host_password,
            email_port,
            email_use_tls,
            email_use_ssl,
            email_from,
        ) = get_email_configuration()
    except Exception as exc:
        logger.warning("Failed reading SMTP configuration (%s); email channel isolated.", type(exc).__name__)
        return None, "smtp_config_invalid"

    if not email_host or not isinstance(email_host, str) or not email_host.strip():
        return None, "smtp_not_configured"

    raw_port = 587 if email_port in (None, "") else email_port
    try:
        if isinstance(raw_port, bool):
            raise ValueError("boolean port")
        port = int(raw_port)
        if not (1 <= port <= 65535):
            raise ValueError("port out of range")
    except (TypeError, ValueError):
        logger.warning("Invalid SMTP port in configuration; email channel isolated.")
        return None, "smtp_config_invalid"

    return (
        {
            "host": email_host.strip(),
            "port": port,
            "username": email_host_user or "",
            "password": email_host_password or "",
            "use_tls": str(email_use_tls) == "1",
            "use_ssl": str(email_use_ssl) == "1",
            "from_email": email_from or "Team Plane <team@mailer.plane.so>",
        },
        None,
    )


def _resolved_email_configuration():
    config, _ = _resolve_email_configuration_with_status()
    return config


def _web_base_url() -> str:
    base = (
        getattr(settings, "WEB_URL", None)
        or getattr(settings, "APP_BASE_URL", None)
        or os.environ.get("WEB_URL")
        or "http://localhost:3000"
    )
    return str(base).rstrip("/")


def _is_recipient_authorized_for_issue(user, issue) -> bool:
    return accessible_issues(
        user,
        queryset=Issue.objects.filter(pk=issue.id),
        workspace_id=issue.workspace_id,
        project_id=issue.project_id,
    ).exists()


def _create_in_app_delivery(issue, project, user, kind: str, lead_days: int, occurrence_day: date) -> bool:
    is_chinese = _is_chinese_language(user)
    title = _reminder_title(str(issue.name), kind, lead_days, is_chinese=is_chinese)
    escaped_html = f"<p>{escape(title)}</p>"
    payload = _issue_notification_data(issue, kind, lead_days)
    sender = SENDER_BY_KIND[kind]

    try:
        with transaction.atomic():
            delivery, created = DueDateReminderDelivery.objects.get_or_create(
                issue=issue,
                recipient=user,
                kind=kind,
                target_date=issue.target_date,
                occurrence_day=occurrence_day,
                channel=ReminderChannel.IN_APP,
                defaults={
                    "workspace_id": project.workspace_id,
                    "project_id": project.id,
                    "status": ReminderDeliveryStatus.SENT,
                    "attempt_count": 1,
                    "sent_at": timezone.now(),
                },
            )
            if not created:
                return False

            notification = Notification.objects.create(
                workspace_id=project.workspace_id,
                project=project,
                sender=sender,
                receiver=user,
                entity_identifier=issue.id,
                entity_name="issue",
                title=title,
                message={"html": escaped_html, "stripped": title},
                message_html=escaped_html,
                message_stripped=title,
                data=payload,
            )
            delivery.notification = notification
            delivery.save(update_fields=["notification", "updated_at"])
            return True
    except IntegrityError:
        return False


def _enqueue_email_delivery(issue, project, user, kind: str, occurrence_day: date, now_utc) -> bool:
    try:
        with transaction.atomic():
            _, created = DueDateReminderDelivery.objects.get_or_create(
                issue=issue,
                recipient=user,
                kind=kind,
                target_date=issue.target_date,
                occurrence_day=occurrence_day,
                channel=ReminderChannel.EMAIL,
                defaults={
                    "workspace_id": project.workspace_id,
                    "project_id": project.id,
                    "status": ReminderDeliveryStatus.PENDING,
                    "next_retry_at": now_utc,
                },
            )
            return created
    except IntegrityError:
        return False


def _cas_update_delivery(delivery_id, attempt_id, **fields) -> bool:
    fields["updated_at"] = timezone.now()
    updated = DueDateReminderDelivery.objects.filter(
        pk=delivery_id,
        status=ReminderDeliveryStatus.PROCESSING,
        attempt_id=attempt_id,
    ).update(**fields)
    return updated == 1


def _next_retry_time(attempt_count: int, now_utc):
    idx = min(max(attempt_count - 1, 0), len(RETRY_BACKOFFS) - 1)
    return now_utc + RETRY_BACKOFFS[idx]


def _mark_pre_send_failure(delivery_id, attempt_id, attempt_count: int, error_code: str):
    now_utc = timezone.now()
    if attempt_count >= MAX_EMAIL_ATTEMPTS:
        _cas_update_delivery(
            delivery_id,
            attempt_id,
            status=ReminderDeliveryStatus.DEAD_LETTER,
            lease_expires_at=None,
            next_retry_at=None,
            error_code=error_code[:64],
        )
    else:
        _cas_update_delivery(
            delivery_id,
            attempt_id,
            status=ReminderDeliveryStatus.FAILED,
            lease_expires_at=None,
            next_retry_at=_next_retry_time(attempt_count, now_utc),
            error_code=error_code[:64],
        )


def _revalidate_email_delivery(delivery, now_utc=None) -> tuple[bool, int, str]:
    now_utc = now_utc or timezone.now()
    setting = (
        ProjectDueDateReminderSetting.objects.using("default")
        .filter(
            project_id=delivery.project_id,
            workspace_id=delivery.workspace_id,
            enabled=True,
            email_enabled=True,
            deleted_at__isnull=True,
            project__deleted_at__isnull=True,
            project__archived_at__isnull=True,
            project__workspace__deleted_at__isnull=True,
        )
        .select_related("project")
        .first()
    )
    if not setting or not (1 <= setting.lead_days <= 7):
        return False, 1, "setting_disabled"

    issue = (
        base_issue_queryset(include_archived=False, include_intake=False)
        .using("default")
        .filter(
            pk=delivery.issue_id,
            project_id=delivery.project_id,
            workspace_id=delivery.workspace_id,
            target_date=delivery.target_date,
        )
        .exclude(state__group__in=[StateGroup.COMPLETED.value, StateGroup.CANCELLED.value])
        .first()
    )
    if not issue:
        return False, setting.lead_days, "issue_ineligible"

    local_today = _project_local_date(setting.project, now_utc)
    expected_kind = _reminder_kind_for_dates(
        issue.target_date,
        due_soon_date=local_today + timedelta(days=setting.lead_days),
        due_today_date=local_today,
        overdue_date=local_today - timedelta(days=1),
    )
    if expected_kind != delivery.kind:
        return False, setting.lead_days, "window_mismatch"
    if _occurrence_day_for(expected_kind, issue.target_date, local_today) != delivery.occurrence_day:
        return False, setting.lead_days, "window_mismatch"

    is_assigned = IssueAssignee.objects.using("default").filter(
        issue_id=delivery.issue_id,
        project_id=delivery.project_id,
        workspace_id=delivery.workspace_id,
        assignee_id=delivery.recipient_id,
        deleted_at__isnull=True,
    ).exists()
    if not is_assigned:
        return False, setting.lead_days, "assignee_removed"

    user = delivery.recipient
    if not _has_valid_email(user):
        return False, setting.lead_days, "invalid_email"

    if not _is_recipient_authorized_for_issue(user, issue):
        return False, setting.lead_days, "acl_revoked"

    if not _user_allows_due_date_email(user.id):
        return False, setting.lead_days, "preference_disabled"

    return True, setting.lead_days, ""


def _build_reminder_email_message(delivery, lead_days: int, from_email: str) -> EmailMultiAlternatives:
    issue = delivery.issue
    project = delivery.project
    workspace = project.workspace
    user = delivery.recipient
    is_chinese = _is_chinese_language(user)
    issue_identifier = f"{project.identifier}-{issue.sequence_id}"
    reminder_label = _reminder_label(delivery.kind, lead_days, is_chinese=is_chinese)
    base_url = _web_base_url()
    issue_url = f"{base_url}/{workspace.slug}/projects/{project.id}/issues/{issue.id}"
    preferences_url = f"{base_url}/{workspace.slug}/settings/account/notifications/"
    subject = f"[{issue_identifier}] {reminder_label}"
    context = {
        "workspace_name": workspace.name,
        "project_name": project.name,
        "issue_identifier": issue_identifier,
        "issue_name": issue.name,
        "target_date": str(delivery.target_date),
        "kind": delivery.kind,
        "lead_days": lead_days,
        "reminder_label": reminder_label,
        "issue_url": issue_url,
        "preferences_url": preferences_url,
    }
    html_content = render_to_string("emails/notifications/due-date-reminder.html", context)
    text_content = generate_plain_text_from_html(html_content)
    msg = EmailMultiAlternatives(
        subject=subject,
        body=text_content,
        from_email=from_email,
        to=[user.email],
    )
    msg.attach_alternative(html_content, "text/html")
    return msg


def _default_send_email(msg: EmailMultiAlternatives, email_config: dict, on_before_send=None):
    timeout = getattr(settings, "EMAIL_TIMEOUT", None) or SMTP_TIMEOUT_SECONDS
    try:
        connection = get_connection(
            host=email_config["host"],
            port=email_config["port"],
            username=email_config["username"],
            password=email_config["password"],
            use_tls=email_config["use_tls"],
            use_ssl=email_config["use_ssl"],
            timeout=timeout,
        )
        connection.open()
    except Exception as exc:
        raise PreSendEmailError("smtp_connect_failed") from exc

    try:
        if on_before_send is not None and not on_before_send():
            raise PreSendEmailError("lease_lost")
        sent_count = connection.send_messages([msg])
    finally:
        try:
            connection.close()
        except Exception:
            pass

    if sent_count == 0:
        raise PreSendEmailError("smtp_zero_sent")


def deliver_due_date_email(delivery_id, attempt_id, email_sender=None) -> str:
    delivery = (
        DueDateReminderDelivery.objects.using("default")
        .select_related("issue", "issue__state", "project", "project__workspace", "recipient", "recipient__profile")
        .filter(pk=delivery_id, status=ReminderDeliveryStatus.PROCESSING, attempt_id=attempt_id)
        .first()
    )
    if not delivery:
        return "skipped"

    try:
        is_valid, lead_days, cancel_reason = _revalidate_email_delivery(delivery)
    except Exception:
        logger.warning("Pre-SMTP revalidation error for reminder delivery_id=%s", delivery_id)
        _mark_pre_send_failure(delivery_id, attempt_id, delivery.attempt_count, "pre_smtp_revalidation_error")
        return ReminderDeliveryStatus.FAILED

    if not is_valid:
        _cas_update_delivery(
            delivery_id,
            attempt_id,
            status=ReminderDeliveryStatus.CANCELLED,
            lease_expires_at=None,
            next_retry_at=None,
            error_code=cancel_reason[:64] or "revalidation_cancelled",
        )
        return ReminderDeliveryStatus.CANCELLED

    email_config, config_error = _resolve_email_configuration_with_status()
    if email_config is None:
        _mark_pre_send_failure(
            delivery_id,
            attempt_id,
            delivery.attempt_count,
            config_error or "smtp_not_configured",
        )
        return ReminderDeliveryStatus.FAILED

    try:
        msg = _build_reminder_email_message(delivery, lead_days, email_config["from_email"])
    except Exception:
        logger.warning("Failed building reminder email delivery_id=%s", delivery_id)
        _mark_pre_send_failure(delivery_id, attempt_id, delivery.attempt_count, "render_failed")
        return ReminderDeliveryStatus.FAILED

    def _enter_smtp_phase() -> bool:
        try:
            return _cas_update_delivery(
                delivery_id,
                attempt_id,
                error_code=PHASE_SMTP_SUBMITTING,
                lease_expires_at=timezone.now() + LEASE_DURATION,
            )
        except Exception as exc:
            logger.warning("Pre-SMTP phase CAS failed for delivery_id=%s (%s)", delivery_id, type(exc).__name__)
            raise PreSendEmailError("pre_smtp_phase_update_failed") from exc

    try:
        if email_sender is not None:
            if not _enter_smtp_phase():
                return "lease_lost"
            email_sender(msg)
        else:
            _default_send_email(msg, email_config, on_before_send=_enter_smtp_phase)
    except (*PRE_SEND_SMTP_ERRORS, PreSendEmailError) as exc:
        code = exc.args[0] if exc.args and isinstance(exc.args[0], str) else type(exc).__name__
        if code == "lease_lost":
            return "lease_lost"
        logger.warning("Pre-send failure for reminder delivery_id=%s code=%s", delivery_id, code)
        _mark_pre_send_failure(delivery_id, attempt_id, delivery.attempt_count, code)
        return ReminderDeliveryStatus.FAILED
    except Exception as exc:
        logger.warning("Ambiguous send error for reminder delivery_id=%s type=%s", delivery_id, type(exc).__name__)
        _cas_update_delivery(
            delivery_id,
            attempt_id,
            status=ReminderDeliveryStatus.UNKNOWN,
            lease_expires_at=None,
            next_retry_at=None,
            error_code=type(exc).__name__[:64],
        )
        return ReminderDeliveryStatus.UNKNOWN

    try:
        updated = _cas_update_delivery(
            delivery_id,
            attempt_id,
            status=ReminderDeliveryStatus.SENT,
            sent_at=timezone.now(),
            lease_expires_at=None,
            next_retry_at=None,
            error_code="",
        )
        return ReminderDeliveryStatus.SENT if updated else "lease_lost"
    except Exception:
        logger.exception("Failed recording SENT status for reminder delivery_id=%s", delivery_id)
        try:
            _cas_update_delivery(
                delivery_id,
                attempt_id,
                status=ReminderDeliveryStatus.UNKNOWN,
                lease_expires_at=None,
                next_retry_at=None,
                error_code="post_send_cas_error",
            )
        except Exception:
            pass
        return ReminderDeliveryStatus.UNKNOWN


def _expire_stale_leases(now_utc, batch_size: int = 100) -> int:
    with transaction.atomic():
        stale_rows = list(
            DueDateReminderDelivery.objects.select_for_update(skip_locked=True)
            .filter(
                channel=ReminderChannel.EMAIL,
                status=ReminderDeliveryStatus.PROCESSING,
                lease_expires_at__lte=now_utc,
            )
            .order_by("created_at", "id")[:batch_size]
        )
        for row in stale_rows:
            if row.error_code == PHASE_LEASE_PRE_SMTP:
                # Worker crashed/interrupted before entering SMTP submission: safe to recover for retry.
                if row.attempt_count >= MAX_EMAIL_ATTEMPTS:
                    row.status = ReminderDeliveryStatus.DEAD_LETTER
                    row.next_retry_at = None
                else:
                    row.status = ReminderDeliveryStatus.FAILED
                    row.next_retry_at = now_utc
                row.lease_expires_at = None
                row.error_code = "pre_smtp_lease_expired"
            else:
                row.status = ReminderDeliveryStatus.UNKNOWN
                row.lease_expires_at = None
                row.next_retry_at = None
                row.error_code = "lease_expired"
            row.save(update_fields=["status", "lease_expires_at", "next_retry_at", "error_code", "updated_at"])
        return len(stale_rows)


def claim_due_date_email_deliveries(batch_size: int = 1) -> list[tuple]:
    now_utc = timezone.now()
    _expire_stale_leases(now_utc, batch_size=max(batch_size, 100))

    with transaction.atomic():
        candidates = list(
            DueDateReminderDelivery.objects.select_for_update(skip_locked=True)
            .filter(channel=ReminderChannel.EMAIL)
            .filter(
                Q(status=ReminderDeliveryStatus.PENDING)
                | Q(
                    status=ReminderDeliveryStatus.FAILED,
                    next_retry_at__lte=now_utc,
                )
            )
            .order_by("created_at", "id")[:batch_size]
        )
        claimed = []
        for row in candidates:
            if row.attempt_count >= MAX_EMAIL_ATTEMPTS:
                row.status = ReminderDeliveryStatus.DEAD_LETTER
                row.lease_expires_at = None
                row.next_retry_at = None
                row.save(update_fields=["status", "lease_expires_at", "next_retry_at", "updated_at"])
                continue
            attempt_id = uuid.uuid4()
            row.status = ReminderDeliveryStatus.PROCESSING
            row.attempt_id = attempt_id
            row.attempt_count += 1
            row.lease_expires_at = now_utc + LEASE_DURATION
            row.error_code = PHASE_LEASE_PRE_SMTP
            row.save(
                update_fields=["status", "attempt_id", "attempt_count", "lease_expires_at", "error_code", "updated_at"]
            )
            claimed.append((row.id, attempt_id))
        return claimed


def process_due_date_email_outbox(batch_size: int = 100, email_sender=None) -> dict[str, int]:
    stats = {"claimed": 0, "sent": 0, "failed": 0, "unknown": 0, "cancelled": 0}
    email_config, config_error = _resolve_email_configuration_with_status()
    if email_config is None and config_error != "smtp_config_invalid":
        return stats

    processed_ids = set()
    for _ in range(batch_size):
        # Claim one delivery at a time right before sending so an earlier timeout
        # never lets unattempted rows expire into UNKNOWN.
        claimed = claim_due_date_email_deliveries(batch_size=1)
        if not claimed:
            break
        delivery_id, attempt_id = claimed[0]
        if delivery_id in processed_ids:
            break
        processed_ids.add(delivery_id)
        stats["claimed"] += 1
        try:
            outcome = deliver_due_date_email(delivery_id, attempt_id, email_sender=email_sender)
            if outcome == ReminderDeliveryStatus.SENT:
                stats["sent"] += 1
            elif outcome == ReminderDeliveryStatus.FAILED:
                stats["failed"] += 1
            elif outcome == ReminderDeliveryStatus.UNKNOWN:
                stats["unknown"] += 1
            elif outcome == ReminderDeliveryStatus.CANCELLED:
                stats["cancelled"] += 1
        except Exception as exc:
            logger.warning("Unexpected error delivering reminder delivery_id=%s", delivery_id)
            log_exception(exc)
            stats["failed"] += 1
    return stats


def due_date_reminder(email_sender=None) -> int:
    now_utc = timezone.now()
    email_config, config_error = _resolve_email_configuration_with_status()
    if email_config is None:
        logger.info("Email channel skipped during reminder scan (%s).", config_error or "unavailable")

    settings_qs = (
        ProjectDueDateReminderSetting.objects.using("default")
        .filter(
            enabled=True,
            deleted_at__isnull=True,
            project__deleted_at__isnull=True,
            project__archived_at__isnull=True,
            project__workspace__deleted_at__isnull=True,
            workspace_id=F("project__workspace_id"),
        )
        .select_related("project", "project__workspace")
    )

    in_app_created = 0
    for setting in settings_qs.iterator(chunk_size=100):
        if not setting.in_app_enabled and not setting.email_enabled:
            continue
        lead_days = setting.lead_days
        if not (1 <= lead_days <= 7):
            continue

        project = setting.project
        local_today = _project_local_date(project, now_utc)
        due_soon_date = local_today + timedelta(days=lead_days)
        due_today_date = local_today
        overdue_date = local_today - timedelta(days=1)

        issues = (
            base_issue_queryset(include_archived=False, include_intake=False)
            .using("default")
            .filter(
                project_id=project.id,
                workspace_id=project.workspace_id,
                target_date__isnull=False,
                target_date__in=(due_soon_date, due_today_date, overdue_date),
            )
            .exclude(state__group__in=[StateGroup.COMPLETED.value, StateGroup.CANCELLED.value])
            .select_related("project", "state", "project__workspace")
        )

        for issue in issues.iterator(chunk_size=100):
            kind = _reminder_kind_for_dates(
                issue.target_date,
                due_soon_date=due_soon_date,
                due_today_date=due_today_date,
                overdue_date=overdue_date,
            )
            if kind is None:
                continue
            occurrence_day = _occurrence_day_for(kind, issue.target_date, local_today)

            assignees = (
                IssueAssignee.objects.using("default")
                .filter(
                    issue_id=issue.id,
                    project_id=project.id,
                    workspace_id=project.workspace_id,
                    deleted_at__isnull=True,
                )
                .select_related("assignee", "assignee__profile")
            )
            for item in assignees:
                user = item.assignee
                if not _is_recipient_authorized_for_issue(user, issue):
                    continue

                if setting.in_app_enabled and _create_in_app_delivery(
                    issue, project, user, kind, lead_days, occurrence_day
                ):
                    in_app_created += 1

                if (
                    setting.email_enabled
                    and (email_config is not None or config_error == "smtp_config_invalid")
                    and _has_valid_email(user)
                    and _user_allows_due_date_email(user.id)
                ):
                    _enqueue_email_delivery(issue, project, user, kind, occurrence_day, now_utc)

    if email_config is not None or config_error == "smtp_config_invalid":
        try:
            process_due_date_email_outbox(email_sender=email_sender)
        except Exception as exc:
            logger.warning("Email outbox processing failed (%s); in-app reminders unaffected.", type(exc).__name__)
            log_exception(exc)

    return in_app_created


@shared_task
def send_due_date_reminders():
    try:
        return due_date_reminder()
    except Exception as e:
        log_exception(e)
        return 0
