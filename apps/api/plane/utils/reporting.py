# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Shared, actor-scoped historical reporting queries and HTTP validation helpers."""

import hashlib
import json
import re
from contextlib import contextmanager
from datetime import UTC, date, datetime, time, timedelta
from uuid import UUID

from django.core import signing
from django.core.cache import cache
from django.db import OperationalError, connection, transaction
from django.db.models import Case, CharField, Exists, F, OuterRef, Q, Value, When
from django.http import QueryDict
from rest_framework.exceptions import APIException, PermissionDenied, ValidationError
from rest_framework.response import Response

from plane.app.permissions import ROLE
from plane.db.models import (
    CycleIssue,
    Issue,
    IssueAssignee,
    IssueLabel,
    IssueSubscriber,
    IssueTimeLog,
    ModuleIssue,
    Project,
    ProjectMember,
    StateGroup,
    WorkspaceMember,
)

MEMBER_ROLES = (ROLE.ADMIN.value, ROLE.MEMBER.value)
ALL_ROLES = (*MEMBER_ROLES, ROLE.GUEST.value)
GROUPS = ("backlog", "unstarted", "started", "completed", "cancelled", "unassigned")
PRIORITIES = tuple(key for key, _ in Issue.PRIORITY_CHOICES)
AXES = ("project", "assignee", "cycle", "module", "state", "state_group", "priority", "type")
ISSUE_LISTS = {
    "project_ids": "project",
    "state_ids": "state",
    "state_groups": "state_group",
    "priorities": "priority",
    "assignee_ids": "assignee",
    "cycle_ids": "cycle",
    "module_ids": "module",
    "label_ids": "label",
    "created_by_ids": "created_by",
}
DATE_FIELDS = {"date_from", "date_to"}
PAGE_FIELDS = {"per_page", "cursor"}
TIME_FIELDS = DATE_FIELDS | {"member_ids"}
ISSUE_FIELDS = DATE_FIELDS | ISSUE_LISTS.keys()
MANY_FIELDS = {
    "assignee": (IssueAssignee, "assignee", False),
    "cycle": (CycleIssue, "cycle", True),
    "module": (ModuleIssue, "module", True),
    "label": (IssueLabel, "label", True),
    "subscriber": (IssueSubscriber, "subscriber", False),
}


class ReportError(APIException):
    def __init__(self, status, code, message):
        self.status_code = status
        super().__init__({"code": code, "message": message})


class ReportErrorsMixin:
    def handle_exception(self, exc):
        response = super().handle_exception(exc)
        if isinstance(exc, ReportError):
            if response.status_code == 429:
                response["Retry-After"] = "60"
            return response
        if isinstance(exc, ValidationError):
            fields = exc.detail if isinstance(exc.detail, dict) else {"request": exc.detail}
            return Response(
                {"code": "invalid_parameters", "message": "Invalid parameters.", "fields": fields}, status=400
            )
        if isinstance(exc, APIException):
            response.data = {"code": exc.default_code, "message": str(response.data.get("detail", exc.default_detail))}
        return response


def invalid(field, message="Invalid value."):
    raise ValidationError({field: [message]})


def params_object(data, allowed):
    if isinstance(data, QueryDict):
        if any(len(values) != 1 for _, values in data.lists()):
            invalid("query", "Use one parameter per field.")
        data = data.dict()
    if not isinstance(data, dict) or data.keys() - allowed:
        invalid("request", "Unknown fields or invalid object.")
    return data


def identifier(value, field):
    if not isinstance(value, str):
        invalid(field, "Expected a UUID string.")
    try:
        return str(UUID(value))
    except ValueError:
        invalid(field, "Expected a UUID string.")


def calendar_date(value, field):
    if isinstance(value, str) and re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        try:
            return date.fromisoformat(value)
        except ValueError:
            pass
    invalid(field, "Expected a YYYY-MM-DD date.")


def choice(value, choices, field):
    if not isinstance(value, str) or value not in choices:
        invalid(field, "Unsupported value.")
    return value


def value_list(value, field, *, query=False, choices=None, allow_empty=False):
    if query and isinstance(value, str):
        value = value.split(",")
    if not isinstance(value, list) or not (0 if allow_empty else 1) <= len(value) <= 50:
        invalid(field, "Expected up to 50 non-empty values.")
    if choices is None:
        return sorted({identifier(item, field) for item in value})
    return sorted({choice(item, choices, field) for item in value})


def dates(params, *, allow_blank=False):
    result = {
        key: calendar_date(params[key], key)
        for key in sorted(DATE_FIELDS)
        if key in params and not (allow_blank and params[key] == "")
    }
    if len(result) == 2 and result["date_from"] > result["date_to"]:
        invalid("date_to", "Must be on or after date_from.")
    return result


def time_filters(params, *, query=True):
    return dates(params, allow_blank=query) | {
        key: value_list(params[key], key, query=query) for key in ("member_ids", "project_ids") if key in params
    }


def issue_filters(params, *, legacy=False, query=True):
    result = dates(params, allow_blank=legacy)
    for key in ISSUE_LISTS.keys() & params.keys():
        choices = {"state_groups": GROUPS, "priorities": PRIORITIES}.get(key)
        result[key] = value_list(params[key], key, query=query, choices=choices)
    if "project_id" in params:
        if "project_ids" in params:
            invalid("project_ids", "Use either project_id or project_ids.")
        if not (legacy and params["project_id"] == ""):
            result["project_ids"] = [identifier(params["project_id"], "project_id")]
    return result


def time_bounds(params, field, tz=None):
    start, end = params.get("date_from"), params.get("date_to")
    result = {}
    try:
        if start:
            result[f"{field}__gte"] = datetime.combine(start, time.min, tz).astimezone(UTC) if tz else start
        if end and not tz:
            result[f"{field}__lte"] = end
        elif end and end != date.max:
            result[f"{field}__lt"] = datetime.combine(end + timedelta(days=1), time.min, tz).astimezone(UTC)
    except OverflowError:
        invalid("date_from", "Date is outside the supported timezone range.")
    return result


def workspace_membership(user, slug, roles=MEMBER_ROLES):
    member = WorkspaceMember.objects.filter(
        workspace__slug=slug, workspace__deleted_at__isnull=True, member=user, is_active=True, role__in=roles
    ).first()
    if member is None or not user.is_active:
        raise PermissionDenied()
    return member


def project_memberships(workspace_id, actor_id, roles=MEMBER_ROLES, *, many=False):
    actor = {"member_id__in": actor_id} if many else {"member_id": actor_id}
    return ProjectMember.objects.filter(
        workspace_id=workspace_id,
        **actor,
        is_active=True,
        role__in=roles,
        project__workspace_id=workspace_id,
        project__archived_at__isnull=True,
        project__deleted_at__isnull=True,
    )


def projects_for(member, requested=None, *, legacy=False):
    memberships = project_memberships(member.workspace_id, member.member_id)
    projects = Project.objects.filter(
        workspace_id=member.workspace_id, archived_at__isnull=True, pk__in=memberships.values("project_id")
    ).order_by()
    if requested is not None:
        projects = projects.filter(pk__in=requested)
        if projects.count() != len(requested):
            if legacy:
                raise PermissionDenied()
            raise ReportError(404, "scope_not_found", "Project scope not found.")
    return projects


def issue_base(workspace_id, project_ids):
    return (
        Issue.objects.filter(
            workspace_id=workspace_id,
            project_id__in=project_ids,
            project__workspace_id=workspace_id,
            project__deleted_at__isnull=True,
            project__archived_at__isnull=True,
            is_draft=False,
        )
        .exclude(state__group=StateGroup.TRIAGE)
        .order_by()
    )


def with_issue_dimensions(queryset):
    good_state = Q(
        state_id__isnull=False,
        state__deleted_at__isnull=True,
        state__project_id=F("project_id"),
        state__workspace_id=F("workspace_id"),
    )
    good_type = Q(
        type_id__isnull=False,
        type__deleted_at__isnull=True,
        type__workspace_id=F("workspace_id"),
    )
    return queryset.annotate(
        scoped_state=Case(When(good_state, then=F("state_id"))),
        scoped_state_name=Case(When(good_state, then=F("state__name"))),
        scoped_group=Case(
            When(good_state, then=F("state__group")), default=Value("unassigned"), output_field=CharField()
        ),
        scoped_type=Case(When(good_type, then=F("type_id"))),
        scoped_type_name=Case(When(good_type, then=F("type__name"))),
    )


def related_axis(axis):
    model, field, project_scoped = MANY_FIELDS[axis]
    edges = model.objects.filter(
        issue_id=OuterRef("pk"), workspace_id=OuterRef("workspace_id"), project_id=OuterRef("project_id")
    )
    if project_scoped:
        edges = edges.filter(**{f"{field}__deleted_at__isnull": True, f"{field}__workspace_id": F("workspace_id")})
        if axis == "label":
            edges = edges.filter(Q(label__project_id=F("project_id")) | Q(label__project_id__isnull=True))
        else:
            edges = edges.filter(**{f"{field}__project_id": F("project_id")})
    return edges.order_by(), f"{field}_id"


SCALAR_AXES = {
    "project": "project_id",
    "state": "scoped_state",
    "state_group": "scoped_group",
    "priority": "priority",
    "type": "scoped_type",
    "created_by": "created_by_id",
}


def axis_condition(axis, values):
    if axis in MANY_FIELDS:
        edges, key = related_axis(axis)
        if values is None:
            return ~Q(Exists(edges))
        return Q(Exists(edges.filter(**{f"{key}__in": values})))
    return Q(**{f"{SCALAR_AXES[axis]}__isnull": True}) if values is None else Q(**{f"{SCALAR_AXES[axis]}__in": values})


def apply_issue_filters(queryset, filters):
    for key, axis in ISSUE_LISTS.items():
        if key in filters:
            queryset = queryset.filter(axis_condition(axis, filters[key]))
    return queryset


def time_log_scope(workspace_id, issues):
    return IssueTimeLog.objects.filter(
        workspace_id=workspace_id,
        issue_id__in=issues.values("pk"),
        project_id=F("issue__project_id"),
    ).order_by()


def apply_time_filters(queryset, filters):
    if "member_ids" in filters:
        queryset = queryset.filter(created_by_id__in=filters["member_ids"])
    return queryset.filter(**time_bounds(filters, "date"))


def _key(value):
    if isinstance(value, (UUID, date, datetime)):
        return value.isoformat() if isinstance(value, date) else str(value)
    raise TypeError(f"Unexpected cursor type: {type(value)}")


class Keyset:
    def __init__(self, params, binding):
        page = params.get("per_page", "50")
        if not isinstance(page, str) or not re.fullmatch(r"[0-9]{1,3}", page) or not 1 <= int(page) <= 100:
            invalid("per_page", "Expected an integer between 1 and 100.")
        self.size = int(page)
        self.binding = hashlib.sha256(
            json.dumps([binding, self.size], sort_keys=True, default=_key).encode()
        ).hexdigest()
        self.after = None
        if "cursor" in params:
            try:
                if not isinstance(params["cursor"], str) or len(params["cursor"]) > 2048:
                    raise signing.BadSignature()
                stored, self.after = signing.loads(params["cursor"], salt="reporting.keyset.v1", max_age=86400)
                if self.binding != stored:
                    raise signing.BadSignature()
            except (signing.BadSignature, ValueError, TypeError):
                invalid("cursor", "Invalid or expired cursor for this request.")

    def result(self, rows, key, render):
        page = rows[: self.size]
        next_cursor = None
        if len(rows) > self.size:
            values = json.loads(json.dumps(key(page[-1]), default=_key))
            next_cursor = signing.dumps([self.binding, values], salt="reporting.keyset.v1")
        return {"results": [render(row) for row in page], "next_cursor": next_cursor}

    def queryset(self, queryset, order, key, render):
        # Each sort uses NULLS LAST, and the final field(s) uniquely identify a row/bucket.
        if self.after is not None:
            later, prefix = Q(pk__in=[]), Q()
            for (field, desc), value in zip(order, self.after, strict=True):
                if value is not None:
                    lookup = f"{field}__{'lt' if desc else 'gt'}"
                    later |= prefix & (Q(**{lookup: value}) | Q(**{f"{field}__isnull": True}))
                prefix &= Q(**{field: value})
            queryset = queryset.filter(later)
        ordering = [F(field).desc(nulls_last=True) if desc else F(field).asc(nulls_last=True) for field, desc in order]
        return self.result(list(queryset.order_by(*ordering)[: self.size + 1]), key, render)


def limit_reporting(member):
    minute = int(datetime.now(UTC).timestamp()) // 60
    for scope, key, limit in (("actor", member.member_id, 60), ("workspace", member.workspace_id, 240)):
        cache_key = f"reports:v1:{scope}:{key}:{minute}"
        cache.add(cache_key, 0, 120)
        if cache.incr(cache_key) > limit:
            raise ReportError(429, "rate_limited", "Too many reporting queries; retry shortly.")


@contextmanager
def query_budget(milliseconds=3000):
    try:
        with transaction.atomic():
            with connection.cursor() as cursor:
                cursor.execute("SELECT set_config('statement_timeout', %s, true)", [str(milliseconds)])
            yield
    except OperationalError as exc:
        if getattr(exc.__cause__, "sqlstate", None) == "57014":
            raise ReportError(503, "query_timeout", "Query timed out; narrow the filters and retry.") from exc
        raise
