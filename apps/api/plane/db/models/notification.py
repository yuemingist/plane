# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

# Django imports
from django.conf import settings
from django.core.exceptions import ValidationError
from django.db import models
from django.db.models import Q

# Module imports
from .base import BaseModel


class Notification(BaseModel):
    workspace = models.ForeignKey("db.Workspace", related_name="notifications", on_delete=models.CASCADE)
    project = models.ForeignKey("db.Project", related_name="notifications", on_delete=models.CASCADE, null=True)
    data = models.JSONField(null=True)
    entity_identifier = models.UUIDField(null=True)
    entity_name = models.CharField(max_length=255)
    title = models.TextField()
    message = models.JSONField(null=True)
    message_html = models.TextField(blank=True, default="<p></p>")
    message_stripped = models.TextField(blank=True, null=True)
    sender = models.CharField(max_length=255)
    triggered_by = models.ForeignKey(
        "db.User",
        related_name="triggered_notifications",
        on_delete=models.SET_NULL,
        null=True,
    )
    receiver = models.ForeignKey("db.User", related_name="received_notifications", on_delete=models.CASCADE)
    read_at = models.DateTimeField(null=True)
    snoozed_till = models.DateTimeField(null=True)
    archived_at = models.DateTimeField(null=True)

    class Meta:
        verbose_name = "Notification"
        verbose_name_plural = "Notifications"
        db_table = "notifications"
        ordering = ("-created_at",)
        indexes = [
            models.Index(fields=["entity_identifier"], name="notif_entity_identifier_idx"),
            models.Index(fields=["entity_name"], name="notif_entity_name_idx"),
            models.Index(fields=["read_at"], name="notif_read_at_idx"),
            models.Index(fields=["receiver", "read_at"], name="notif_entity_idx"),
            models.Index(
                fields=["receiver", "workspace", "read_at", "created_at"],
                name="notif_receiver_status_idx",
            ),
            models.Index(
                fields=["receiver", "workspace", "entity_name", "read_at"],
                name="notif_receiver_entity_idx",
            ),
            models.Index(
                fields=["receiver", "workspace", "snoozed_till", "archived_at"],
                name="notif_receiver_state_idx",
            ),
            models.Index(
                fields=["receiver", "workspace", "sender"],
                name="notif_receiver_sender_idx",
            ),
            models.Index(
                fields=["workspace", "entity_identifier", "entity_name"],
                name="notif_entity_lookup_idx",
            ),
        ]

    def __str__(self):
        """Return name of the notifications"""
        return f"{self.receiver.email} <{self.workspace.name}>"


def get_default_preference():
    return {
        "property_change": {"email": True},
        "state": {"email": True},
        "comment": {"email": True},
        "mentions": {"email": True},
    }


class UserNotificationPreference(BaseModel):
    # user it is related to
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="notification_preferences",
    )
    # workspace if it is applicable
    workspace = models.ForeignKey(
        "db.Workspace",
        on_delete=models.CASCADE,
        related_name="workspace_notification_preferences",
        null=True,
    )
    # project
    project = models.ForeignKey(
        "db.Project",
        on_delete=models.CASCADE,
        related_name="project_notification_preferences",
        null=True,
    )

    # preference fields
    property_change = models.BooleanField(default=True)
    state_change = models.BooleanField(default=True)
    comment = models.BooleanField(default=True)
    mention = models.BooleanField(default=True)
    issue_completed = models.BooleanField(default=True)
    due_date_reminder_email = models.BooleanField(default=False)

    class Meta:
        verbose_name = "UserNotificationPreference"
        verbose_name_plural = "UserNotificationPreferences"
        db_table = "user_notification_preferences"
        ordering = ("-created_at",)

    def __str__(self):
        """Return the user"""
        return f"<{self.user}>"


class EmailNotificationLog(BaseModel):
    # receiver
    receiver = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="email_notifications",
    )
    triggered_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="triggered_emails",
    )
    # entity - can be issues, pages, etc.
    entity_identifier = models.UUIDField(null=True)
    entity_name = models.CharField(max_length=255)
    # data
    data = models.JSONField(null=True)
    # sent at
    processed_at = models.DateTimeField(null=True)
    sent_at = models.DateTimeField(null=True)
    entity = models.CharField(max_length=200)
    old_value = models.CharField(max_length=300, blank=True, null=True)
    new_value = models.CharField(max_length=300, blank=True, null=True)

    class Meta:
        verbose_name = "Email Notification Log"
        verbose_name_plural = "Email Notification Logs"
        db_table = "email_notification_logs"
        ordering = ("-created_at",)


INBOX_TAB_CHOICES = (
    ("all", "All"),
    ("mentions", "Mentions"),
)
INBOX_ORDER_BY_CHOICES = (
    ("-created_at", "Newest first"),
    ("created_at", "Oldest first"),
    ("-updated_at", "Recently updated"),
    ("updated_at", "Least recently updated"),
    ("unread", "Unread first"),
)
INBOX_ALLOWED_TABS = frozenset(choice[0] for choice in INBOX_TAB_CHOICES)
INBOX_ALLOWED_ORDER_BY = frozenset(choice[0] for choice in INBOX_ORDER_BY_CHOICES)
INBOX_ALLOWED_FILTER_KEYS = frozenset({"type", "entity", "snoozed", "archived", "read"})
INBOX_ALLOWED_TYPE_KEYS = frozenset({"assigned", "created", "subscribed"})
INBOX_ALLOWED_ENTITIES = frozenset({"all", "page", "issue"})


def default_inbox_filters():
    return {
        "type": {
            "assigned": False,
            "created": False,
            "subscribed": False,
        },
        "entity": "all",
        "snoozed": False,
        "archived": False,
        "read": False,
    }


def validate_inbox_filters(filters):
    if not isinstance(filters, dict):
        raise ValidationError({"default_filters": "Default filters must be a JSON object."})
    unknown_keys = set(filters) - INBOX_ALLOWED_FILTER_KEYS
    if unknown_keys:
        raise ValidationError({"default_filters": f"Unsupported filter keys: {', '.join(sorted(unknown_keys))}."})
    if "type" in filters:
        filter_type = filters["type"]
        if not isinstance(filter_type, dict):
            raise ValidationError({"default_filters": "Filter 'type' must be an object."})
        unknown_types = set(filter_type) - INBOX_ALLOWED_TYPE_KEYS
        if unknown_types:
            raise ValidationError({"default_filters": f"Unsupported type filters: {', '.join(sorted(unknown_types))}."})
        for key, val in filter_type.items():
            if type(val) is not bool:
                raise ValidationError({"default_filters": f"Type filter '{key}' must be a boolean."})
    if "entity" in filters and (
        not isinstance(filters["entity"], str) or filters["entity"] not in INBOX_ALLOWED_ENTITIES
    ):
        raise ValidationError({"default_filters": "Invalid entity filter."})
    for bool_key in ("snoozed", "archived"):
        if bool_key in filters and type(filters[bool_key]) is not bool:
            raise ValidationError({"default_filters": f"Filter '{bool_key}' must be a boolean."})
    if "read" in filters and filters["read"] is not None and type(filters["read"]) is not bool:
        raise ValidationError({"default_filters": "Filter 'read' must be a boolean or null."})


class NotificationInboxPreference(BaseModel):
    workspace = models.ForeignKey(
        "db.Workspace",
        on_delete=models.CASCADE,
        related_name="inbox_preferences",
    )
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="inbox_preferences",
    )
    default_tab = models.CharField(
        max_length=16,
        choices=INBOX_TAB_CHOICES,
        default="all",
    )
    default_filters = models.JSONField(default=default_inbox_filters)
    default_order_by = models.CharField(
        max_length=32,
        choices=INBOX_ORDER_BY_CHOICES,
        default="-created_at",
    )

    class Meta:
        db_table = "notification_inbox_preferences"
        ordering = ("-created_at",)
        constraints = [
            models.UniqueConstraint(
                fields=["workspace", "user"],
                condition=Q(deleted_at__isnull=True),
                name="notification_inbox_pref_unique_workspace_user",
            ),
            models.CheckConstraint(
                condition=Q(default_tab__in=sorted(INBOX_ALLOWED_TABS)),
                name="notification_inbox_pref_valid_tab",
            ),
            models.CheckConstraint(
                condition=Q(default_order_by__in=sorted(INBOX_ALLOWED_ORDER_BY)),
                name="notification_inbox_pref_valid_order_by",
            ),
        ]

    def clean(self):
        super().clean()
        if self.default_tab not in INBOX_ALLOWED_TABS:
            raise ValidationError({"default_tab": "Invalid default tab."})
        if self.default_order_by not in INBOX_ALLOWED_ORDER_BY:
            raise ValidationError({"default_order_by": "Invalid default order_by."})
        validate_inbox_filters(self.default_filters)

    def __str__(self):
        return f"InboxPref <{self.workspace_id}:{self.user_id}>"
