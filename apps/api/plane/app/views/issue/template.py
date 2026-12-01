# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from collections.abc import Mapping
from uuid import UUID

from django.db import transaction
from django.shortcuts import get_object_or_404
from rest_framework import serializers, status
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response

from plane.app.permissions import ROLE
from plane.app.serializers.issue_template import IssueTemplatePrefillSerializer, IssueTemplateSerializer
from plane.app.views.base import BaseAPIView
from plane.db.models import IssuePropertyValue, IssueTemplate, Project
from plane.utils.project_issue_summary import project_membership


def template_scope(request, slug, project_id):
    membership = project_membership(request.user, slug, project_id)
    if membership.role == ROLE.GUEST.value:
        raise PermissionDenied("Only a project admin or member can manage or use templates.")
    project = membership.project
    return project, IssueTemplate.objects.filter(project_id=project_id, workspace_id=project.workspace_id)


def template_create_payload(request, slug, project_id):
    """Apply explicit overrides to a saved template before the usual issue validation."""
    template_id = serializers.UUIDField().run_validation(request.data.get("template_id"))
    project, templates = template_scope(request, slug, project_id)
    template = get_object_or_404(templates, pk=template_id)
    allowed = set(IssueTemplatePrefillSerializer().fields)
    if not isinstance(template.prefill, dict) or set(template.prefill) - allowed:
        raise ValidationError({"template_id": "Template prefill is invalid."})
    explicit = dict(request.data)
    explicit.pop("template_id", None)
    effective = {**template.prefill, **explicit}

    # Honor the older state/type aliases too, without having a template alias override them.
    for alias in ("state", "type"):
        key = f"{alias}_id"
        if alias in explicit and key not in explicit:
            effective[key] = explicit[alias]
        effective.pop(alias, None)

    if "issue_property_values" in explicit:
        override = explicit["issue_property_values"]
        defaults = template.prefill.get("issue_property_values", {})
        if not isinstance(override, Mapping) or not isinstance(defaults, Mapping):
            raise ValidationError({"issue_property_values": "Expected an object of property IDs and values."})
        try:
            normalized_overrides = {str(UUID(key)): value for key, value in override.items()}
        except (TypeError, ValueError, AttributeError) as exc:
            raise ValidationError({"issue_property_values": "Property IDs must be UUIDs."}) from exc
        effective["issue_property_values"] = {
            key: value for key, value in {**defaults, **normalized_overrides}.items() if value is not None
        }

    prefill = IssueTemplatePrefillSerializer.normalized(
        {key: effective[key] for key in allowed & effective.keys()}, project
    )
    property_values = prefill.pop("issue_property_values", {})
    effective.update(prefill)
    effective.pop("issue_property_values", None)
    return project, effective, property_values


def write_template_property_values(issue, values, actor_id):
    IssuePropertyValue.objects.bulk_create(
        [
            IssuePropertyValue(issue=issue, issue_property_id=property_id, value=value, created_by_id=actor_id)
            for property_id, value in values.items()
            if value is not None
        ]
    )


class IssueTemplateCollectionEndpoint(BaseAPIView):
    def get(self, request, slug, project_id):
        _, templates = template_scope(request, slug, project_id)
        return Response(IssueTemplateSerializer(templates, many=True).data)

    @transaction.atomic
    def post(self, request, slug, project_id):
        project, templates = template_scope(request, slug, project_id)
        # All default transitions lock the project before touching its templates.
        Project.objects.select_for_update(of=("self",)).get(pk=project.id)
        serializer = IssueTemplateSerializer(data=request.data, context={"project": project})
        serializer.is_valid(raise_exception=True)
        if serializer.validated_data.get("is_default"):
            templates.filter(is_default=True).update(is_default=False)
        serializer.save(project=project)
        return Response(serializer.data, status=status.HTTP_201_CREATED)


class IssueTemplateDetailEndpoint(BaseAPIView):
    def get(self, request, slug, project_id, template_id):
        _, templates = template_scope(request, slug, project_id)
        return Response(IssueTemplateSerializer(get_object_or_404(templates, pk=template_id)).data)

    @transaction.atomic
    def patch(self, request, slug, project_id, template_id):
        project, templates = template_scope(request, slug, project_id)
        Project.objects.select_for_update(of=("self",)).get(pk=project.id)
        template = get_object_or_404(templates.select_for_update(of=("self",)), pk=template_id)
        serializer = IssueTemplateSerializer(template, data=request.data, context={"project": project}, partial=True)
        serializer.is_valid(raise_exception=True)
        if serializer.validated_data.get("is_default"):
            IssueTemplatePrefillSerializer.normalized(
                serializer.validated_data.get("prefill", template.prefill), project
            )
            templates.filter(is_default=True).exclude(pk=template.id).update(is_default=False)
        serializer.save()
        return Response(serializer.data)

    @transaction.atomic
    def delete(self, request, slug, project_id, template_id):
        project, templates = template_scope(request, slug, project_id)
        Project.objects.select_for_update(of=("self",)).get(pk=project.id)
        template = get_object_or_404(templates, pk=template_id)
        templates.filter(pk=template.id).delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class IssueTemplateApplyEndpoint(BaseAPIView):
    def get(self, request, slug, project_id, template_id):
        project, templates = template_scope(request, slug, project_id)
        template = get_object_or_404(templates, pk=template_id)
        try:
            prefill = IssueTemplatePrefillSerializer.normalized(template.prefill, project)
        except ValidationError as exc:
            return Response({"code": "template_stale", "errors": exc.detail}, status=status.HTTP_409_CONFLICT)
        return Response({"template_id": template.id, "prefill": prefill})
