# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from rest_framework import serializers

from plane.db.models import IssueTimeLog


class IssueTimeLogSerializer(serializers.ModelSerializer):
    duration_minutes = serializers.IntegerField(min_value=1, max_value=2_147_483_647)

    class Meta:
        model = IssueTimeLog
        fields = ("id", "duration_minutes", "date", "description", "created_by", "created_at")
        read_only_fields = ("id", "created_by", "created_at")


class DateRangeSerializer(serializers.Serializer):
    date_from = serializers.DateField(input_formats=["%Y-%m-%d"], required=False)
    date_to = serializers.DateField(input_formats=["%Y-%m-%d"], required=False)

    def to_internal_value(self, data):
        # Query strings commonly carry empty bounds; empty means unbounded.
        return super().to_internal_value({key: data[key] for key in self.fields if data.get(key) not in (None, "")})

    def validate(self, attrs):
        if attrs.get("date_from") and attrs.get("date_to") and attrs["date_from"] > attrs["date_to"]:
            raise serializers.ValidationError({"date_to": "Must be on or after date_from."})
        return attrs

    def filter_dates(self, queryset, field="date"):
        if start := self.validated_data.get("date_from"):
            queryset = queryset.filter(**{f"{field}__gte": start})
        if end := self.validated_data.get("date_to"):
            queryset = queryset.filter(**{f"{field}__lte": end})
        return queryset
