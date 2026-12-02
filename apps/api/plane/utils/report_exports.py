# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import json
import re
from itertools import batched
from time import monotonic
from zoneinfo import ZoneInfo

import boto3
from botocore import UNSIGNED
from botocore.config import Config
from django.conf import settings
from django.db.models import Q
from django.utils import timezone

from plane.app.permissions import ROLE
from plane.db.models import WorkspaceMember
from plane.utils.reporting import (
    ALL_ROLES,
    ReportError,
    GROUPS,
    MEMBER_ROLES,
    PRIORITIES,
    axis_condition,
    calendar_date,
    choice,
    identifier,
    invalid,
    issue_base,
    project_memberships,
    time_bounds,
    time_log_scope,
)

ISSUES = "issue_exports"
WORKLOGS = "issue_worklogs"
PREFIX = "exports-v2/"
PLAN_VERSION = 1
MAX_ROWS = 50_000
MAX_MANIFEST = 100_000
MAX_BYTES = 100 * 1024 * 1024
MAX_PROJECTS = 200
BATCH = 500

_UUID_KEYS = {
    "project_id": "project",
    "state_id": "state",
    "assignee_id": "assignee",
    "label_id": "label",
    "cycle_id": "cycle",
    "module_id": "module",
    "created_by_id": "created_by",
    "subscriber_id": "subscriber",
}
_DATE_KEYS = {"start_date", "target_date", "created_at", "updated_at"}
_ENUM_KEYS = {"state_group": GROUPS, "priority": PRIORITIES}
_MODES = {"own_guest": 0, "all_guest": 1, "all_member": 2}
_ARTIFACT_ID = re.compile(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}")


def normalize_rich_filters(expression):
    def fail(message):
        invalid("rich_filters", message)

    conditions = 0

    def visit(node, depth):
        nonlocal conditions
        if not isinstance(node, dict) or (not node and depth > 1) or depth > 5:
            fail("Expected a filter object at depth 1–5.")
        if operators := {"and", "or", "not"} & node.keys():
            if len(node) != 1:
                fail("A logical group must have exactly one operator.")
            operator = operators.pop()
            child = node[operator]
            if operator == "not":
                return {operator: visit(child, depth + 1)}
            if not isinstance(child, list) or not 1 <= len(child) <= 32:
                fail("Expected a non-empty list of conditions.")
            return {operator: [visit(item, depth + 1) for item in child]}
        leaf = {}
        for key, value in node.items():
            conditions += 1
            if conditions > 32:
                fail("Too many conditions.")
            field, _, op = key.partition("__")
            op = op if "__" in key else "exact"
            normalized = f"{field}__{op}"
            if normalized in leaf:
                fail("Duplicate field condition.")
            if field in _DATE_KEYS and op in ("exact", "range"):
                if op == "exact":
                    leaf[normalized] = calendar_date(value, "rich_filters").isoformat()
                else:
                    if isinstance(value, str):
                        value = value.split(",")
                    if not isinstance(value, list) or len(value) != 2:
                        fail("A date range must have exactly two dates.")
                    start, end = (calendar_date(item, "rich_filters") for item in value)
                    if start > end:
                        fail("Date range ends before it starts.")
                    leaf[normalized] = [start.isoformat(), end.isoformat()]
            elif (field in _UUID_KEYS or field in _ENUM_KEYS) and op in ("exact", "in"):

                def parse(item):
                    return (
                        choice(item, _ENUM_KEYS[field], "rich_filters")
                        if field in _ENUM_KEYS
                        else identifier(item, "rich_filters")
                    )

                if op == "exact":
                    leaf[normalized] = parse(value)
                elif isinstance(value, list) and 1 <= len(value) <= 50:
                    leaf[normalized] = sorted({parse(item) for item in value})
                else:
                    fail("Expected a list of 1–50 identities or enum values.")
            else:
                fail("Unsupported filter field or operation.")
        return leaf

    try:
        if len(json.dumps(expression, ensure_ascii=False).encode()) > 16 * 1024:
            fail("Filter expression exceeds 16 KiB.")
    except (TypeError, RecursionError, UnicodeError):
        fail("Invalid filter expression.")
    return visit(expression, 1)


def rich_condition(node, timezone_name):
    tz = ZoneInfo(timezone_name)

    def compile_node(node):
        if "not" in node:
            return ~compile_node(node["not"])
        for logic in ("and", "or"):
            if logic in node:
                predicates = iter(node[logic])
                condition = compile_node(next(predicates))
                for item in predicates:
                    if logic == "or":
                        condition |= compile_node(item)
                    else:
                        condition &= compile_node(item)
                return condition
        condition = Q()
        for key, value in node.items():
            field, op = key.split("__")
            if field in _DATE_KEYS:
                start, end = value if op == "range" else (value, value)
                bounds = {
                    "date_from": calendar_date(start, "rich_filters"),
                    "date_to": calendar_date(end, "rich_filters"),
                }
                condition &= Q(**time_bounds(bounds, field, tz if field.endswith("_at") else None))
            else:
                condition &= axis_condition(_UUID_KEYS.get(field, field), value if op == "in" else [value])
        return condition

    return compile_node(node)


def access_modes(workspace_id, actor_id, kind, project_ids=None):
    members = project_memberships(workspace_id, actor_id, ALL_ROLES if kind == ISSUES else MEMBER_ROLES)
    if project_ids is not None:
        members = members.filter(project_id__in=project_ids)
    rows = members.order_by("project_id").values_list("project_id", "role", "project__guest_view_all_features")
    return {
        str(project): "all_member" if role != ROLE.GUEST.value else "all_guest" if all_features else "own_guest"
        for project, role, all_features in rows[: MAX_PROJECTS + 1]
    }


def export_plan(job):
    plan = job.filters
    project_ids = {str(project) for project in (job.project or [])}
    if not isinstance(plan, dict) or plan.get("plan_version") != PLAN_VERSION or job.project is None:
        return None
    modes = plan.get("access_modes")
    if (
        not isinstance(modes, dict)
        or modes.keys() != project_ids
        or len(modes) > MAX_PROJECTS
        or any(not isinstance(mode, str) or mode not in _MODES for mode in modes.values())
    ):
        return None
    if job.type == WORKLOGS and any(mode != "all_member" for mode in modes.values()):
        return None
    return plan


def scope_allowed(plan, current):
    return all(_MODES.get(current.get(project), -1) >= _MODES[mode] for project, mode in plan["access_modes"].items())


def actor_active(job):
    return WorkspaceMember.objects.filter(
        workspace_id=job.workspace_id,
        workspace__deleted_at__isnull=True,
        member_id=job.initiated_by_id,
        member__is_active=True,
        is_active=True,
        role__in=MEMBER_ROLES,
    ).exists()


def scoped_issues(job, plan):
    modes = plan["access_modes"]
    if not modes:
        return issue_base(job.workspace_id, [])
    unrestricted = [project for project, mode in modes.items() if mode != "own_guest"]
    return issue_base(job.workspace_id, modes.keys()).filter(
        Q(project_id__in=unrestricted) | Q(created_by_id=job.initiated_by_id)
    )


def _all_present(queryset, expected_projects, deadline):
    for ids in batched(expected_projects, BATCH):
        if monotonic() >= deadline:
            raise ReportError(503, "query_timeout", "Export scope validation timed out; retry shortly.")
        actual = list(queryset.filter(pk__in=ids).values_list("pk", "project_id"))
        if len(actual) != len(ids) or any(expected_projects[str(pk)] != str(project) for pk, project in actual):
            return False
    return True


def check_manifest(job, plan, manifest, *, budget_seconds=3):
    deadline = monotonic() + budget_seconds
    if not actor_active(job) or not scope_allowed(
        plan, access_modes(job.workspace_id, job.initiated_by_id, job.type, job.project)
    ):
        return False
    if not isinstance(manifest, dict) or manifest.keys() != plan["access_modes"].keys():
        return False
    expected = {"issues": {}, "logs": {}}
    for project, entry in manifest.items():
        if not isinstance(entry, dict) or entry.keys() != expected.keys():
            return False
        if job.type == ISSUES and entry["logs"] != []:
            return False
        for kind, ids in entry.items():
            if not isinstance(ids, list) or len(expected["issues"]) + len(expected["logs"]) + len(ids) > MAX_MANIFEST:
                return False
            projects = expected[kind]
            for pk in ids:
                if not isinstance(pk, str) or not _ARTIFACT_ID.fullmatch(pk) or pk in projects:
                    return False
                projects[pk] = project
    base = scoped_issues(job, plan)
    return _all_present(base, expected["issues"], deadline) and (
        job.type == ISSUES or _all_present(time_log_scope(job.workspace_id, base), expected["logs"], deadline)
    )


def storage_key(job):
    return f"{PREFIX}{job.workspace_id}/{job.pk}.zip"


def export_bucket():
    return settings.AWS_EXPORT_STORAGE_BUCKET_NAME or settings.AWS_STORAGE_BUCKET_NAME


def storage_client(*, anonymous=False):
    options = {
        "config": Config(
            signature_version=UNSIGNED if anonymous else "s3v4",
            retries={"mode": "standard", "total_max_attempts": 3},
            connect_timeout=5,
            read_timeout=30,
        )
    }
    if settings.USE_MINIO or settings.AWS_S3_ENDPOINT_URL:
        options["endpoint_url"] = settings.AWS_S3_ENDPOINT_URL
    else:
        options["region_name"] = settings.AWS_REGION
    return boto3.client(
        "s3",
        aws_access_key_id=settings.AWS_ACCESS_KEY_ID,
        aws_secret_access_key=settings.AWS_SECRET_ACCESS_KEY,
        **options,
    )


def finished(job):
    return job.status == "completed" and job.expires_at is not None and job.expires_at > timezone.now()
