# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Bounded artifact generation from a persisted, actor-scoped export plan."""

import csv
import io
import json
import logging
import shutil
import unicodedata
from collections import defaultdict
from datetime import timedelta
from tempfile import SpooledTemporaryFile
from zipfile import ZIP_DEFLATED, ZipFile

from botocore.exceptions import BotoCoreError, ClientError
from celery import shared_task
from celery.exceptions import SoftTimeLimitExceeded
from django.conf import settings
from django.db import connection, transaction
from django.db.models import Case, Count, F, Prefetch, Q, Sum, When
from django.db.models.functions import Length
from django.utils import timezone
from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.worksheet._writer import ALL_TEMP_FILES
from rest_framework.exceptions import ValidationError

from plane.db.models import (
    CycleIssue,
    ExporterHistory,
    FileAsset,
    IssueAssignee,
    IssueComment,
    IssueLabel,
    IssueLink,
    IssuePropertyType,
    IssuePropertyValue,
    IssueRelation,
    IssueSubscriber,
    ModuleIssue,
    ProjectMember,
)
from plane.utils.csv_utils import sanitize_csv_value
from plane.utils.porters.serializers.issue import ScopedIssueExportSerializer
from plane.utils.property_values import _format_property_value
from plane.utils.report_exports import (
    BATCH,
    ISSUES,
    MAX_BYTES,
    MAX_MANIFEST,
    MAX_ROWS,
    WORKLOGS,
    access_modes,
    actor_active,
    check_manifest,
    export_bucket,
    export_plan,
    normalize_rich_filters,
    rich_condition,
    scope_allowed,
    scoped_issues,
    storage_client,
    storage_key,
)
from plane.utils.reporting import (
    ReportError,
    apply_time_filters,
    query_budget,
    time_filters,
    time_log_scope,
    with_issue_dimensions,
)

logger = logging.getLogger(__name__)
SPOOL_SIZE = 4 * 1024 * 1024
FIXED_COLUMNS = tuple(ScopedIssueExportSerializer.Meta.fields)
LOG_COLUMNS = {
    "en": ("Work logs", ("Project", "Work Item ID", "Work Item", "Logged By", "Log Date", "Minutes", "Description")),
    "zh-CN": ("工时记录", ("项目", "工作项编号", "工作项标题", "记录人", "记录日期", "工时（分钟）", "说明")),
}


class ExportFailed(Exception):
    pass


class Budget:
    def __init__(self, projects):
        self.rows = self.bytes = self.ids = 0
        self.manifest = {str(project): {"issues": set(), "logs": set()} for project in projects}

    def remember(self, project, kind, pk):
        ids = self.manifest[str(project)][kind]
        pk = str(pk)
        if pk not in ids:
            self.ids += 1
            if self.ids > MAX_MANIFEST:
                raise ExportFailed("result_too_large")
            ids.add(pk)

    def row(self, data):
        self.rows += 1
        self.bytes += len(data.encode("utf-8"))
        if self.rows > MAX_ROWS or self.bytes > MAX_BYTES:
            raise ExportFailed("result_too_large")

    def scope(self):
        return {project: {kind: sorted(ids) for kind, ids in entry.items()} for project, entry in self.manifest.items()}


def spreadsheet_text(value):
    if not isinstance(value, str):
        return value
    # Some spreadsheet apps trim whitespace or format controls (BOM/bidi) or
    # normalize full-width symbols before deciding whether text is a formula.
    probe = unicodedata.normalize("NFKC", value)
    first = next((ch for ch in probe if not ch.isspace() and unicodedata.category(ch) not in ("Cc", "Cf")), None)
    if first is not None and first in "=+-@":
        return "'" + value
    return sanitize_csv_value(value)


def cell_value(value):
    if isinstance(value, (list, dict)):
        return json.dumps(value, ensure_ascii=False, default=str)
    return value


def emit_file(raw, provider, columns, rows, sheet, budget):
    if provider == "json":
        raw.write(b"[")
        for index, row in enumerate(rows):
            packed = json.dumps(row, ensure_ascii=False, default=str)
            budget.row(packed)
            raw.write((("," if index else "") + packed).encode("utf-8"))
        raw.write(b"]")
        return
    if provider == "csv":
        buffer = io.StringIO(newline="")
        writer = csv.writer(buffer)
        raw.write(b"\xef\xbb\xbf")

        def csv_row(values, *, count=False):
            writer.writerow([spreadsheet_text(cell_value(value)) for value in values])
            packed = buffer.getvalue()
            if count:
                budget.row(packed)
            raw.write(packed.encode("utf-8"))
            buffer.seek(0)
            buffer.truncate()

        csv_row(columns.values())
        for row in rows:
            csv_row((row.get(key) for key in columns), count=True)
        return
    if provider != "xlsx":
        raise ExportFailed("invalid_plan")
    workbook = Workbook(write_only=True)
    worksheet = workbook.create_sheet(sheet)

    def cells(values):
        for value in values:
            value = cell_value(value)
            if isinstance(value, str):
                cell = WriteOnlyCell(worksheet, ILLEGAL_CHARACTERS_RE.sub("", value))
                cell.data_type = "s"
                yield cell
            else:
                yield value

    try:
        worksheet.append(cells(columns.values()))
        for row in rows:
            budget.row(json.dumps(row, ensure_ascii=False, default=str))
            worksheet.append(cells(row.get(key) for key in columns))
        workbook.save(raw)
    finally:
        if not worksheet.closed:
            worksheet.close()
        # Failed iterators may leave openpyxl's temporary worksheet file behind.
        if worksheet._writer and worksheet._writer.out in ALL_TEMP_FILES:
            worksheet._writer.cleanup()
        workbook.close()


def _same_issue(queryset):
    return queryset.filter(workspace_id=F("issue__workspace_id"), project_id=F("issue__project_id"))


def _edge_query(model, related, *, project_bound=False, workspace_label=False):
    query = _same_issue(model.objects.all())
    if project_bound:
        query = query.filter(**{f"{related}__workspace_id": F("workspace_id"), f"{related}__deleted_at__isnull": True})
        if workspace_label:
            query = query.filter(Q(label__project_id=F("project_id")) | Q(label__project_id__isnull=True))
        else:
            query = query.filter(**{f"{related}__project_id": F("project_id")})
    return query.select_related(related)


def _scoped_properties(candidates):
    return IssuePropertyValue.objects.filter(
        issue_id__in=candidates.values("pk"),
        issue_property__is_active=True,
        issue_property__deleted_at__isnull=True,
        issue_property__project_id=F("issue__project_id"),
        issue_property__workspace_id=F("issue__workspace_id"),
    ).order_by()


def _columns(queryset):
    names = list(
        _scoped_properties(queryset)
        .values_list("issue_property__name", flat=True)
        .order_by("issue_property__name")
        .distinct()[:1001]
    )
    if len(names) > 1000:
        raise ExportFailed("result_too_large")
    result = {column: column.replace("_", " ").title() for column in FIXED_COLUMNS}
    prop_keys = {}
    for name in names:
        key = name
        while key in result:
            key += " (property)"
        prop_keys[name] = key
        result[key] = key
    return result, prop_keys


def _property_rows(candidates, prop_keys):
    result = defaultdict(dict)
    if not prop_keys:
        return result
    values = list(_scoped_properties(candidates).select_related("issue_property")[: MAX_MANIFEST + 1])
    if len(values) > MAX_MANIFEST:
        raise ExportFailed("result_too_large")
    member_projects = {
        row.issue_property.project_id for row in values if row.issue_property.property_type == IssuePropertyType.MEMBER
    }
    names = {
        (project, str(user)): name
        for project, user, name in ProjectMember.objects.filter(
            project_id__in=member_projects,
            workspace_id=F("project__workspace_id"),
            member_id__isnull=False,
        ).values_list("project_id", "member_id", "member__display_name")
    }
    for row in values:
        prop = row.issue_property
        if prop.name not in prop_keys:
            continue
        if prop.property_type == IssuePropertyType.MEMBER:
            members = row.value if isinstance(row.value, list) else [row.value]
            value = "|".join(names.get((prop.project_id, str(member)), "") for member in members)
        else:
            value = _format_property_value(prop, row.value)
        result[row.issue_id][prop_keys[prop.name]] = value
    return result


def _bound_related(queryset, field=None):
    if field is None:
        if queryset.order_by().values("pk")[: MAX_MANIFEST + 1].count() > MAX_MANIFEST:
            raise ExportFailed("result_too_large")
        return
    measured = queryset.aggregate(size=Sum(Length(field), default=0), rows=Count("pk"))
    # PostgreSQL Length is characters; bound the largest UTF-8 representation.
    if measured["size"] > MAX_BYTES // 4 or measured["rows"] > MAX_MANIFEST:
        raise ExportFailed("result_too_large")


def _issue_batch(base, ids, prop_keys, budget):
    qs = base.filter(pk__in=ids)
    visible = base.values("pk")
    targets = base.select_related("project").only("id", "sequence_id", "parent_id", "project_id", "project__identifier")
    children = targets.filter(parent_id__in=ids)
    outgoing = _same_issue(IssueRelation.objects.filter(issue_id__in=ids, related_issue_id__in=visible))
    incoming = _same_issue(IssueRelation.objects.filter(related_issue_id__in=ids, issue_id__in=visible))
    comments = _same_issue(IssueComment.objects.filter(issue_id__in=ids))
    links = _same_issue(IssueLink.objects.filter(issue_id__in=ids))
    assignees = _edge_query(IssueAssignee, "assignee").filter(issue_id__in=ids)
    subscribers = _edge_query(IssueSubscriber, "subscriber").filter(issue_id__in=ids)
    labels = _edge_query(IssueLabel, "label", project_bound=True, workspace_label=True).filter(issue_id__in=ids)
    cycles = _edge_query(CycleIssue, "cycle", project_bound=True).filter(issue_id__in=ids)
    modules = _edge_query(ModuleIssue, "module", project_bound=True).filter(issue_id__in=ids)
    _bound_related(comments, "comment_stripped")
    for related in (children, outgoing, incoming, links, assignees, subscribers, labels, cycles, modules):
        _bound_related(related)
    properties = _property_rows(qs, prop_keys)
    attachments = dict(
        FileAsset.objects.filter(
            issue_id__in=ids,
            entity_type=FileAsset.EntityTypeContext.ISSUE_ATTACHMENT,
            is_deleted=False,
            is_uploaded=True,
            project_id=F("issue__project_id"),
            workspace_id=F("issue__workspace_id"),
        )
        .order_by()
        .values_list("issue_id")
        .annotate(number=Count("pk"))
    )
    rows = (
        with_issue_dimensions(qs)
        .select_related("project", "created_by")
        .defer("description_html", "description_json", "description_binary", "description_stripped")
        .annotate(
            scoped_estimate=Case(
                When(
                    estimate_point__deleted_at__isnull=True,
                    estimate_point__project_id=F("project_id"),
                    estimate_point__workspace_id=F("workspace_id"),
                    then=F("estimate_point__value"),
                )
            )
        )
        .prefetch_related(
            Prefetch("parent", queryset=targets, to_attr="scoped_parent"),
            Prefetch("parent_issue", queryset=children, to_attr="scoped_children"),
            Prefetch(
                "issue_relation",
                queryset=outgoing.select_related("related_issue__project").only(
                    "issue_id",
                    "related_issue_id",
                    "relation_type",
                    "related_issue__sequence_id",
                    "related_issue__project_id",
                    "related_issue__project__identifier",
                ),
                to_attr="scoped_outgoing",
            ),
            Prefetch(
                "issue_related",
                queryset=incoming.select_related("issue__project").only(
                    "issue_id",
                    "related_issue_id",
                    "relation_type",
                    "issue__sequence_id",
                    "issue__project_id",
                    "issue__project__identifier",
                ),
                to_attr="scoped_incoming",
            ),
            Prefetch(
                "issue_comments",
                queryset=comments.select_related("actor")
                .only("issue_id", "comment_stripped", "actor_id", "actor__first_name", "actor__last_name", "created_at")
                .order_by("created_at"),
                to_attr="scoped_comments",
            ),
            Prefetch("issue_link", queryset=links, to_attr="scoped_links"),
            Prefetch("issue_assignee", queryset=assignees, to_attr="scoped_assignees"),
            Prefetch("issue_subscribers", queryset=subscribers, to_attr="scoped_subscribers"),
            Prefetch("label_issue", queryset=labels, to_attr="scoped_labels"),
            Prefetch("issue_cycle", queryset=cycles, to_attr="scoped_cycles"),
            Prefetch("issue_module", queryset=modules, to_attr="scoped_modules"),
        )
        .order_by("id")
    )
    payload = []
    for row in rows:
        budget.remember(row.project_id, "issues", row.id)
        dependencies = [
            *row.scoped_children,
            *(edge.related_issue for edge in row.scoped_outgoing),
            *(edge.issue for edge in row.scoped_incoming),
        ]
        if row.scoped_parent:
            dependencies.append(row.scoped_parent)
        for dependency in dependencies:
            budget.remember(dependency.project_id, "issues", dependency.id)
        row.attachment_count = attachments.get(row.id, 0)
        row.link_count = len(row.scoped_links)
        row.sub_issues_count = len(row.scoped_children)
        payload.append(dict(ScopedIssueExportSerializer(row).data) | properties[row.id])
    return payload


def _batches(queryset):
    after = None
    while True:
        page = queryset.filter(id__gt=after) if after is not None else queryset
        with query_budget(10000):
            ids = list(page.order_by("id").values_list("id", flat=True)[:BATCH])
        if not ids:
            return
        yield ids
        after = ids[-1]


def issue_rows(base, filtered, prop_keys, budget):
    for ids in _batches(filtered):
        with query_budget(10000):
            # Reapply the filters when loading the batch, not just in its ID scan.
            allowed = filtered.filter(pk__in=ids).values("pk")
            rows = _issue_batch(base, allowed, prop_keys, budget)
        yield from rows


def worklog_rows(queryset, budget):
    for ids in _batches(queryset):
        with query_budget(10000):
            rows = list(
                queryset.filter(id__in=ids)
                .select_related("project", "created_by", "issue")
                .only(
                    "id",
                    "project_id",
                    "project__name",
                    "project__identifier",
                    "issue_id",
                    "issue__sequence_id",
                    "issue__name",
                    "created_by_id",
                    "created_by__display_name",
                    "date",
                    "duration_minutes",
                    "description",
                )
                .order_by("id")
            )
        for row in rows:
            budget.remember(row.project_id, "issues", row.issue_id)
            budget.remember(row.project_id, "logs", row.id)
            yield dict(
                zip(
                    range(7),
                    (
                        row.project.name,
                        f"{row.project.identifier}-{row.issue.sequence_id}",
                        row.issue.name,
                        row.created_by.display_name if row.created_by_id else "",
                        row.date,
                        row.duration_minutes,
                        row.description,
                    ),
                    strict=True,
                )
            )


def _zip_files(job, plan, archive_file):
    base = scoped_issues(job, plan)
    budget = Budget(job.project)
    uncompressed = 0
    with query_budget(10000):
        if job.type == ISSUES:
            rich = normalize_rich_filters(job.rich_filters)
            filtered = with_issue_dimensions(base).filter(rich_condition(rich, plan["timezone"]))
            projects = job.project if job.project and plan["multiple"] else [None]
        else:
            filters = time_filters(plan, query=False)
            filtered = apply_time_filters(time_log_scope(job.workspace_id, base), filters)
            projects = [None]
        if filtered.values("pk")[: MAX_ROWS + 1].count() > MAX_ROWS:
            raise ExportFailed("result_too_large")
    with ZipFile(archive_file, "w", compression=ZIP_DEFLATED) as zip_file:
        for project in projects:
            work = filtered.filter(project_id=project) if project else filtered
            if job.type == ISSUES:
                with query_budget(10000):
                    columns, keys = _columns(work)
                sheet = "Work items"
                rows = issue_rows(base, work, keys, budget)
            else:
                sheet, labels = LOG_COLUMNS[plan["locale"]]
                columns = dict(enumerate(labels))
                rows = worklog_rows(work, budget)
            stem = f"{'work-items' if job.type == ISSUES else 'work-logs'}-{project or job.workspace_id}"
            with SpooledTemporaryFile(max_size=SPOOL_SIZE) as raw:
                emit_file(raw, job.provider, columns, rows, sheet, budget)
                uncompressed += raw.tell()
                if uncompressed > MAX_BYTES:
                    raise ExportFailed("result_too_large")
                raw.seek(0)
                with zip_file.open(f"{stem}.{job.provider}", "w") as archived:
                    shutil.copyfileobj(raw, archived, length=64 * 1024)
    if archive_file.tell() > MAX_BYTES:
        raise ExportFailed("result_too_large")
    archive_file.seek(0)
    return budget.scope()


def upload_to_s3(archive, key):
    bucket = export_bucket()
    storage_client().upload_fileobj(archive, bucket, key, ExtraArgs={"ContentType": "application/zip"})
    # Catch storage policy misconfiguration before publishing a completed job.
    # This is a guard, not a replacement for a private bucket/prefix policy.
    try:
        result = storage_client(anonymous=True).get_object(Bucket=bucket, Key=key, Range="bytes=0-0")
    except ClientError as exc:
        if exc.response.get("ResponseMetadata", {}).get("HTTPStatusCode") in (401, 403, 404):
            return
        raise
    result["Body"].close()
    raise ExportFailed("storage_unavailable")


def discard(key, *, legacy=False):
    try:
        bucket = settings.AWS_STORAGE_BUCKET_NAME if legacy else export_bucket()
        storage_client().delete_object(Bucket=bucket, Key=key)
    except (BotoCoreError, ClientError):
        logger.warning("Unable to clean an export object; storage lifecycle cleanup is required")
        return False
    return True


@shared_task(soft_time_limit=240, time_limit=300)
def issue_export_task(export_id=None, **legacy):
    if export_id is None:
        # Old broker messages have no trustworthy plan. Never take scope from them.
        if token := legacy.get("token_id"):
            ExporterHistory.objects.filter(token=token, status="queued", filters__plan_version__isnull=True).update(
                status="failed", reason="legacy_export", updated_at=timezone.now(), url=None
            )
        return
    started = timezone.now()
    claim = ExporterHistory.objects.filter(pk=export_id, status="queued")
    if not claim.update(status="processing", updated_at=started):
        return
    owned = ExporterHistory.objects.filter(pk=export_id, status="processing", updated_at=started)
    job = owned.first()
    if not job:
        return
    key = storage_key(job)
    started_upload = False
    try:
        plan = export_plan(job)
        if plan is None or job.type not in (ISSUES, WORKLOGS):
            raise ExportFailed("invalid_plan")
        with query_budget(10000):
            if not actor_active(job) or not scope_allowed(
                plan, access_modes(job.workspace_id, job.initiated_by_id, job.type, job.project)
            ):
                raise ExportFailed("scope_changed")
        with SpooledTemporaryFile(max_size=SPOOL_SIZE) as archive:
            at_top_level = not connection.in_atomic_block
            with transaction.atomic():
                if at_top_level:
                    with connection.cursor() as cursor:
                        cursor.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
                manifest = _zip_files(job, plan, archive)
            with query_budget(10000):
                if not check_manifest(job, plan, manifest, budget_seconds=10):
                    raise ExportFailed("scope_changed")
            started_upload = True
            upload_to_s3(archive, key)
            with query_budget(10000):
                if not check_manifest(job, plan, manifest, budget_seconds=10):
                    raise ExportFailed("scope_changed")
                now = timezone.now()
                if not owned.update(
                    status="completed",
                    key=key,
                    url=None,
                    reason="",
                    download_scope=manifest,
                    updated_at=now,
                    expires_at=now + timedelta(days=7),
                ):
                    raise ExportFailed("claim_lost")
        return
    except ExportFailed as exc:
        reason = str(exc)
    except (SoftTimeLimitExceeded, ReportError):
        reason = "export_timeout"
    except (BotoCoreError, ClientError):
        reason = "storage_unavailable"
    except (ValidationError, KeyError, ValueError):
        reason = "invalid_plan"
    except Exception as exc:
        reason = "export_failed"
        logger.error("Export %s failed with %s", export_id, type(exc).__name__)
    if started_upload:
        discard(key)
    owned.update(status="failed", reason=reason, url=None, updated_at=timezone.now())


@shared_task
def recover_stale_exports():
    now = timezone.now()
    stale = ExporterHistory.objects.filter(
        Q(status="processing", updated_at__lt=now - timedelta(minutes=10))
        | Q(status="queued", created_at__lt=now - timedelta(hours=1))
    )
    for job in stale.only("id", "workspace_id", "type", "project", "filters", "status", "updated_at")[:200]:
        if (
            stale.filter(pk=job.pk, status=job.status, updated_at=job.updated_at).update(
                status="failed", reason="export_timeout", url=None, updated_at=now
            )
            and export_plan(job) is not None
        ):
            discard(storage_key(job))
