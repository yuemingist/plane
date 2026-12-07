# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import hashlib
import json

from django.db import IntegrityError, transaction
from django.db.models import Exists, OuterRef, Prefetch, Subquery
from django.http import Http404
from django.shortcuts import get_object_or_404
from django.utils.html import escape
from rest_framework import status
from rest_framework.exceptions import APIException, PermissionDenied, ValidationError
from rest_framework.response import Response

from plane.app.permissions import ROLE
from plane.app.serializers import ProjectListSerializer
from plane.app.serializers.template import ProjectTemplateInstantiateSerializer, ProjectTemplateSerializer
from plane.app.views.base import BaseAPIView
from plane.app.views.template.page import _require_active_workspace_member
from plane.bgtasks.webhook_task import model_activity
from plane.db.models import (
    DeployBoard,
    Intake,
    Issue,
    IssueLabel,
    IssueType,
    Label,
    Project,
    ProjectIdentifier,
    ProjectIssueType,
    ProjectMember,
    ProjectNetwork,
    ProjectTemplate,
    ProjectUserProperty,
    State,
    StateGroup,
    TemplateInstantiationRequest,
    UserFavorite,
    Workspace,
    WorkspaceMember,
)
from plane.utils.host import base_host


class ConflictError(APIException):
    status_code = status.HTTP_409_CONFLICT
    default_code = "conflict"
    default_detail = "Conflict."


PROJECT_BOOLEAN_FEATURE_FIELDS = (
    "cycle_view",
    "module_view",
    "issue_views_view",
    "page_view",
    "intake_view",
    "is_time_tracking_enabled",
    "is_parallel_cycles_enabled",
)


def _assert_project_replay_access(user, workspace, project):
    _require_active_workspace_member(user, workspace.slug, admin_only=False)
    if project.deleted_at is not None or project.archived_at is not None:
        raise Http404("Project does not exist.")
    project_member = ProjectMember.objects.filter(
        project_id=project.id,
        workspace_id=workspace.id,
        member=user,
        is_active=True,
        deleted_at__isnull=True,
    ).first()
    if project.network == ProjectNetwork.SECRET.value:
        if project_member is None or project_member.role < ROLE.MEMBER.value:
            raise PermissionDenied("You do not have permission to access this project.")
    elif project_member is not None and project_member.role < ROLE.MEMBER.value:
        raise PermissionDenied("You do not have permission to access this project.")


def _serialize_instantiated_project(user, slug, project_id):
    sort_order = ProjectUserProperty.objects.filter(
        user=user,
        project_id=OuterRef("pk"),
        workspace__slug=slug,
    ).values("sort_order")
    project = (
        Project.objects.filter(
            pk=project_id,
            workspace__slug=slug,
            deleted_at__isnull=True,
            archived_at__isnull=True,
        )
        .select_related("workspace", "workspace__owner", "default_assignee", "project_lead")
        .annotate(
            is_favorite=Exists(
                UserFavorite.objects.filter(
                    user=user,
                    entity_identifier=OuterRef("pk"),
                    entity_type="project",
                    project_id=OuterRef("pk"),
                )
            ),
            member_role=ProjectMember.objects.filter(
                project_id=OuterRef("pk"),
                member_id=user.id,
                is_active=True,
            ).values("role"),
            anchor=DeployBoard.objects.filter(
                entity_name="project",
                entity_identifier=OuterRef("pk"),
                workspace__slug=slug,
            ).values("anchor"),
            sort_order=Subquery(sort_order),
        )
        .prefetch_related(
            Prefetch(
                "project_projectmember",
                queryset=ProjectMember.objects.filter(workspace__slug=slug, is_active=True).select_related("member"),
                to_attr="members_list",
            )
        )
        .first()
    )
    if project is None:
        raise Http404("Project does not exist.")
    _assert_project_replay_access(user, project.workspace, project)
    return ProjectListSerializer(project).data


class WorkspaceProjectTemplateListCreateEndpoint(BaseAPIView):
    def get(self, request, slug):
        member = _require_active_workspace_member(request.user, slug, admin_only=False)
        templates = ProjectTemplate.objects.filter(workspace_id=member.workspace_id, is_active=True)
        return Response(ProjectTemplateSerializer(templates, many=True).data)

    @transaction.atomic
    def post(self, request, slug):
        member = _require_active_workspace_member(request.user, slug, admin_only=True)
        serializer = ProjectTemplateSerializer(
            data=request.data,
            context={"workspace_id": member.workspace_id},
        )
        serializer.is_valid(raise_exception=True)
        try:
            template = serializer.save(
                workspace_id=member.workspace_id,
                created_by=request.user,
                updated_by=request.user,
            )
        except IntegrityError as exc:
            raise ValidationError({"name": ["A project template with this name already exists."]}) from exc
        return Response(ProjectTemplateSerializer(template).data, status=status.HTTP_201_CREATED)


class WorkspaceProjectTemplateDetailEndpoint(BaseAPIView):
    def get(self, request, slug, template_id):
        member = _require_active_workspace_member(request.user, slug, admin_only=False)
        template = get_object_or_404(
            ProjectTemplate,
            pk=template_id,
            workspace_id=member.workspace_id,
            is_active=True,
        )
        return Response(ProjectTemplateSerializer(template).data)

    @transaction.atomic
    def patch(self, request, slug, template_id):
        member = _require_active_workspace_member(request.user, slug, admin_only=True)
        Workspace.objects.select_for_update(of=("self",)).get(pk=member.workspace_id)
        template = get_object_or_404(
            ProjectTemplate.objects.select_for_update(of=("self",)),
            pk=template_id,
            workspace_id=member.workspace_id,
            is_active=True,
        )
        serializer = ProjectTemplateSerializer(
            template,
            data=request.data,
            partial=True,
            context={"workspace_id": member.workspace_id},
        )
        serializer.is_valid(raise_exception=True)
        try:
            updated = serializer.save(version=template.version + 1, updated_by=request.user)
        except IntegrityError as exc:
            raise ValidationError({"name": ["A project template with this name already exists."]}) from exc
        return Response(ProjectTemplateSerializer(updated).data)

    @transaction.atomic
    def delete(self, request, slug, template_id):
        member = _require_active_workspace_member(request.user, slug, admin_only=True)
        template = get_object_or_404(
            ProjectTemplate.objects.select_for_update(of=("self",)),
            pk=template_id,
            workspace_id=member.workspace_id,
            is_active=True,
        )
        template.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)


class WorkspaceProjectTemplateInstantiateEndpoint(BaseAPIView):
    @transaction.atomic
    def post(self, request, slug, template_id):
        member = _require_active_workspace_member(request.user, slug, admin_only=False)
        workspace = Workspace.objects.select_for_update(of=("self",)).get(pk=member.workspace_id)

        serializer = ProjectTemplateInstantiateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data

        template = get_object_or_404(
            ProjectTemplate.objects.select_for_update(of=("self",)),
            pk=template_id,
            workspace_id=workspace.id,
            is_active=True,
        )

        project_name = (data.get("name") or template.default_project_name or "").strip()
        if not project_name:
            raise ValidationError({"name": ["Project name is required."]})
        identifier = data["identifier"]
        description = (
            data["description"] if "description" in data else (template.default_project_description or "")
        )
        cover_image = data["cover_image"] if "cover_image" in data else template.cover_image
        network = data.get("network", template.network)
        project_lead_id = data.get("project_lead")

        idempotency_key = (request.headers.get("Idempotency-Key") or "").strip()
        if len(idempotency_key) > 128:
            raise ValidationError({"idempotency_key": ["Idempotency-Key must be at most 128 characters."]})
        canonical_payload = json.dumps(
            {
                "template_id": str(template.id),
                "name": project_name,
                "identifier": identifier,
                "description": description,
                "cover_image": cover_image,
                "network": network,
                "project_lead": str(project_lead_id) if project_lead_id else None,
            },
            sort_keys=True,
        )
        payload_sha256 = hashlib.sha256(canonical_payload.encode("utf-8")).hexdigest()

        idempotency_record = None
        if idempotency_key:
            idempotency_record, created = TemplateInstantiationRequest.objects.select_for_update().get_or_create(
                workspace=workspace,
                actor=request.user,
                operation="project_template_instantiate",
                idempotency_key=idempotency_key,
                defaults={"payload_sha256": payload_sha256},
            )
            if not created:
                if idempotency_record.payload_sha256 != payload_sha256:
                    raise ConflictError({"error": "Idempotency key reused with a different payload."})
                if idempotency_record.target_id:
                    existing_project = Project.objects.filter(
                        pk=idempotency_record.target_id,
                        workspace=workspace,
                        deleted_at__isnull=True,
                    ).first()
                    if existing_project is None or existing_project.archived_at is not None:
                        raise Http404("Project does not exist.")
                    _assert_project_replay_access(request.user, workspace, existing_project)
                    return Response(
                        _serialize_instantiated_project(request.user, slug, existing_project.id),
                        status=status.HTTP_200_OK,
                    )

        if Project.objects.filter(workspace=workspace, name=project_name).exists():
            raise ValidationError({"name": ["PROJECT_NAME_ALREADY_EXIST"]})
        if (
            Project.objects.filter(workspace=workspace, identifier=identifier).exists()
            or ProjectIdentifier.objects.filter(workspace=workspace, name=identifier).exists()
        ):
            raise ValidationError({"identifier": ["PROJECT_IDENTIFIER_ALREADY_EXIST"]})

        lead_member = None
        if project_lead_id is not None:
            lead_member = WorkspaceMember.objects.filter(
                workspace=workspace,
                member_id=project_lead_id,
                member__is_active=True,
                member__is_bot=False,
                is_active=True,
                deleted_at__isnull=True,
                role__in=(ROLE.ADMIN.value, ROLE.MEMBER.value),
            ).first()
            if lead_member is None:
                raise ValidationError(
                    {"project_lead": ["The provided user is not an active member of this workspace."]}
                )

        if not template.states_config:
            raise ValidationError({"states_config": ["Template has no states configured."]})

        feature_kwargs = {
            field: bool((template.features or {}).get(field, False))
            for field in PROJECT_BOOLEAN_FEATURE_FIELDS
        }

        try:
            project = Project.objects.create(
                workspace=workspace,
                name=project_name,
                identifier=identifier,
                description=description,
                cover_image=cover_image,
                network=network,
                project_lead_id=project_lead_id,
                is_issue_type_enabled=bool(template.is_issue_type_enabled),
                created_by=request.user,
                updated_by=request.user,
                **feature_kwargs,
            )
            ProjectIdentifier.objects.create(
                name=project.identifier,
                project=project,
                workspace=workspace,
            )
        except IntegrityError as exc:
            raise ValidationError({"identifier": ["PROJECT_IDENTIFIER_ALREADY_EXIST"]}) from exc

        ProjectMember.objects.create(
            project=project,
            workspace=workspace,
            member=request.user,
            role=ROLE.ADMIN.value,
        )
        if lead_member is not None and str(lead_member.member_id) != str(request.user.id):
            ProjectMember.objects.create(
                project=project,
                workspace=workspace,
                member_id=lead_member.member_id,
                role=ROLE.ADMIN.value,
            )

        if project.intake_view:
            Intake.objects.create(
                name=f"{project.name} Intake",
                project=project,
                workspace=workspace,
                is_default=True,
            )
            State.all_state_objects.create(
                name="Triage",
                color="#4E5355",
                sequence=65000,
                group=StateGroup.TRIAGE.value,
                is_triage=True,
                project=project,
                workspace=workspace,
                created_by=request.user,
            )

        state_by_lower_name = {}
        default_state_obj = None
        for idx, state_cfg in enumerate(template.states_config):
            state_obj = State.objects.create(
                name=state_cfg["name"].strip(),
                description=state_cfg.get("description", ""),
                color=state_cfg.get("color") or "#60646C",
                group=state_cfg["group"],
                default=bool(state_cfg.get("default", False)),
                sequence=(idx + 1) * 15000,
                project=project,
                workspace=workspace,
                created_by=request.user,
            )
            state_by_lower_name[state_obj.name.lower()] = state_obj
            if state_obj.default and default_state_obj is None:
                default_state_obj = state_obj

        if default_state_obj is None:
            raise ValidationError({"states_config": ["States config must define exactly one default state."]})
        project.default_state = default_state_obj
        project.save(update_fields=["default_state"])

        label_by_lower_name = {}
        for label_cfg in template.labels_config or []:
            label_obj = Label.objects.create(
                project=project,
                workspace=workspace,
                name=label_cfg["name"].strip(),
                color=label_cfg.get("color") or "#60646C",
                description=label_cfg.get("description", ""),
                created_by=request.user,
            )
            label_by_lower_name[label_obj.name.lower()] = label_obj

        default_issue_type = None
        if template.is_issue_type_enabled:
            resolved_entries = {}
            first_non_epic_type = None
            first_type = None
            for type_cfg in template.issue_types_config or []:
                if type_cfg.get("issue_type_id"):
                    issue_type = IssueType.objects.filter(
                        pk=type_cfg["issue_type_id"],
                        workspace=workspace,
                        is_active=True,
                        deleted_at__isnull=True,
                    ).first()
                    if issue_type is None:
                        raise ConflictError({"issue_types_config": "Referenced work item type is no longer available."})
                else:
                    type_name = type_cfg["name"].strip()
                    issue_type = IssueType.objects.filter(
                        workspace=workspace,
                        name__iexact=type_name,
                        deleted_at__isnull=True,
                    ).first()
                    if issue_type is None:
                        issue_type = IssueType.objects.create(
                            workspace=workspace,
                            name=type_name,
                            description=type_cfg.get("description", ""),
                            is_epic=bool(type_cfg.get("is_epic", False)),
                            is_active=True,
                            level=int(type_cfg.get("level", 1 if type_cfg.get("is_epic") else 0)),
                            created_by=request.user,
                        )
                    elif not issue_type.is_active:
                        raise ConflictError({"issue_types_config": f"Work item type '{type_name}' is inactive."})

                is_default = bool(type_cfg.get("is_default", False))
                existing_entry = resolved_entries.get(issue_type.pk)
                if existing_entry is None:
                    resolved_entries[issue_type.pk] = {
                        "issue_type": issue_type,
                        "level": int(type_cfg.get("level", issue_type.level or 0)),
                        "is_default": is_default,
                    }
                else:
                    existing_entry["is_default"] = existing_entry["is_default"] or is_default
                    if "level" in type_cfg:
                        existing_entry["level"] = int(type_cfg["level"])

                if first_type is None:
                    first_type = issue_type
                if not issue_type.is_epic and first_non_epic_type is None:
                    first_non_epic_type = issue_type

            explicit_defaults = [entry["issue_type"] for entry in resolved_entries.values() if entry["is_default"]]
            if len(explicit_defaults) > 1:
                raise ValidationError(
                    {"issue_types_config": "Issue types config can define at most one default work item type."}
                )
            default_issue_type = explicit_defaults[0] if explicit_defaults else (first_non_epic_type or first_type)

            for entry in resolved_entries.values():
                issue_type = entry["issue_type"]
                is_canonical_default = default_issue_type is not None and issue_type.pk == default_issue_type.pk
                ProjectIssueType.objects.update_or_create(
                    project=project,
                    issue_type=issue_type,
                    defaults={
                        "workspace": workspace,
                        "level": entry["level"],
                        "is_default": is_canonical_default,
                        "created_by": request.user,
                    },
                )

        for idx, starter_cfg in enumerate(template.starter_items_config or []):
            state_name = (starter_cfg.get("state_name") or "").strip().lower()
            target_state = state_by_lower_name.get(state_name) if state_name else default_state_obj
            if target_state is None:
                raise ValidationError({"starter_items_config": f"Unknown state '{starter_cfg.get('state_name')}'."})

            desc_html = starter_cfg.get("description_html")
            if not desc_html:
                raw_desc = (starter_cfg.get("description") or "").strip()
                desc_html = (
                    "".join(f"<p>{escape(line)}</p>" for line in raw_desc.splitlines())
                    if raw_desc
                    else "<p></p>"
                )

            issue = Issue.objects.create(
                project=project,
                workspace=workspace,
                name=starter_cfg["name"].strip(),
                description_html=desc_html,
                state=target_state,
                priority=starter_cfg.get("priority") or "none",
                type=default_issue_type if project.is_issue_type_enabled else None,
                sort_order=(idx + 1) * 10000,
                created_by=request.user,
            )

            label_links = []
            for label_name in starter_cfg.get("label_names") or []:
                label_obj = label_by_lower_name.get(label_name.strip().lower())
                if label_obj is None:
                    raise ValidationError({"starter_items_config": f"Unknown label '{label_name}'."})
                label_links.append(
                    IssueLabel(
                        issue=issue,
                        label=label_obj,
                        project=project,
                        workspace=workspace,
                        created_by=request.user,
                    )
                )
            if label_links:
                IssueLabel.objects.bulk_create(label_links)

        if idempotency_record is not None:
            idempotency_record.target_id = project.id
            idempotency_record.save(update_fields=["target_id", "updated_at"])

        serialized = _serialize_instantiated_project(request.user, slug, project.id)
        origin = base_host(request=request, is_app=True)
        transaction.on_commit(
            lambda: model_activity.delay(
                model_name="project",
                model_id=str(project.id),
                requested_data={
                    "name": project.name,
                    "identifier": project.identifier,
                    "template_id": str(template.id),
                },
                current_instance=None,
                actor_id=request.user.id,
                slug=slug,
                origin=origin,
            ),
            robust=True,
        )
        return Response(serialized, status=status.HTTP_201_CREATED)
