# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from datetime import date
from uuid import uuid4

import pytest
from django.core.exceptions import ValidationError
from django.db import IntegrityError, transaction

from plane.db.models import (
    DueDateReminderDelivery,
    Issue,
    NotificationInboxPreference,
    Page,
    PageTemplate,
    PageTemplateSeed,
    Profile,
    Project,
    ProjectDueDateReminderSetting,
    ProjectTemplate,
    ReminderChannel,
    ReminderDeliveryStatus,
    ReminderKind,
    TemplateInstantiationRequest,
    User,
    UserNotificationPreference,
)

pytestmark = [pytest.mark.unit, pytest.mark.django_db]


def _make_user(prefix):
    uid = uuid4().hex[:8]
    return User.objects.create(email=f"{prefix}-{uid}@plane.so", username=f"{prefix}_{uid}")


def test_0149_due_date_reminder_settings_and_delivery_constraints(workspace, create_user):
    project = Project.objects.create(name="Remind", identifier="RMD", workspace=workspace)
    setting = ProjectDueDateReminderSetting.objects.create(project=project, workspace=workspace)
    assert setting.enabled is False
    assert setting.lead_days == 1
    assert setting.in_app_enabled is True
    assert setting.email_enabled is False

    for bad_days in (0, 8):
        with pytest.raises(IntegrityError), transaction.atomic():
            ProjectDueDateReminderSetting.objects.filter(pk=setting.pk).update(lead_days=bad_days)

    pref = UserNotificationPreference.objects.create(user=create_user, workspace=workspace, project=project)
    assert pref.due_date_reminder_email is False

    issue = Issue.objects.create(project=project, workspace=workspace, name="Due item")
    target = date(2026, 12, 10)
    DueDateReminderDelivery.objects.create(
        workspace=workspace,
        project=project,
        issue=issue,
        recipient=create_user,
        kind=ReminderKind.DUE_SOON,
        target_date=target,
        occurrence_day=target,
        channel=ReminderChannel.IN_APP,
        status=ReminderDeliveryStatus.SENT,
    )
    # Duplicate idempotency key blocked at DB level
    with pytest.raises(IntegrityError), transaction.atomic():
        DueDateReminderDelivery.objects.create(
            workspace=workspace,
            project=project,
            issue=issue,
            recipient=create_user,
            kind=ReminderKind.DUE_SOON,
            target_date=target,
            occurrence_day=target,
            channel=ReminderChannel.IN_APP,
            status=ReminderDeliveryStatus.PENDING,
        )
    # Different channel allowed for same candidate
    email_delivery = DueDateReminderDelivery.objects.create(
        workspace=workspace,
        project=project,
        issue=issue,
        recipient=create_user,
        kind=ReminderKind.DUE_SOON,
        target_date=target,
        occurrence_day=target,
        channel=ReminderChannel.EMAIL,
    )
    assert email_delivery.status == ReminderDeliveryStatus.PENDING


def test_0150_templates_and_seed_models(workspace, create_user):
    project = Project.objects.create(name="Docs", identifier="DOC", workspace=workspace)
    ws_tpl = PageTemplate.objects.create(
        workspace=workspace,
        name="Weekly Sync",
        page_title="Sync",
        description_html="<p>Agenda</p>",
    )
    assert ws_tpl.description_stripped == "Agenda"
    with pytest.raises(IntegrityError), transaction.atomic():
        PageTemplate.objects.create(workspace=workspace, name="Weekly Sync")

    proj_tpl = PageTemplate.objects.create(
        workspace=workspace,
        project=project,
        name="Weekly Sync",
        description_html="<p>Project Agenda</p>",
    )
    assert proj_tpl.project_id == project.id

    page = Page.objects.create(workspace=workspace, owned_by=create_user, name="Blank")
    seed = PageTemplateSeed.objects.create(
        workspace=workspace,
        page=page,
        template=proj_tpl,
        description_html="<p>Seeded</p>",
    )
    assert seed.consumed_at is None
    with pytest.raises(IntegrityError), transaction.atomic():
        PageTemplateSeed.objects.create(workspace=workspace, page=page, description_html="<p>Dup</p>")

    pt = ProjectTemplate.objects.create(
        workspace=workspace,
        name="Scrum Starter",
        states_config=[
            {"name": "Backlog", "group": "backlog", "default": True},
            {"name": "Done", "group": "completed", "default": False},
        ],
        labels_config=[{"name": "Bug", "color": "#ff0000"}],
        starter_items_config=[{"name": "Setup repo", "priority": "high"}],
    )
    pt.clean()

    bad_pt = ProjectTemplate(workspace=workspace, name="Bad", features={"unknown_flag": True})
    with pytest.raises(ValidationError):
        bad_pt.clean()

    with pytest.raises(IntegrityError), transaction.atomic():
        ProjectTemplate.objects.create(workspace=workspace, name="BadNet", network=99)

    TemplateInstantiationRequest.objects.create(
        workspace=workspace,
        actor=create_user,
        operation="project_template",
        idempotency_key="req-1",
        payload_sha256="a" * 64,
    )
    with pytest.raises(IntegrityError), transaction.atomic():
        TemplateInstantiationRequest.objects.create(
            workspace=workspace,
            actor=create_user,
            operation="project_template",
            idempotency_key="req-1",
            payload_sha256="b" * 64,
        )


def test_0151_inbox_default_preference(workspace, create_user):
    pref = NotificationInboxPreference.objects.create(workspace=workspace, user=create_user)
    assert pref.default_tab == "all"
    assert pref.default_order_by == "-created_at"
    pref.clean()

    with pytest.raises(IntegrityError), transaction.atomic():
        NotificationInboxPreference.objects.create(workspace=workspace, user=create_user)

    with pytest.raises(IntegrityError), transaction.atomic():
        NotificationInboxPreference.objects.filter(pk=pref.pk).update(default_tab="invalid")

    pref.default_filters = {"q": "secret", "cursor": "abc"}
    with pytest.raises(ValidationError):
        pref.clean()

    for bad_entity in ([], {}, 123, None):
        pref.default_filters = {"entity": bad_entity}
        with pytest.raises(ValidationError):
            pref.clean()


def test_0152_profile_input_preferences():
    user = _make_user("profile")
    profile = Profile.objects.create(user=user)
    assert profile.submit_on_enter is False
    assert profile.calendar_show_weekends is None
    assert profile.is_smooth_cursor_enabled is False

    profile.calendar_show_weekends = False
    profile.submit_on_enter = True
    profile.save()
    profile.refresh_from_db()
    assert profile.calendar_show_weekends is False
    assert profile.submit_on_enter is True
