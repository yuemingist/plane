# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from collections.abc import Mapping
import re
from uuid import UUID

from django.core.exceptions import ValidationError as DjangoValidationError
from django.utils.html import escape
from rest_framework import serializers

from plane.app.views.template.sanitization import sanitize_template_html, validate_safe_cover_image
from plane.db.models import IssueType, Page, PageTemplate, Project, ProjectNetwork, ProjectTemplate
from plane.db.models.project_template import (
    PROJECT_TEMPLATE_FEATURE_KEYS,
    PROJECT_TEMPLATE_PRIORITIES,
    PROJECT_TEMPLATE_STATE_GROUPS,
    default_project_template_features,
    validate_project_template_config,
)

PAGE_TEMPLATE_WRITABLE_FIELDS = frozenset({"name", "description", "page_title", "description_html"})
PROJECT_TEMPLATE_WRITABLE_FIELDS = frozenset(
    {
        "name",
        "description",
        "default_project_name",
        "default_project_description",
        "cover_image",
        "network",
        "is_issue_type_enabled",
        "features",
        "states_config",
        "labels_config",
        "issue_types_config",
        "starter_items_config",
    }
)
SAFE_IDENTIFIER_RE = re.compile(r"^[ÇŞĞIİÖÜA-Z0-9]{2,12}$")


def _require_mapping_payload(data, string_fields=()):
    if not isinstance(data, Mapping):
        raise serializers.ValidationError({"non_field_errors": ["Expected a JSON object."]})
    errors = {}
    for field_name in string_fields:
        if field_name in data:
            val = data[field_name]
            if val is not None and not isinstance(val, str):
                errors[field_name] = ["Must be a string."]
    if errors:
        raise serializers.ValidationError(errors)


class PageTemplateSerializer(serializers.ModelSerializer):
    scope = serializers.SerializerMethodField(read_only=True)
    name = serializers.CharField(max_length=255)
    description = serializers.CharField(max_length=1000, required=False, allow_blank=True, default="")
    page_title = serializers.CharField(max_length=255, required=False, allow_blank=True, default="")
    description_html = serializers.CharField(required=True)

    class Meta:
        model = PageTemplate
        fields = (
            "id",
            "workspace",
            "project",
            "scope",
            "name",
            "description",
            "page_title",
            "description_html",
            "description_stripped",
            "version",
            "is_active",
            "created_at",
            "updated_at",
            "created_by",
            "updated_by",
        )
        read_only_fields = (
            "id",
            "workspace",
            "project",
            "scope",
            "description_stripped",
            "version",
            "is_active",
            "created_at",
            "updated_at",
            "created_by",
            "updated_by",
        )

    def get_scope(self, obj):
        return "project" if obj.project_id else "workspace"

    def to_internal_value(self, data):
        _require_mapping_payload(data, string_fields=("name", "description", "page_title", "description_html"))
        disallowed = sorted(set(data) - PAGE_TEMPLATE_WRITABLE_FIELDS)
        if disallowed:
            raise serializers.ValidationError({field: ["This field is not allowed."] for field in disallowed})
        return super().to_internal_value(data)

    def validate_name(self, value):
        cleaned = (value or "").strip()
        if not cleaned:
            raise serializers.ValidationError("Template name is required.")
        workspace_id = self.context["workspace_id"]
        project_id = self.context.get("project_id")
        qs = PageTemplate.objects.filter(workspace_id=workspace_id, name=cleaned, deleted_at__isnull=True)
        if project_id:
            qs = qs.filter(project_id=project_id)
        else:
            qs = qs.filter(project__isnull=True)
        if self.instance is not None:
            qs = qs.exclude(pk=self.instance.pk)
        if qs.exists():
            raise serializers.ValidationError("A page template with this name already exists.")
        return cleaned

    def validate_description(self, value):
        return (value or "").strip()

    def validate_page_title(self, value):
        return (value or "").strip()

    def validate_description_html(self, value):
        return sanitize_template_html(value)


class PageTemplateInstantiateSerializer(serializers.Serializer):
    project_id = serializers.UUIDField(required=False, allow_null=True)
    name = serializers.CharField(max_length=255, required=False, allow_blank=True)
    access = serializers.ChoiceField(
        choices=(Page.PUBLIC_ACCESS, Page.PRIVATE_ACCESS),
        required=False,
        default=Page.PUBLIC_ACCESS,
    )
    collection_id = serializers.UUIDField(required=False, allow_null=True, default=None)
    parent_id = serializers.UUIDField(required=False, allow_null=True, default=None)

    def to_internal_value(self, data):
        _require_mapping_payload(data, string_fields=("name",))
        return super().to_internal_value(data)

    def validate_name(self, value):
        return value.strip()


class ProjectTemplateSerializer(serializers.ModelSerializer):
    name = serializers.CharField(max_length=255)
    description = serializers.CharField(max_length=2000, required=False, allow_blank=True, default="")
    default_project_name = serializers.CharField(max_length=255, required=False, allow_blank=True, default="")
    default_project_description = serializers.CharField(max_length=2000, required=False, allow_blank=True, default="")
    cover_image = serializers.CharField(max_length=1000, required=False, allow_blank=True, allow_null=True)
    network = serializers.ChoiceField(
        choices=(ProjectNetwork.SECRET.value, ProjectNetwork.PUBLIC.value),
        required=False,
        default=ProjectNetwork.PUBLIC.value,
    )
    is_issue_type_enabled = serializers.BooleanField(required=False, default=False)
    features = serializers.DictField(required=False)
    states_config = serializers.ListField(required=True)
    labels_config = serializers.ListField(required=False, default=list)
    issue_types_config = serializers.ListField(required=False, default=list)
    starter_items_config = serializers.ListField(required=False, default=list)

    class Meta:
        model = ProjectTemplate
        fields = (
            "id",
            "workspace",
            "source_project",
            "name",
            "description",
            "default_project_name",
            "default_project_description",
            "cover_image",
            "network",
            "is_issue_type_enabled",
            "features",
            "states_config",
            "labels_config",
            "issue_types_config",
            "starter_items_config",
            "version",
            "is_active",
            "created_at",
            "updated_at",
            "created_by",
            "updated_by",
        )
        read_only_fields = (
            "id",
            "workspace",
            "source_project",
            "version",
            "is_active",
            "created_at",
            "updated_at",
            "created_by",
            "updated_by",
        )

    def to_internal_value(self, data):
        _require_mapping_payload(
            data,
            string_fields=(
                "name",
                "description",
                "default_project_name",
                "default_project_description",
                "cover_image",
            ),
        )
        disallowed = sorted(set(data) - PROJECT_TEMPLATE_WRITABLE_FIELDS)
        if disallowed:
            raise serializers.ValidationError({field: ["This field is not allowed."] for field in disallowed})
        return super().to_internal_value(data)

    def validate_name(self, value):
        cleaned = (value or "").strip()
        if not cleaned:
            raise serializers.ValidationError("Template name is required.")
        workspace_id = self.context["workspace_id"]
        qs = ProjectTemplate.objects.filter(workspace_id=workspace_id, name=cleaned, deleted_at__isnull=True)
        if self.instance is not None:
            qs = qs.exclude(pk=self.instance.pk)
        if qs.exists():
            raise serializers.ValidationError("A project template with this name already exists.")
        return cleaned

    def validate_description(self, value):
        return (value or "").strip()

    def validate_default_project_name(self, value):
        return (value or "").strip()

    def validate_default_project_description(self, value):
        return (value or "").strip()

    def validate_cover_image(self, value):
        return validate_safe_cover_image(value)

    def validate_network(self, value):
        if type(value) is not int or value not in (ProjectNetwork.SECRET.value, ProjectNetwork.PUBLIC.value):
            raise serializers.ValidationError("Network must be 0 (Secret) or 2 (Public).")
        return value

    def validate_features(self, value):
        if not isinstance(value, dict):
            raise serializers.ValidationError("Features must be a JSON object.")
        unknown = set(value) - PROJECT_TEMPLATE_FEATURE_KEYS
        if unknown:
            raise serializers.ValidationError(f"Unsupported feature keys: {', '.join(sorted(unknown))}.")
        for key, flag in value.items():
            if type(flag) is not bool:
                raise serializers.ValidationError(f"Feature '{key}' must be a boolean.")
        base = dict(self.instance.features) if self.instance else default_project_template_features()
        base.update(value)
        return base

    def validate_states_config(self, value):
        if not isinstance(value, list) or len(value) < 1 or len(value) > 30:
            raise serializers.ValidationError("States config must contain between 1 and 30 states.")
        normalized = []
        seen = set()
        default_count = 0
        for item in value:
            if not isinstance(item, dict):
                raise serializers.ValidationError("Each state entry must be an object.")
            raw_name = item.get("name")
            if not isinstance(raw_name, str):
                raise serializers.ValidationError("Each state must have a string name.")
            name = raw_name.strip()
            if not name or len(name) > 255:
                raise serializers.ValidationError("Each state must have a non-empty name (<= 255 chars).")
            lowered = name.lower()
            if lowered in seen:
                raise serializers.ValidationError(f"Duplicate state name '{name}'.")
            seen.add(lowered)
            group = item.get("group")
            if not isinstance(group, str) or group not in PROJECT_TEMPLATE_STATE_GROUPS:
                raise serializers.ValidationError(f"Invalid state group '{group}'.")
            raw_color = item.get("color")
            if raw_color is not None and not isinstance(raw_color, str):
                raise serializers.ValidationError("Each state color must be a string.")
            color = (raw_color or "#60646C").strip() if isinstance(raw_color, str) else "#60646C"
            if not color or len(color) > 50:
                raise serializers.ValidationError("Each state must have a valid color.")
            raw_default = item.get("default", False)
            if type(raw_default) is not bool:
                raise serializers.ValidationError("State default flag must be a boolean.")
            is_default = raw_default
            if is_default:
                default_count += 1
            entry = {
                "name": name,
                "group": group,
                "color": color,
                "default": is_default,
            }
            raw_desc = item.get("description")
            if raw_desc is not None and not isinstance(raw_desc, str):
                raise serializers.ValidationError("Each state description must be a string.")
            if isinstance(raw_desc, str) and raw_desc.strip():
                entry["description"] = raw_desc.strip()[:500]
            normalized.append(entry)
        if default_count != 1:
            raise serializers.ValidationError("States config must define exactly one default state.")
        return normalized

    def validate_labels_config(self, value):
        if not isinstance(value, list) or len(value) > 50:
            raise serializers.ValidationError("Labels config must contain at most 50 labels.")
        normalized = []
        seen = set()
        for item in value:
            if not isinstance(item, dict):
                raise serializers.ValidationError("Each label entry must be an object.")
            raw_name = item.get("name")
            if not isinstance(raw_name, str):
                raise serializers.ValidationError("Each label must have a string name.")
            name = raw_name.strip()
            if not name or len(name) > 100:
                raise serializers.ValidationError("Each label must have a non-empty name (<= 100 chars).")
            lowered = name.lower()
            if lowered in seen:
                raise serializers.ValidationError(f"Duplicate label name '{name}'.")
            seen.add(lowered)
            raw_color = item.get("color")
            if raw_color is not None and not isinstance(raw_color, str):
                raise serializers.ValidationError("Each label color must be a string.")
            color = (raw_color or "#60646C").strip() if isinstance(raw_color, str) else "#60646C"
            if not color or len(color) > 50:
                raise serializers.ValidationError("Each label must have a valid color.")
            entry = {"name": name, "color": color}
            raw_desc = item.get("description")
            if raw_desc is not None and not isinstance(raw_desc, str):
                raise serializers.ValidationError("Each label description must be a string.")
            if isinstance(raw_desc, str) and raw_desc.strip():
                entry["description"] = raw_desc.strip()[:500]
            normalized.append(entry)
        return normalized

    def validate_issue_types_config(self, value):
        if not isinstance(value, list) or len(value) > 20:
            raise serializers.ValidationError("Issue types config must contain at most 20 items.")
        workspace_id = self.context["workspace_id"]
        normalized = []
        seen_names = set()
        seen_ids = set()
        default_count = 0
        for item in value:
            if not isinstance(item, dict):
                raise serializers.ValidationError("Each issue type entry must be an object.")
            raw_id = item.get("issue_type_id")
            if raw_id is not None and not isinstance(raw_id, str):
                raise serializers.ValidationError("Invalid issue_type_id.")
            raw_name = item.get("name")
            if raw_name is not None and not isinstance(raw_name, str):
                raise serializers.ValidationError("Each issue type name must be a string.")
            name = (raw_name or "").strip() if isinstance(raw_name, str) else ""
            if not name and not raw_id:
                raise serializers.ValidationError("Each issue type entry must specify name or issue_type_id.")
            entry = {}
            if raw_id:
                try:
                    parsed_id = str(UUID(raw_id))
                except (TypeError, ValueError) as exc:
                    raise serializers.ValidationError("Invalid issue_type_id.") from exc
                if parsed_id in seen_ids:
                    raise serializers.ValidationError("Duplicate issue_type_id.")
                issue_type = IssueType.objects.filter(
                    pk=parsed_id,
                    workspace_id=workspace_id,
                    is_active=True,
                    deleted_at__isnull=True,
                ).first()
                if issue_type is None:
                    raise serializers.ValidationError("Referenced work item type does not exist in this workspace.")
                canonical_name = issue_type.name.strip().lower()
                if canonical_name in seen_names or (name and name.lower() in seen_names):
                    raise serializers.ValidationError(f"Duplicate issue type reference '{name or issue_type.name}'.")
                seen_ids.add(parsed_id)
                seen_names.add(canonical_name)
                if name:
                    seen_names.add(name.lower())
                entry["issue_type_id"] = parsed_id
                entry["name"] = name or issue_type.name
            else:
                if len(name) > 255:
                    raise serializers.ValidationError("Issue type name must be at most 255 characters.")
                lowered = name.lower()
                if lowered in seen_names:
                    raise serializers.ValidationError(f"Duplicate issue type name '{name}'.")
                existing_ws_type = IssueType.objects.filter(
                    workspace_id=workspace_id,
                    name__iexact=name,
                    deleted_at__isnull=True,
                ).first()
                if existing_ws_type is not None and str(existing_ws_type.id) in seen_ids:
                    raise serializers.ValidationError(f"Duplicate issue type reference '{name}'.")
                if existing_ws_type is not None:
                    seen_ids.add(str(existing_ws_type.id))
                seen_names.add(lowered)
                entry["name"] = name
            if "is_epic" in item:
                if type(item["is_epic"]) is not bool:
                    raise serializers.ValidationError("is_epic must be a boolean.")
                entry["is_epic"] = item["is_epic"]
            if "is_default" in item:
                if type(item["is_default"]) is not bool:
                    raise serializers.ValidationError("is_default must be a boolean.")
                entry["is_default"] = item["is_default"]
                if entry["is_default"]:
                    default_count += 1
            if "level" in item:
                if type(item["level"]) is not int:
                    raise serializers.ValidationError("Issue type level must be an integer.")
                entry["level"] = max(0, min(item["level"], 10))
            raw_desc = item.get("description")
            if raw_desc is not None and not isinstance(raw_desc, str):
                raise serializers.ValidationError("Issue type description must be a string.")
            if isinstance(raw_desc, str) and raw_desc.strip():
                entry["description"] = raw_desc.strip()[:500]
            normalized.append(entry)
        if default_count > 1:
            raise serializers.ValidationError("Issue types config can define at most one default work item type.")
        return normalized

    def validate(self, attrs):
        states = attrs.get("states_config", self.instance.states_config if self.instance else [])
        labels = attrs.get("labels_config", self.instance.labels_config if self.instance else [])
        starter_items = attrs.get("starter_items_config", self.instance.starter_items_config if self.instance else [])
        issue_types = attrs.get("issue_types_config", self.instance.issue_types_config if self.instance else [])
        features = attrs.get(
            "features",
            self.instance.features if self.instance else default_project_template_features(),
        )
        if "features" not in attrs and self.instance is None:
            attrs["features"] = features

        state_lookup = {s["name"].lower(): s["name"] for s in states}
        label_lookup = {lbl["name"].lower(): lbl["name"] for lbl in labels}

        if not isinstance(starter_items, list) or len(starter_items) > 50:
            raise serializers.ValidationError(
                {"starter_items_config": "Starter items config must have at most 50 items."}
            )

        normalized_starters = []
        for item in starter_items:
            if not isinstance(item, dict):
                raise serializers.ValidationError(
                    {"starter_items_config": "Each starter item entry must be an object."}
                )
            raw_name = item.get("name")
            if not isinstance(raw_name, str):
                raise serializers.ValidationError(
                    {"starter_items_config": "Each starter item must have a string name."}
                )
            name = raw_name.strip()
            if not name or len(name) > 255:
                raise serializers.ValidationError(
                    {"starter_items_config": "Each starter item must have a non-empty name (<= 255 chars)."}
                )
            raw_priority = item.get("priority")
            if raw_priority is None:
                priority = "none"
            elif not isinstance(raw_priority, str) or raw_priority not in PROJECT_TEMPLATE_PRIORITIES:
                raise serializers.ValidationError(
                    {"starter_items_config": f"Invalid starter item priority '{raw_priority}'."}
                )
            else:
                priority = raw_priority

            raw_state_name = item.get("state_name")
            if raw_state_name is not None and not isinstance(raw_state_name, str):
                raise serializers.ValidationError({"starter_items_config": "Starter item state_name must be a string."})
            canonical_state_name = ""
            if raw_state_name and raw_state_name.strip():
                canonical_state_name = state_lookup.get(raw_state_name.strip().lower(), "")
                if not canonical_state_name:
                    raise serializers.ValidationError(
                        {"starter_items_config": f"Unknown starter item state '{raw_state_name}'."}
                    )

            raw_labels = item.get("label_names")
            if raw_labels is None:
                raw_labels = []
            elif not isinstance(raw_labels, list):
                raise serializers.ValidationError({"starter_items_config": "Starter item label_names must be a list."})
            canonical_labels = []
            seen_item_labels = set()
            for raw_label in raw_labels:
                if not isinstance(raw_label, str) or not raw_label.strip():
                    raise serializers.ValidationError({"starter_items_config": "Each label name must be a string."})
                matched = label_lookup.get(raw_label.strip().lower())
                if not matched:
                    raise serializers.ValidationError(
                        {"starter_items_config": f"Unknown starter item label '{raw_label}'."}
                    )
                if matched.lower() not in seen_item_labels:
                    seen_item_labels.add(matched.lower())
                    canonical_labels.append(matched)

            description_html = item.get("description_html")
            description = item.get("description")
            if description_html is not None and not isinstance(description_html, str):
                raise serializers.ValidationError(
                    {"starter_items_config": "Starter item description_html must be a string."}
                )
            if description is not None and not isinstance(description, str):
                raise serializers.ValidationError(
                    {"starter_items_config": "Starter item description must be a string."}
                )
            if description_html is not None:
                clean_html = (
                    sanitize_template_html(description_html, allow_empty=True)
                    if description_html.strip()
                    else ""
                )
            elif description is not None:
                trimmed_desc = description.strip()[:5000]
                clean_html = (
                    "".join(f"<p>{escape(line)}</p>" for line in trimmed_desc.splitlines())
                    if trimmed_desc
                    else ""
                )
            else:
                trimmed_desc = ""
                clean_html = ""

            starter_entry = {
                "name": name,
                "priority": priority,
                "label_names": canonical_labels,
            }
            if canonical_state_name:
                starter_entry["state_name"] = canonical_state_name
            if description is not None:
                starter_entry["description"] = description.strip()[:5000]
            if clean_html:
                starter_entry["description_html"] = clean_html
            normalized_starters.append(starter_entry)

        if "starter_items_config" in attrs or self.instance is None:
            attrs["starter_items_config"] = normalized_starters

        try:
            validate_project_template_config(
                features=features,
                states_config=states,
                labels_config=labels,
                issue_types_config=issue_types,
                starter_items_config=normalized_starters,
            )
        except DjangoValidationError as exc:
            raise serializers.ValidationError(exc.message_dict) from exc

        return attrs


class ProjectTemplateInstantiateSerializer(serializers.Serializer):
    name = serializers.CharField(max_length=255, required=False, allow_blank=True)
    identifier = serializers.CharField(max_length=12, required=True)
    description = serializers.CharField(max_length=2000, required=False, allow_blank=True)
    cover_image = serializers.CharField(max_length=1000, required=False, allow_blank=True, allow_null=True)
    network = serializers.ChoiceField(
        choices=(ProjectNetwork.SECRET.value, ProjectNetwork.PUBLIC.value),
        required=False,
    )
    project_lead = serializers.UUIDField(required=False, allow_null=True)

    def to_internal_value(self, data):
        _require_mapping_payload(
            data,
            string_fields=("name", "identifier", "description", "cover_image"),
        )
        return super().to_internal_value(data)

    def validate_name(self, value):
        cleaned = (value or "").strip()
        if cleaned and re.match(Project.FORBIDDEN_IDENTIFIER_CHARS_PATTERN, cleaned):
            raise serializers.ValidationError("PROJECT_NAME_CANNOT_CONTAIN_SPECIAL_CHARACTERS")
        return cleaned

    def validate_identifier(self, value):
        cleaned = (value or "").strip().upper()
        if not cleaned or not SAFE_IDENTIFIER_RE.fullmatch(cleaned):
            raise serializers.ValidationError("Project identifier must be 2 to 12 alphanumeric characters.")
        if re.match(Project.FORBIDDEN_IDENTIFIER_CHARS_PATTERN, cleaned):
            raise serializers.ValidationError("PROJECT_IDENTIFIER_CANNOT_CONTAIN_SPECIAL_CHARACTERS")
        return cleaned

    def validate_cover_image(self, value):
        return validate_safe_cover_image(value)

    def validate_network(self, value):
        if type(value) is not int or value not in (ProjectNetwork.SECRET.value, ProjectNetwork.PUBLIC.value):
            raise serializers.ValidationError("Network must be 0 (Secret) or 2 (Public).")
        return value
