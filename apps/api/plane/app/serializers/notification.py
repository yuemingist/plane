# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

# Python imports
from collections.abc import Mapping

# Django imports
from django.core.exceptions import ValidationError as DjangoValidationError

# Module imports
from .base import BaseSerializer
from .user import UserLiteSerializer
from plane.db.models import (
    Notification,
    NotificationInboxPreference,
    UserNotificationPreference,
)
from plane.db.models.notification import (
    INBOX_ALLOWED_ORDER_BY,
    INBOX_ALLOWED_TABS,
    default_inbox_filters,
    validate_inbox_filters,
)

# Third Party imports
from rest_framework import serializers


class NotificationSerializer(BaseSerializer):
    triggered_by_details = UserLiteSerializer(read_only=True, source="triggered_by")
    is_inbox_issue = serializers.BooleanField(read_only=True)
    is_intake_issue = serializers.BooleanField(read_only=True)
    is_mentioned_notification = serializers.BooleanField(read_only=True)

    def to_representation(self, instance):
        data = super().to_representation(instance)
        if instance.entity_name == "page":
            data["title"] = getattr(instance, "live_page_title", None) or ""
        return data

    class Meta:
        model = Notification
        fields = "__all__"


class UserNotificationPreferenceSerializer(BaseSerializer):
    class Meta:
        model = UserNotificationPreference
        fields = "__all__"
        read_only_fields = ["user", "workspace", "project", "created_by", "updated_by", "deleted_at"]


def merge_inbox_filters(base_filters, partial_filters):
    """Merge validated partial inbox filters onto a complete canonical filter dict."""
    base = default_inbox_filters()
    if isinstance(base_filters, dict):
        if isinstance(base_filters.get("type"), dict):
            base["type"].update(base_filters["type"])
        for key in ("entity", "snoozed", "archived", "read"):
            if key in base_filters:
                base[key] = base_filters[key]
    if isinstance(partial_filters, dict):
        if isinstance(partial_filters.get("type"), dict):
            base["type"].update(partial_filters["type"])
        for key in ("entity", "snoozed", "archived", "read"):
            if key in partial_filters:
                base[key] = partial_filters[key]
    return base


class NotificationInboxPreferenceSerializer(BaseSerializer):
    default_tab = serializers.ChoiceField(choices=sorted(INBOX_ALLOWED_TABS), required=False)
    default_order_by = serializers.ChoiceField(choices=sorted(INBOX_ALLOWED_ORDER_BY), required=False)
    default_filters = serializers.JSONField(required=False)

    class Meta:
        model = NotificationInboxPreference
        fields = ["default_tab", "default_filters", "default_order_by", "updated_at"]
        read_only_fields = ["updated_at"]

    def validate_default_tab(self, value):
        if value not in INBOX_ALLOWED_TABS:
            raise serializers.ValidationError("Invalid default tab.")
        return value

    def validate_default_order_by(self, value):
        if value not in INBOX_ALLOWED_ORDER_BY:
            raise serializers.ValidationError("Invalid default order_by.")
        return value

    def validate_default_filters(self, value):
        try:
            validate_inbox_filters(value)
        except DjangoValidationError as exc:
            detail = (
                exc.message_dict.get("default_filters", exc.messages)
                if hasattr(exc, "message_dict")
                else exc.messages
            )
            raise serializers.ValidationError(detail)
        return value

    def validate(self, attrs):
        if not isinstance(self.initial_data, Mapping):
            raise serializers.ValidationError("Payload must be a JSON object.")
        unknown_fields = set(self.initial_data.keys()) - {"default_tab", "default_filters", "default_order_by"}
        if unknown_fields:
            raise serializers.ValidationError(
                {field: "This field is not allowed." for field in sorted(unknown_fields)}
            )
        return attrs

    def to_representation(self, instance):
        data = super().to_representation(instance)
        data["default_filters"] = merge_inbox_filters(default_inbox_filters(), data.get("default_filters"))
        return data
