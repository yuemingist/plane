# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from rest_framework import serializers

from plane.db.models import IssueTimeLog
from plane.utils.reporting import calendar_date, invalid, params_object


class IssueTimeLogSerializer(serializers.ModelSerializer):
    duration_minutes = serializers.IntegerField(min_value=1, max_value=2_147_483_647)
    description = serializers.CharField(max_length=255, allow_blank=True, required=False, trim_whitespace=False)

    class Meta:
        model = IssueTimeLog
        fields = ("id", "duration_minutes", "date", "description", "created_by", "created_at")
        read_only_fields = ("id", "created_by", "created_at")

    def to_internal_value(self, data):
        params = params_object(
            data,
            set(self.fields)
            | {
                "project",
                "project_id",
                "workspace",
                "workspace_id",
                "issue",
                "issue_id",
                "created_by_id",
                "updated_by",
                "updated_at",
            },
        )
        if "duration_minutes" in params and type(params["duration_minutes"]) is not int:
            invalid("duration_minutes", "Expected an integer.")
        if "date" in params:
            calendar_date(params["date"], "date")
        if "description" in params and not isinstance(params["description"], str):
            invalid("description", "Expected text.")
        return super().to_internal_value(params)
