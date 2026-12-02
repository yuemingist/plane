# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.db.models import Count, DateField
from django.db.models.functions import Cast, TruncDate, TruncMonth, TruncWeek
from django.utils import timezone

from plane.db.models import DashboardWidgetType
from plane.utils.dashboard_config import date_buckets, int_value, intersect_filters, normalized_filters
from plane.utils.reporting import (
    Keyset,
    apply_issue_filters,
    issue_base,
    params_object,
    time_bounds,
    with_issue_dimensions,
)
from plane.utils.reporting_groups import bounded_issue_count, bucket_resolver, grouped_rows, issue_page


def _candidates(member, filters, metric, tz):
    issues = apply_issue_filters(
        with_issue_dimensions(issue_base(member.workspace_id, filters["project_ids"])), filters
    )
    issues = issues.filter(**time_bounds(filters, "created_at", tz))
    if metric == "completed_count":
        issues = issues.filter(scoped_group="completed")
    elif metric == "started_count":
        issues = issues.filter(scoped_group="started")
    elif metric == "open_count":
        issues = issues.exclude(scoped_group__in=("completed", "cancelled"))
    return issues


def _points(member, axis, rows):
    bucket = bucket_resolver(member, axis, (row[1] for row in rows))
    return [{"bucket": bucket(key), "value": count} for count, key, _ in rows]


def _empty(kind, *, days=None):
    if kind == DashboardWidgetType.COUNTER:
        return {"value": 0}
    if kind == DashboardWidgetType.ITEMS:
        return {"results": [], "next_cursor": None}
    if kind == DashboardWidgetType.MATRIX:
        return {"rows": [], "columns": [], "cells": [], "total_value": 0, "truncated": False}
    if kind == DashboardWidgetType.STATS:
        return {"groups": [], "total_value": 0, "truncated": False}
    return _time_series(days or [], {}, 0)


def _time_series(days, counts, total):
    points = []
    for day in days:
        key = day.isoformat()
        points.append({"bucket": {"key": key, "label": key}, "value": counts.get(day, 0)})
    return {"points": points, "total_value": total, "truncated": False}


def _line_by_date(issues, days, interval, tz):
    total = bounded_issue_count(issues)
    if interval == "day":
        bucket = TruncDate("created_at", tzinfo=tz)
    else:
        truncate = TruncWeek if interval == "week" else TruncMonth
        bucket = Cast(truncate("created_at", tzinfo=tz), DateField())
    counts = dict(issues.values(day=bucket).annotate(value=Count("pk")).values_list("day", "value"))
    return _time_series(days, counts, total)


def _matrix(issues, member, config, filters):
    axes = [config["rows_by"], config["columns_by"]]
    row_limit, col_limit = config["row_limit"], config["column_limit"]
    total, rows = grouped_rows(issues, axes[:1], filters, limit=row_limit + 1)
    if not total:
        return _empty(DashboardWidgetType.MATRIX)
    _, columns = grouped_rows(issues, axes[1:], filters, limit=col_limit + 1)
    truncated = len(rows) > row_limit or len(columns) > col_limit
    rows, columns = rows[:row_limit], columns[:col_limit]
    clip = [{row[1] for row in points} for points in (rows, columns)]
    _, cells = grouped_rows(issues, axes, filters, limit=row_limit * col_limit, clip=clip)
    return {
        "rows": _points(member, axes[0], rows),
        "columns": _points(member, axes[1], columns),
        "cells": [{"row_key": row, "column_key": col, "value": value} for value, row, col in cells],
        "total_value": total,
        "truncated": truncated,
    }


def widget_data(request, member, board, widget, source_ids):
    kind, config = widget.type, widget.config
    params = params_object(
        request.data, {"filters", "per_page", "cursor"} if kind == DashboardWidgetType.ITEMS else {"filters"}
    )
    interactive = normalized_filters(params.get("filters", {}))
    filters, empty = intersect_filters(source_ids, board.filters, interactive, widget.filters)
    tz = timezone.get_current_timezone()
    days = None
    page = None
    if kind == DashboardWidgetType.LINE and config["group_by"] == "created_date":
        days = date_buckets(filters.get("date_from"), filters.get("date_to"), config["interval"])
    if kind == DashboardWidgetType.ITEMS:
        size = int_value(params.get("per_page", config["page_size"]), "per_page", 1, 50)
        page = Keyset(
            (params | {"per_page": str(size)}),
            [
                request.path,
                member.member_id,
                member.workspace_id,
                board.revision,
                interactive,
                filters,
                request.user.user_timezone,
            ],
        )
    if empty:
        return _empty(kind, days=days)

    issues = _candidates(member, filters, config.get("metric"), tz)
    if kind == DashboardWidgetType.ITEMS:
        bounded_issue_count(issues)
        return issue_page(issues, page)
    if kind == DashboardWidgetType.COUNTER:
        return {"value": bounded_issue_count(issues)}
    if days is not None:
        return _line_by_date(issues, days, config["interval"], tz)
    if kind == DashboardWidgetType.MATRIX:
        return _matrix(issues, member, config, filters)

    axis, limit = config["group_by"], config["limit"]
    total, rows = grouped_rows(issues, [axis], filters, limit=limit + 1)
    points = _points(member, axis, rows[:limit])
    data = {"total_value": total, "truncated": len(rows) > limit}
    if kind == DashboardWidgetType.STATS:
        for point in points:
            value = point["value"]
            point["share_bp"] = (value * 20000 + total) // (2 * total) if total else 0
        return data | {"groups": points}
    if kind == DashboardWidgetType.LINE:
        points.sort(key=lambda point: (point["bucket"]["key"] is None, point["bucket"]["key"] or ""))
    return data | {"points": points}
