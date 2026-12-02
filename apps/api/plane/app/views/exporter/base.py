# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import io
from datetime import timedelta

from botocore.exceptions import BotoCoreError, ClientError
from django.conf import settings
from django.db import transaction
from django.db.models import BooleanField, Case, Value, When
from django.http import FileResponse
from django.urls import reverse
from django.utils import timezone
from rest_framework.exceptions import ParseError
from rest_framework.parsers import JSONParser
from rest_framework.response import Response

from plane.app.serializers import ExporterHistorySerializer
from plane.bgtasks.export_task import issue_export_task
from plane.db.models import ExporterHistory, User, Workspace
from plane.utils.order_queryset import EXPORTER_HISTORY_ORDER_BY_ALLOWLIST, sanitize_order_by
from plane.utils.report_exports import (
    ISSUES,
    MAX_PROJECTS,
    PLAN_VERSION,
    WORKLOGS,
    access_modes,
    check_manifest,
    export_bucket,
    export_plan,
    finished,
    normalize_rich_filters,
    rich_condition,
    scope_allowed,
    storage_client,
    storage_key,
)
from plane.utils.reporting import (
    PAGE_FIELDS,
    TIME_FIELDS,
    Keyset,
    ReportError,
    ReportErrorsMixin,
    choice,
    identifier,
    invalid,
    params_object,
    projects_for,
    query_budget,
    time_filters,
    value_list,
    workspace_membership,
)

from .. import BaseAPIView

_ERROR_CODES = {
    "scope_changed",
    "result_too_large",
    "storage_unavailable",
    "export_timeout",
    "export_failed",
    "queue_unavailable",
    "legacy_export",
    "invalid_plan",
    "claim_lost",
}


def _publish(export_id):
    try:
        queue = getattr(settings, "CELERY_EXPORT_TASK_QUEUE", "")
        if queue:
            issue_export_task.apply_async(args=[str(export_id)], queue=queue)
        else:
            issue_export_task.delay(str(export_id))
    except Exception:
        ExporterHistory.objects.filter(pk=export_id, status="queued").update(
            status="failed", reason="queue_unavailable", updated_at=timezone.now()
        )


def _create_job(request, member, kind):
    worklogs = kind == WORKLOGS
    extra = TIME_FIELDS | {"locale", "project_ids"} if worklogs else {"project", "multiple", "rich_filters"}
    body = params_object(request.data, extra | {"provider"})
    providers = ("csv", "xlsx") if worklogs else ("csv", "xlsx", "json")
    provider = choice(body.get("provider"), providers, "provider")
    project_key = "project_ids" if worklogs else "project"
    requested = value_list(body[project_key], project_key, allow_empty=not worklogs) if project_key in body else None
    multiple = body.get("multiple", False)
    if type(multiple) is not bool:
        invalid("multiple", "Expected a boolean.")
    rich = normalize_rich_filters(body.get("rich_filters", {}))
    profile_tz = request.user.user_timezone
    # Validate the same timezone-bound date compilation now; the worker uses
    # the saved timezone, not its host's timezone or a later profile change.
    rich_condition(rich, profile_tz)
    options = time_filters(body, query=False) if worklogs else {}
    options.pop("project_ids", None)
    if worklogs:
        options["locale"] = choice(body.get("locale", "en"), ("en", "zh-CN"), "locale")
    for key in ("date_from", "date_to"):
        if key in options:
            options[key] = options[key].isoformat()
    now = timezone.now()
    with transaction.atomic():
        # Serialize quota checks across workspaces for the actor, then across
        # actors for the workspace. No queue publication before DB commit.
        User.objects.select_for_update().only("id").get(pk=member.member_id)
        Workspace.objects.select_for_update().only("id").get(pk=member.workspace_id)
        member = workspace_membership(request.user, member.workspace.slug)
        modes = access_modes(member.workspace_id, member.member_id, kind, requested or None)
        if requested and set(requested) != modes.keys():
            raise ReportError(404, "scope_not_found", "Project scope not found.")
        if len(modes) > MAX_PROJECTS:
            raise ReportError(400, "query_too_large", "Select fewer projects before exporting.")
        active = ExporterHistory.objects.filter(status__in=("queued", "processing"))
        if (
            active.filter(initiated_by_id=member.member_id).count() >= 2
            or active.filter(workspace_id=member.workspace_id).count() >= 5
            or ExporterHistory.objects.filter(
                initiated_by_id=member.member_id, created_at__gte=now - timedelta(hours=1)
            ).count()
            >= 10
        ):
            raise ReportError(429, "rate_limited", "Export capacity exceeded; retry shortly.")
        plan = {
            "plan_version": PLAN_VERSION,
            "timezone": profile_tz,
            "access_modes": modes,
            "multiple": multiple,
        } | options
        job = ExporterHistory.objects.create(
            workspace_id=member.workspace_id,
            project=list(modes),
            initiated_by_id=member.member_id,
            provider=provider,
            type=kind,
            filters=plan,
            rich_filters=rich,
        )
        transaction.on_commit(lambda: _publish(job.pk))
    return Response(
        {
            "message": "Once the export is ready you will be able to download it",
            "export_id": job.pk,
            "status": "queued",
        },
        status=202 if worklogs else 200,
    )


def _history(member, kind):
    return (
        ExporterHistory.objects.filter(workspace_id=member.workspace_id, type=kind, initiated_by_id=member.member_id)
        .select_related(
            "initiated_by",
            "initiated_by__avatar_asset",
        )
        .defer("download_scope", "url", "rich_filters")
        .annotate(
            has_manifest=Case(
                When(download_scope__isnull=False, then=Value(True)), default=Value(False), output_field=BooleanField()
            )
        )
    )


def _serialize_page(request, member, kind, jobs):
    jobs = list(jobs)
    projects = {pk for job in jobs for pk in (job.project or [])}
    # One lookup per page, not per export. Unlike uncapped submission scope,
    # a history page may reference many projects from older submissions.
    current = {}
    requested = list(projects)
    for offset in range(0, len(requested), MAX_PROJECTS):
        current.update(
            access_modes(member.workspace_id, member.member_id, kind, requested[offset : offset + MAX_PROJECTS])
        )
    route = "worklog-export-download" if kind == WORKLOGS else "issue-export-download"
    results = []
    for job in jobs:
        row = dict(ExporterHistorySerializer(job).data)
        plan = export_plan(job)
        permitted = plan is not None and scope_allowed(plan, current)
        if not permitted:
            row["project"] = []
        row["url"] = None
        if permitted and job.has_manifest and job.key == storage_key(job) and finished(job):
            row["url"] = request.build_absolute_uri(
                reverse(route, kwargs={"slug": member.workspace.slug, "export_id": job.pk})
            )
        if job.reason in _ERROR_CODES:
            row["error_code"] = job.reason
        results.append(row)
    return results


class ExportJSONParser(JSONParser):
    def parse(self, stream, media_type=None, parser_context=None):
        max_bytes = 32 * 1024
        payload = stream.read(max_bytes + 1)
        if len(payload) > max_bytes:
            raise ParseError("Export request exceeds 32 KiB.")
        try:
            return super().parse(io.BytesIO(payload), media_type, parser_context)
        except RecursionError as exc:
            raise ParseError("Export request is nested too deeply.") from exc


class ExportAPIView(BaseAPIView):
    parser_classes = [ExportJSONParser]

    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        response["Cache-Control"] = "private, no-store"
        if response.status_code == 429:
            response["Retry-After"] = "60"
        return response


class ExportIssuesEndpoint(ExportAPIView):
    model = ExporterHistory
    serializer_class = ExporterHistorySerializer

    def post(self, request, slug):
        member = workspace_membership(request.user, slug)
        return _create_job(request, member, ISSUES)

    def get(self, request, slug):
        member = workspace_membership(request.user, slug)
        params = params_object(request.query_params, PAGE_FIELDS | {"order_by"})
        if not params.get("per_page") or not params.get("cursor"):
            return Response({"error": "per_page and cursor are required"}, status=400)
        return self.paginate(
            order_by=sanitize_order_by(
                params.get("order_by", "-created_at"), EXPORTER_HISTORY_ORDER_BY_ALLOWLIST, "-created_at"
            ),
            request=request,
            queryset=_history(member, ISSUES),
            max_offset=100_000,
            on_results=lambda rows: _serialize_page(request, member, ISSUES, rows),
        )


class ExportWorklogsEndpoint(ReportErrorsMixin, ExportAPIView):
    def post(self, request, slug):
        member = workspace_membership(request.user, slug)
        return _create_job(request, member, WORKLOGS)

    def get(self, request, slug):
        member = workspace_membership(request.user, slug)
        params = params_object(request.query_params, PAGE_FIELDS | {"project_id"})
        project = identifier(params["project_id"], "project_id") if "project_id" in params else None
        page = Keyset(params, [request.path, member.workspace_id, member.member_id, project])
        queryset = _history(member, WORKLOGS)
        if project is not None:
            projects_for(member, [project])
            queryset = queryset.filter(project=[project])
        data = page.queryset(
            queryset, [("created_at", True), ("id", True)], lambda job: (job.created_at, job.pk), lambda job: job
        )
        data["results"] = _serialize_page(request, member, WORKLOGS, data["results"])
        return Response(data)


class ExportDownloadEndpoint(ReportErrorsMixin, ExportAPIView):
    kind = ISSUES

    def get(self, request, slug, export_id):
        member = workspace_membership(request.user, slug)
        not_found = ReportError(404, "scope_not_found", "Export not found.")
        with query_budget():
            job = (
                ExporterHistory.objects.filter(
                    pk=export_id, workspace_id=member.workspace_id, initiated_by_id=member.member_id, type=self.kind
                )
                .defer("url", "rich_filters")
                .first()
            )
            if job is None:
                raise not_found
            plan = export_plan(job)
            if plan is None:
                raise ReportError(410, "export_expired", "This export is no longer available; request a new export.")
            if not scope_allowed(plan, access_modes(member.workspace_id, member.member_id, self.kind, job.project)):
                raise not_found
            params_object(request.query_params, set())
            if job.status != "completed":
                raise ReportError(409, "export_not_ready", "Export is not available for download.")
            if not finished(job) or job.download_scope is None or not job.key:
                raise ReportError(410, "export_expired", "This export is no longer available; request a new export.")
            if job.key != storage_key(job) or not check_manifest(job, plan, job.download_scope):
                raise not_found
        try:
            artifact = storage_client().get_object(Bucket=export_bucket(), Key=job.key)
        except (BotoCoreError, ClientError) as exc:
            raise ReportError(503, "export_unavailable", "Unable to download the export; retry shortly.") from exc
        response = FileResponse(
            artifact["Body"],
            as_attachment=True,
            filename=f"{'work-items' if self.kind == ISSUES else 'work-logs'}-{job.pk}.zip",
            content_type="application/zip",
        )
        if "ContentLength" in artifact:
            response["Content-Length"] = str(artifact["ContentLength"])
        response["X-Content-Type-Options"] = "nosniff"
        return response
