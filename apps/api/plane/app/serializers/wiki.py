# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from rest_framework import serializers

from plane.db.models import PageCollection


class CollectionInput(serializers.Serializer):
    name = serializers.CharField(max_length=255)
    visibility = serializers.ChoiceField(
        choices=(PageCollection.PROJECT, PageCollection.RESTRICTED), default=PageCollection.PROJECT
    )

    def validate(self, attrs):
        if "collaborators" in self.initial_data:
            raise serializers.ValidationError({"collaborators": "Restricted collections are not available."})
        return attrs


class CollectionOrderInput(serializers.Serializer):
    collection_ids = serializers.ListField(child=serializers.UUIDField(), max_length=10_000)

    def validate_collection_ids(self, ids):
        if len(ids) != len(set(ids)):
            raise serializers.ValidationError("Collection IDs must be unique.")
        return ids


class TreeQuery(serializers.Serializer):
    collection_id = serializers.UUIDField(required=False)
    cursor = serializers.CharField(required=False, max_length=2048)


class TreeLocation(serializers.Serializer):
    collection_id = serializers.UUIDField(allow_null=True)
    parent_id = serializers.UUIDField(allow_null=True)


class WikiPageInput(serializers.Serializer):
    name = serializers.CharField(max_length=255)
    collection_id = serializers.UUIDField()
    parent_id = serializers.UUIDField(allow_null=True)


class PageMoveInput(serializers.Serializer):
    collection_id = serializers.UUIDField()
    parent_id = serializers.UUIDField(allow_null=True)
    before_id = serializers.UUIDField(allow_null=True)

    def get_fields(self):
        return {"from": TreeLocation(source="source_location"), **super().get_fields()}
