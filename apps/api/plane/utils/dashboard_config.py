# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from datetime import date, timedelta

from plane.db.models import DashboardShareRole, DashboardVisibility, DashboardWidgetType
from plane.utils.reporting import (
    AXES,
    ISSUE_FIELDS,
    ISSUE_LISTS,
    ReportError,
    choice,
    identifier,
    invalid,
    issue_filters,
    params_object,
)

MAX_BOARDS = 50
MAX_WIDGETS = 20
MAX_SHARES = 50
BOARD_FIELDS = {"name", "description", "project_ids", "filters", "visibility"}
METRICS = ("issue_count", "completed_count", "started_count", "open_count")
ITEM_COLUMNS = ("project", "state", "state_group", "priority", "assignees", "created_at", "target_date")


def text_value(value, field, maximum, *, trim=True, minimum=1):
    if isinstance(value, str):
        value = value.strip() if trim else value
        if minimum <= len(value) <= maximum and "\x00" not in value:
            return value
    invalid(field, f"Expected {minimum}–{maximum} characters.")


def int_value(value, field, minimum, maximum):
    if type(value) is not int or not minimum <= value <= maximum:
        invalid(field, f"Expected an integer between {minimum} and {maximum}.")
    return value


def ordered_ids(value, field, maximum):
    if not isinstance(value, list) or not 1 <= len(value) <= maximum:
        invalid(field, f"Expected 1–{maximum} UUIDs.")
    return list(dict.fromkeys(identifier(item, field) for item in value))


def normalized_filters(value):
    parsed = issue_filters(params_object(value, ISSUE_FIELDS), query=False)
    return {key: val.isoformat() if isinstance(val, date) else val for key, val in parsed.items()}


def assert_filter_sources(filters, sources):
    if not set(filters.get("project_ids", ())).issubset(sources):
        raise ReportError(400, "filter_project_outside_source", "Filters must use the dashboard's data sources.")


def board_input(raw, *, partial=False):
    data = params_object(raw, BOARD_FIELDS)
    parsed = {}
    if "name" in data or not partial:
        parsed["name"] = text_value(data.get("name"), "name", 120)
    if "project_ids" in data or not partial:
        parsed["project_ids"] = ordered_ids(data.get("project_ids"), "project_ids", 50)
    if "description" in data:
        parsed["description"] = text_value(data["description"], "description", 2000, trim=False, minimum=0)
    if "visibility" in data:
        parsed["visibility"] = choice(data["visibility"], DashboardVisibility.values, "visibility")
    if "filters" in data:
        parsed["filters"] = normalized_filters(data["filters"])
    return parsed


def widget_config(kind, raw):
    fields = {
        "bar": {"group_by", "metric", "limit"},
        "line": {"group_by", "interval", "metric", "limit"},
        "pie": {"group_by", "metric", "variant", "limit"},
        "counter": {"metric"},
        "stats": {"group_by", "metric", "limit"},
        "2d_table": {"rows_by", "columns_by", "metric", "row_limit", "column_limit"},
        "work_item_table": {"columns", "page_size"},
    }[kind]
    raw = params_object(raw, fields)
    if kind == DashboardWidgetType.ITEMS:
        columns = raw.get("columns", ["state", "priority"])
        if not isinstance(columns, list) or len(columns) > len(ITEM_COLUMNS):
            invalid("columns", "Expected a list of supported columns.")
        return {
            "columns": list(dict.fromkeys(choice(col, ITEM_COLUMNS, "columns") for col in columns)),
            "page_size": int_value(raw.get("page_size", 10), "page_size", 1, 50),
        }
    config = {"metric": choice(raw.get("metric", "issue_count"), METRICS, "metric")}
    if kind == DashboardWidgetType.COUNTER:
        return config
    if kind == DashboardWidgetType.MATRIX:
        rows = choice(raw.get("rows_by"), AXES, "rows_by")
        columns = choice(raw.get("columns_by"), AXES, "columns_by")
        if rows == columns:
            invalid("columns_by", "Column and row axes must differ.")
        return config | {
            "rows_by": rows,
            "columns_by": columns,
            "row_limit": int_value(raw.get("row_limit", 10), "row_limit", 1, 20),
            "column_limit": int_value(raw.get("column_limit", 10), "column_limit", 1, 20),
        }
    extended_axes = (*AXES, "created_date") if kind == DashboardWidgetType.LINE else AXES
    config["group_by"] = choice(
        raw.get("group_by", "state_group" if kind == DashboardWidgetType.STATS else None), extended_axes, "group_by"
    )
    if config["group_by"] == "created_date":
        if "limit" in raw:
            invalid("limit", "Time series have a date bucket limit instead.")
        return config | {"interval": choice(raw.get("interval", "day"), ("day", "week", "month"), "interval")}
    if "interval" in raw:
        invalid("interval", "Intervals require the created_date axis.")
    compact = kind in (DashboardWidgetType.STATS, DashboardWidgetType.PIE)
    config["limit"] = int_value(raw.get("limit", 10 if compact else 20), "limit", 1, 20 if compact else 50)
    if kind == DashboardWidgetType.PIE:
        config["variant"] = choice(raw.get("variant", "pie"), ("pie", "donut"), "variant")
    return config


def widget_input(raw, *, existing_type=None):
    data = params_object(raw, {"title", "config", "filters"} | ({"type"} if existing_type is None else set()))
    result = {}
    kind = existing_type
    if kind is None:
        kind = result["type"] = choice(data.get("type"), DashboardWidgetType.values, "type")
    if "title" in data or existing_type is None:
        result["title"] = text_value(data.get("title"), "title", 120)
    if "config" in data or existing_type is None:
        result["config"] = widget_config(kind, data.get("config"))
    if "filters" in data:
        result["filters"] = normalized_filters(data["filters"])
    return result


def share_input(raw):
    data = params_object(raw, {"shares"})
    entries = data.get("shares")
    if not isinstance(entries, list) or len(entries) > MAX_SHARES:
        invalid("shares", f"Expected at most {MAX_SHARES} shares.")
    shares = {}
    for entry in entries:
        entry = params_object(entry, {"user_id", "role"})
        user_id = identifier(entry.get("user_id"), "user_id")
        role = choice(entry.get("role"), DashboardShareRole.values, "role")
        if user_id in shares and shares[user_id] != role:
            invalid("shares", "A recipient must have only one role.")
        shares[user_id] = role
    return shares


def grid_items(raw, widget_ids):
    data = params_object(raw, {"items"})
    rows = data.get("items")
    if not isinstance(rows, list) or len(rows) != len(widget_ids):
        invalid("items", "Provide all current widgets exactly once.")
    items = []
    for row in rows:
        row = params_object(row, {"widget_id", "col_span", "row_span"})
        cols = int_value(row.get("col_span"), "col_span", 4, 12)
        if cols not in (4, 6, 12):
            invalid("col_span", "Width must be 4, 6, or 12.")
        items.append(
            {
                "widget_id": identifier(row.get("widget_id"), "widget_id"),
                "col_span": cols,
                "row_span": int_value(row.get("row_span"), "row_span", 1, 3),
            }
        )
    if {row["widget_id"] for row in items} != set(widget_ids):
        invalid("items", "Provide all current widgets exactly once.")
    return items


def pack_grid(items):
    x = y = height = 0
    layout = []
    for order, item in enumerate(items):
        width, item_height = item["col_span"], item["row_span"]
        if x + width > 12:
            x, y, height = 0, y + height, 0
        layout.append(
            {"widget_id": item["widget_id"], "col_span": width, "row_span": item_height, "order": order, "x": x, "y": y}
        )
        x += width
        height = max(height, item_height)
    return {"version": 1, "columns": 12, "items": layout}


def intersect_filters(source_ids, *layers):
    combined = {"project_ids": sorted(source_ids)}
    empty = False
    for encoded in layers:
        assert_filter_sources(encoded, source_ids)
        filters = issue_filters(encoded, query=False)
        for key, value in filters.items():
            if key not in combined:
                combined[key] = value
            elif key in ISSUE_LISTS:
                combined[key] = sorted(set(combined[key]) & set(value))
                empty = empty or not combined[key]
            elif key == "date_from":
                combined[key] = max(combined[key], value)
            else:
                combined[key] = min(combined[key], value)
    if "date_from" in combined and "date_to" in combined and combined["date_from"] > combined["date_to"]:
        empty = True
    return combined, empty


def date_buckets(start, end, interval):
    if not start or not end:
        invalid("filters", "Time series require both date bounds.")
    if start > end:
        return []
    if interval == "week":
        start -= timedelta(days=start.weekday())
    elif interval == "month":
        start = start.replace(day=1)
    keys = []
    while start <= end:
        keys.append(start)
        if len(keys) > 366:
            raise ReportError(400, "query_too_large", "Select at most 366 time buckets.")
        try:
            if interval == "month":
                year, month = divmod(start.month, 12)
                start = date(start.year + year, month + 1, 1)
            else:
                start += timedelta(days=7 if interval == "week" else 1)
        except (OverflowError, ValueError):
            break  # Last representable bucket has no successor.
    return keys
