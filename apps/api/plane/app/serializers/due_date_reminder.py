# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from collections.abc import Mapping

from rest_framework import serializers

from plane.db.models import ProjectDueDateReminderSetting

ALLOWED_SETTING_FIELDS = frozenset({"enabled", "lead_days", "in_app_enabled", "email_enabled"})
BOOLEAN_SETTING_FIELDS = frozenset({"enabled", "in_app_enabled", "email_enabled"})


class ProjectDueDateReminderSettingSerializer(serializers.ModelSerializer):
    class Meta:
        model = ProjectDueDateReminderSetting
        fields = ("enabled", "lead_days", "in_app_enabled", "email_enabled")

    def to_internal_value(self, data):
        if not isinstance(data, Mapping):
            raise serializers.ValidationError({"non_field_errors": ["Expected a JSON object."]})

        unknown_fields = sorted(set(data.keys()) - ALLOWED_SETTING_FIELDS)
        if unknown_fields:
            raise serializers.ValidationError({field: ["This field is not allowed."] for field in unknown_fields})

        errors = {}
        for field in BOOLEAN_SETTING_FIELDS:
            if field in data and type(data[field]) is not bool:
                errors[field] = ["Must be a boolean."]

        if "lead_days" in data:
            raw_lead_days = data["lead_days"]
            if type(raw_lead_days) is not int or not (1 <= raw_lead_days <= 7):
                errors["lead_days"] = ["Must be an integer between 1 and 7."]

        if errors:
            raise serializers.ValidationError(errors)

        return super().to_internal_value(data)
