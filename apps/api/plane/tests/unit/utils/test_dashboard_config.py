# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from datetime import date
from uuid import uuid4

import pytest
from rest_framework.exceptions import ValidationError

from plane.utils.dashboard_config import date_buckets, grid_items, intersect_filters, pack_grid, widget_config
from plane.utils.reporting import ReportError

pytestmark = pytest.mark.unit


def test_grid_is_deterministic_and_reflows_after_delete():
    ids = [str(uuid4()) for _ in range(3)]
    positions = [
        {"widget_id": pk, "col_span": col, "row_span": row}
        for pk, col, row in zip(ids, [6, 6, 12], [1, 3, 2], strict=True)
    ]
    parsed = grid_items({"items": positions}, ids)
    assert [(row["order"], row["x"], row["y"]) for row in pack_grid(parsed)["items"]] == [
        (0, 0, 0),
        (1, 6, 0),
        (2, 0, 3),
    ]
    assert pack_grid(parsed[1:])["items"][-1]["y"] == 3
    assert pack_grid(parsed[2:])["items"][-1]["y"] == 0
    with pytest.raises(ValidationError):
        grid_items({"items": [positions[0], positions[0], positions[2]]}, ids)
    with pytest.raises(ValidationError):
        grid_items({"items": [positions[0] | {"x": 99}, *positions[1:]]}, ids)


@pytest.mark.parametrize(
    ("kind", "raw"),
    [
        ("line", {"group_by": "priority", "interval": "day"}),
        ("line", {"group_by": "created_date", "limit": 4}),
        ("bar", {"group_by": "state__group"}),
        ("counter", {"metric": "estimate"}),
        ("pie", {"group_by": "project", "limit": 21}),
        ("stats", {"limit": True}),
        ("2d_table", {"rows_by": "project", "columns_by": "project"}),
        ("work_item_table", {"columns": ["description_html"]}),
    ],
)
def test_widget_type_schema_rejects_unknown_or_invalid_fields(kind, raw):
    with pytest.raises(ValidationError):
        widget_config(kind, raw)


def test_widget_defaults_and_column_dedup():
    assert widget_config("counter", {}) == {"metric": "issue_count"}
    assert widget_config("line", {"group_by": "created_date"}) == {
        "metric": "issue_count",
        "group_by": "created_date",
        "interval": "day",
    }
    assert widget_config("work_item_table", {"columns": ["state", "state", "priority"]}) == {
        "columns": ["state", "priority"],
        "page_size": 10,
    }


def test_filters_intersect_per_axis_and_preserve_conflict():
    sources = [str(uuid4()) for _ in range(2)]
    a, b = str(uuid4()), str(uuid4())
    filters, empty = intersect_filters(
        sources,
        {"assignee_ids": [a, b], "date_from": "2026-11-01"},
        {"assignee_ids": [a], "project_ids": [sources[1]], "date_from": "2026-11-04"},
        {"assignee_ids": [b], "date_to": "2026-11-15"},
    )
    assert empty and filters == {
        "assignee_ids": [],
        "project_ids": sources[1:],
        "date_from": date(2026, 11, 4),
        "date_to": date(2026, 11, 15),
    }
    with pytest.raises(ReportError) as exc:
        intersect_filters(sources, {"project_ids": [str(uuid4())]})
    assert exc.value.detail["code"] == "filter_project_outside_source"


def test_date_buckets_align_weeks_and_months_and_cap_size():
    assert date_buckets(date(2026, 11, 26), date(2026, 12, 1), "week") == [date(2026, 11, 23), date(2026, 11, 30)]
    assert date_buckets(date(2026, 11, 26), date(2027, 1, 1), "month") == [
        date(2026, 11, 1),
        date(2026, 12, 1),
        date(2027, 1, 1),
    ]
    assert len(date_buckets(date(2024, 1, 1), date(2024, 12, 31), "day")) == 366
    with pytest.raises(ReportError) as exc:
        date_buckets(date(2024, 1, 1), date(2025, 1, 1), "day")
    assert exc.value.detail["code"] == "query_too_large"
