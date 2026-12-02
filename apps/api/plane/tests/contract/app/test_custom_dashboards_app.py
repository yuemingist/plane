# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import UTC, date, datetime
from threading import Barrier
from unittest.mock import patch
from uuid import uuid4

import pytest
from django.db import close_old_connections, connection
from django.db.models.deletion import RestrictedError
from rest_framework.test import APIClient

from plane.db.models import (
    CustomDashboard,
    DashboardProject,
    DashboardShare,
    DashboardWidget,
    Issue,
    IssueAssignee,
    Module,
    ModuleIssue,
    Project,
    ProjectMember,
    State,
    User,
    Workspace,
    WorkspaceMember,
)
from plane.utils.reporting import query_budget

pytestmark = [pytest.mark.contract, pytest.mark.django_db]


@contextmanager
def captured_sql():
    statements = []

    def recording(execute, sql, params, many, context):
        statements.append(sql)
        return execute(sql, params, many, context)

    with connection.execute_wrapper(recording):
        yield statements


def root(workspace):
    return f"/api/workspaces/{workspace.slug}/custom-dashboards/"


def make_project(workspace, owner, name):
    project = Project.objects.create(workspace=workspace, name=name, identifier=name)
    ProjectMember.objects.create(project=project, member=owner, role=20)
    return project


def actor(workspace, projects=(), role=15):
    user = User.objects.create(email=f"dashboard-{uuid4()}@example.invalid", username=f"d-{uuid4()}")
    membership = WorkspaceMember.objects.create(workspace=workspace, member=user, role=role)
    for project in projects:
        ProjectMember.objects.create(project=project, member=user, role=role)
    client = APIClient()
    client.force_authenticate(user)
    return client, user, membership


def assert_status(response, expected=200):
    assert response.status_code == expected, (response.status_code, response.content)
    return response.json() if response.content else None


def create_board(client, workspace, projects, **params):
    response = client.post(
        root(workspace),
        {"name": "Dashboard", "project_ids": [str(project.pk) for project in projects]} | params,
        format="json",
    )
    board = assert_status(response, 201)
    assert response["ETag"] == '"1"'
    return f"{root(workspace)}{board['id']}/", board, response["ETag"]


def add_widget(client, board_url, etag, kind, config, **params):
    response = client.post(
        f"{board_url}widgets/",
        {"type": kind, "title": kind, "config": config} | params,
        format="json",
        HTTP_IF_MATCH=etag,
    )
    result = assert_status(response, 201)
    return f"{board_url}widgets/{result['widget']['id']}/", result, response["ETag"]


def query(client, widget_url, **params):
    return client.post(f"{widget_url}data/", params, format="json")


def fixture_items(project, state_group, priorities, days, *, archived=False):
    state = State.objects.create(project=project, name=f"State {state_group}", group=state_group)
    items = []
    for index, (priority, day) in enumerate(zip(priorities, days, strict=True)):
        issue = Issue.objects.create(
            project=project,
            name=f"{project.identifier}-{index}-{priority}",
            state=state,
            priority=priority,
            archived_at=date(2026, 12, 1) if archived else None,
        )
        Issue.objects.filter(pk=issue.pk).update(created_at=day)
        items.append(issue)
    return items


def test_crud_layout_revision_clone_and_widget_parent_binding(session_client, workspace, create_user):
    p = make_project(workspace, create_user, "A")
    b, board, etag = create_board(
        session_client, workspace, [p], name="  Quarterly  ", filters={"priorities": ["high"]}
    )
    assert board["name"] == "Quarterly" and board["my_access"] == "owner" and board["visibility"] == "private"
    assert board["layout"] == {"version": 1, "columns": 12, "items": []}
    assert session_client.patch(b, {"name": "Missing revision"}, format="json").status_code == 428
    assert session_client.patch(b, {"name": "Stale"}, format="json", HTTP_IF_MATCH='"0"').status_code == 409
    widgets = []
    for _ in range(3):
        widget_url, result, etag = add_widget(session_client, b, etag, "counter", {})
        widgets.append((widget_url, result["widget"]["id"]))
    assert [(w["x"], w["y"]) for w in result["layout"]["items"]] == [(0, 0), (6, 0), (0, 1)]
    items = [dict(widget_id=widgets[i][1], col_span=x, row_span=y) for i, x, y in [(2, 12, 2), (0, 4, 3), (1, 6, 1)]]
    layout_response = session_client.put(f"{b}layout/", {"items": items}, format="json", HTTP_IF_MATCH=etag)
    layout = assert_status(layout_response)["layout"]["items"]
    assert [(w["order"], w["x"], w["y"]) for w in layout] == [(0, 0, 0), (1, 0, 2), (2, 4, 2)]
    assert session_client.delete(widgets[2][0], HTTP_IF_MATCH=etag).status_code == 409
    deletion = session_client.delete(widgets[2][0], HTTP_IF_MATCH=layout_response["ETag"])
    assert_status(deletion, 204)
    reloaded = assert_status(session_client.get(b))
    assert [(w["widget_id"], w["x"], w["y"]) for w in reloaded["layout"]["items"]] == [
        (widgets[0][1], 0, 0),
        (widgets[1][1], 4, 0),
    ]
    clone = session_client.post(f"{b}clone/", {}, format="json")
    duplicate = assert_status(clone, 201)
    assert duplicate["visibility"] == "private" and duplicate["revision"] == 1 and clone["ETag"] == '"1"'
    assert duplicate["name"] == "Quarterly (copy)" and duplicate["filters"] == board["filters"]
    original_ids = {wid for _, wid in widgets}
    assert {w["id"] for w in duplicate["widgets"]} == {w["widget_id"] for w in duplicate["layout"]["items"]}
    assert original_ids.isdisjoint(w["id"] for w in duplicate["widgets"])
    clone_url = f"{root(workspace)}{duplicate['id']}/"
    invalid = f"{clone_url}widgets/{widgets[0][1]}/"
    assert query(session_client, invalid).status_code == 404
    assert (
        session_client.patch(invalid, {"title": "Wrong parent"}, format="json", HTTP_IF_MATCH='"1"').status_code == 404
    )
    assert session_client.delete(invalid, HTTP_IF_MATCH='"1"').status_code == 404
    assert session_client.get(f"{clone_url}shares/").json()["shares"] == []
    cards = assert_status(session_client.get(root(workspace), {"scope": "private", "q": "quarterly", "per_page": 1}))
    assert len(cards["results"]) == 1 and "layout" not in cards["results"][0]
    assert (
        len(
            assert_status(
                session_client.get(
                    root(workspace),
                    {"scope": "private", "q": "quarterly", "per_page": 1, "cursor": cards["next_cursor"]},
                )
            )["results"]
        )
        == 1
    )
    assert session_client.delete(b, HTTP_IF_MATCH=deletion["ETag"]).status_code == 204
    assert session_client.get(b).status_code == 404
    assert not DashboardWidget.objects.filter(dashboard_id=board["id"]).exists()
    assert not DashboardProject.objects.filter(dashboard_id=board["id"]).exists()


def test_shares_use_all_sources_and_membership_transitions(session_client, workspace, create_user):
    one, two = [make_project(workspace, create_user, name) for name in ("A", "B")]
    viewer, viewer_user, viewer_member = actor(workspace, (one, two))
    editor, editor_user, editor_member = actor(workspace, (one, two))
    limited, limited_user, _ = actor(workspace, (one,))
    guest, guest_user, _ = actor(workspace, (one, two), 5)
    admin, _, _ = actor(workspace, (), 20)
    b, board, etag = create_board(session_client, workspace, [one, two])
    widget, _, etag = add_widget(session_client, b, etag, "counter", {})
    for client in (viewer, editor, limited, admin):
        assert client.get(b).status_code == 404
    assert guest.get(b).status_code == 403
    for user in (create_user, limited_user, guest_user):
        response = session_client.put(
            f"{b}shares/", {"shares": [{"user_id": str(user.pk), "role": "editor"}]}, format="json", HTTP_IF_MATCH=etag
        )
        assert assert_status(response, 400)["code"] == "invalid_share_target"
    valid = session_client.put(
        f"{b}shares/",
        {
            "shares": [
                {"user_id": str(user.pk), "role": role}
                for user, role in [(viewer_user, "viewer"), (editor_user, "editor")]
            ]
        },
        format="json",
        HTTP_IF_MATCH=etag,
    )
    assert_status(valid)
    assert assert_status(viewer.get(b))["my_access"] == "viewer"
    assert query(viewer, widget).status_code == 200
    assert assert_status(editor.get(b))["my_access"] == "editor"
    assert assert_status(editor.get(root(workspace), {"scope": "shared"}))["results"][0]["id"] == board["id"]
    assert not assert_status(editor.get(root(workspace), {"scope": "private"}))["results"]
    assert viewer.patch(b, {"name": "No"}, format="json", HTTP_IF_MATCH=valid["ETag"]).status_code == 403
    assert editor.get(f"{b}shares/").status_code == 403
    assert editor.post(f"{b}clone/", {}, format="json").status_code == 403
    assert editor.delete(b, HTTP_IF_MATCH=valid["ETag"]).status_code == 403
    assert (
        editor.patch(b, {"project_ids": [str(one.pk)]}, format="json", HTTP_IF_MATCH=valid["ETag"]).status_code == 403
    )
    renamed = editor.patch(b, {"description": "Edited"}, format="json", HTTP_IF_MATCH=valid["ETag"])
    assert assert_status(renamed)["description"] == "Edited"
    clone = assert_status(session_client.post(f"{b}clone/", {}, format="json"), 201)
    assert editor.get(f"{root(workspace)}{clone['id']}/").status_code == 404
    assert not DashboardShare.objects.filter(dashboard_id=clone["id"]).exists()

    project_membership = ProjectMember.objects.filter(project=two, member=editor_user)
    project_membership.update(role=5)
    assert query(editor, widget).status_code == 404
    project_membership.update(role=15)
    assert editor.get(b).status_code == 404  # old ACL cannot reappear
    assert not DashboardShare.objects.filter(workspace_membership=editor_member).exists()
    WorkspaceMember.objects.filter(pk=viewer_member.pk).update(is_active=False)
    assert viewer.get(b).status_code == 403
    WorkspaceMember.objects.filter(pk=viewer_member.pk).update(is_active=True)
    assert viewer.get(b).status_code == 404
    assert not DashboardShare.objects.filter(workspace_membership=viewer_member).exists()
    make_workspace = session_client.patch(b, {"visibility": "workspace"}, format="json", HTTP_IF_MATCH=renamed["ETag"])
    assert_status(make_workspace)
    assert assert_status(editor.get(b))["my_access"] == "viewer"
    reshared = session_client.put(
        f"{b}shares/",
        {"shares": [{"user_id": str(viewer_user.pk), "role": "editor"}]},
        format="json",
        HTTP_IF_MATCH=make_workspace["ETag"],
    )
    assert_status(reshared)
    member_url = f"/api/workspaces/{workspace.slug}/members/{viewer_member.pk}/"
    assert assert_status(session_client.patch(member_url, {"role": 5}, format="json"))["role"] == 5
    assert viewer.get(b).status_code == 403
    assert assert_status(session_client.patch(member_url, {"role": 15}, format="json"))["role"] == 15
    ProjectMember.objects.filter(member=viewer_user, project_id__in=[one.pk, two.pk]).update(role=15)
    assert assert_status(viewer.get(b))["my_access"] == "viewer"
    assert not DashboardShare.objects.filter(workspace_membership=viewer_member).exists()
    assert limited.get(b).status_code == 404 and admin.get(b).status_code == 404
    assert not assert_status(limited.get(root(workspace), {"q": "Dashboard"}))["results"]
    other = Workspace.objects.create(name="Other", slug="other-dashboard-scope", owner=create_user)
    WorkspaceMember.objects.create(workspace=other, member=create_user, role=20)
    assert session_client.get(f"{root(other)}{board['id']}/").status_code == 404
    other_project = make_project(other, create_user, "C")
    assert (
        session_client.post(
            root(workspace), {"name": "Wrong", "project_ids": [str(other_project.pk)]}, format="json"
        ).status_code
        == 404
    )
    with pytest.raises(RestrictedError):
        two.delete(soft=False)
    Project.objects.filter(pk=two.pk).update(archived_at=datetime.now(UTC))
    assert session_client.get(b).status_code == 404
    assert session_client.delete(b).status_code == 428
    assert session_client.delete(b, HTTP_IF_MATCH=reshared["ETag"]).status_code == 204


def test_widget_data_grouping_foreign_items_keyset_and_metric_variants(session_client, workspace, create_user):
    p, s, hidden = [make_project(workspace, create_user, name) for name in ("A", "B", "HIDDEN")]
    now = datetime(2026, 11, 10, 16, tzinfo=UTC)
    completed = fixture_items(p, "completed", ["high", "high"], [now, now], archived=True)
    started = fixture_items(s, "started", ["low"], [now])
    fixture_items(hidden, "completed", ["high"], [now])
    Issue.objects.create(project=p, name="Draft", is_draft=True)
    _, member, _ = actor(workspace, (p, s))
    for person in (member, create_user):
        IssueAssignee.objects.create(project=p, issue=completed[0], assignee=person)
    mods = [Module.objects.create(project=p, name=label) for label in ("A", "B")]
    for module in mods:
        ModuleIssue.objects.create(project=p, module=module, issue=completed[0])
    b, _, etag = create_board(session_client, workspace, [p, s])
    configs = {
        "bar": {"group_by": "assignee"},
        "line": {"group_by": "priority"},
        "pie": {"group_by": "project", "variant": "donut"},
        "counter": {"metric": "open_count"},
        "stats": {},
        "2d_table": {"rows_by": "state_group", "columns_by": "priority"},
        "work_item_table": {"page_size": 1},
    }
    endpoints = {}
    for kind, config in configs.items():
        w, _, etag = add_widget(session_client, b, etag, kind, config)
        endpoints[kind] = w
    data = {kind: assert_status(query(session_client, w))["data"] for kind, w in endpoints.items()}
    assert data["counter"] == {"value": 1}
    assert data["stats"]["groups"][0] == {
        "bucket": {"key": "completed", "label": "completed"},
        "value": 2,
        "share_bp": 6667,
    }
    assert data["line"]["points"] == [
        {"bucket": {"key": "high", "label": "high"}, "value": 2},
        {"bucket": {"key": "low", "label": "low"}, "value": 1},
    ]
    assert data["pie"]["points"][0] == {"bucket": {"key": str(p.pk), "label": p.name}, "value": 2}
    assert data["bar"]["total_value"] == 3 and sum(row["value"] for row in data["bar"]["points"]) == 4
    assert data["2d_table"]["cells"] == [
        {"row_key": "completed", "column_key": "high", "value": 2},
        {"row_key": "started", "column_key": "low", "value": 1},
    ]
    matrix, _, etag = add_widget(
        session_client,
        b,
        etag,
        "2d_table",
        {"rows_by": "assignee", "columns_by": "module", "row_limit": 2, "column_limit": 3},
    )
    matrix_data = assert_status(query(session_client, matrix))["data"]
    assert matrix_data["truncated"] and matrix_data["total_value"] == 3
    assert any(cell["row_key"] is None and cell["column_key"] is None for cell in matrix_data["cells"])
    table = endpoints["work_item_table"]
    with captured_sql() as small_page_query:
        cursor = assert_status(query(session_client, table))["data"]["next_cursor"]
    with captured_sql() as large_page_query:
        assert len(assert_status(query(session_client, table, per_page=50))["data"]["results"]) == 3
    assert small_page_query and len(small_page_query) == len(large_page_query)
    assert cursor
    page = assert_status(query(session_client, table, cursor=cursor))["data"]
    assert len(page["results"]) == 1
    assert query(session_client, table, cursor=cursor, filters={"priorities": ["low"]}).status_code == 400
    assert query(session_client, table, per_page=51).status_code == 400
    assert query(session_client, table, cursor=[]).status_code == 400
    assert (
        assert_status(query(session_client, table, filters={"project_ids": [str(hidden.pk)]}), 400)["code"]
        == "filter_project_outside_source"
    )
    assert assert_status(query(session_client, table, filters={"priorities": ["low"]}))["data"]["results"][0][
        "id"
    ] == str(started[0].pk)
    editor, _, _ = actor(workspace, (p, s))
    shared = session_client.patch(b, {"visibility": "workspace"}, format="json", HTTP_IF_MATCH=etag)
    assert_status(shared)
    assert query(session_client, table, cursor=cursor).status_code == 400  # revision changed
    current_cursor = assert_status(query(session_client, table))["data"]["next_cursor"]
    assert query(editor, table, cursor=current_cursor).status_code == 400  # actor changed


@pytest.mark.parametrize(
    ("interval", "expected"),
    [
        ("day", [("2026-11-29", 0), ("2026-11-30", 1), ("2026-12-01", 0)]),
        ("week", [("2026-11-23", 0), ("2026-11-30", 1)]),
        ("month", [("2026-11-01", 1), ("2026-12-01", 0)]),
    ],
)
def test_time_buckets_align_local_date_and_include_end_day(session_client, workspace, create_user, interval, expected):
    create_user.user_timezone = "America/Los_Angeles"
    create_user.save(update_fields=["user_timezone"])
    p = make_project(workspace, create_user, "TIME")
    fixture_items(
        p, "started", ["high", "low"], [datetime(2026, 12, 1, 7, 59, tzinfo=UTC), datetime(2026, 12, 2, 8, tzinfo=UTC)]
    )
    b, _, etag = create_board(session_client, workspace, [p], filters={"date_from": "2026-11-29"})
    w, _, _ = add_widget(
        session_client,
        b,
        etag,
        "line",
        {"group_by": "created_date", "interval": interval},
        filters={"priorities": ["high"]},
    )
    assert query(session_client, w).status_code == 400
    params = {"date_to": "2026-12-01"}
    data = assert_status(query(session_client, w, filters=params))["data"]
    assert [(point["bucket"]["key"], point["value"]) for point in data["points"]] == expected
    assert data["total_value"] == 1
    with captured_sql() as queries:
        zero = assert_status(query(session_client, w, filters=params | {"priorities": ["low"]}))["data"]
    assert zero["total_value"] == 0 and len(zero["points"]) == len(expected)
    assert queries and all('"issues"' not in sql for sql in queries)


def test_sources_validation_and_caps_post_query_rechecks(session_client, workspace, create_user):
    p, q = [make_project(workspace, create_user, name) for name in ("A", "B")]
    fixture_items(p, "started", ["high", "none"], [datetime.now(UTC)] * 2)
    b, board, etag = create_board(session_client, workspace, [p, q], filters={"project_ids": [str(p.pk)]})
    w, _, etag = add_widget(session_client, b, etag, "counter", {}, filters={"project_ids": [str(p.pk)]})
    bad_source_change = session_client.patch(
        b, {"project_ids": [str(q.pk)], "filters": {}}, format="json", HTTP_IF_MATCH=etag
    )
    assert assert_status(bad_source_change, 400)["code"] == "filter_project_outside_source"
    assert assert_status(query(session_client, w, filters={"project_ids": [str(q.pk)]}))["data"] == {"value": 0}
    with patch("plane.utils.reporting_groups.ISSUE_CAP", 1):
        assert assert_status(query(session_client, w), 400)["code"] == "query_too_large"
    for counters in ([61], [1, 241]):
        with patch("plane.utils.reporting.cache.incr", side_effect=counters):
            limited = query(session_client, w)
        assert assert_status(limited, 429)["code"] == "rate_limited" and limited["Retry-After"]

    def slow(*_):
        with connection.cursor() as cursor:
            cursor.execute("SELECT pg_sleep(0.1)")

    with (
        patch("plane.app.views.custom_dashboard.query_budget", lambda: query_budget(15)),
        patch("plane.app.views.custom_dashboard.widget_data", slow),
    ):
        assert assert_status(query(session_client, w), 503)["code"] == "query_timeout"
    assert query(session_client, w).status_code == 200

    def reconfigure(*_):
        CustomDashboard.objects.filter(pk=board["id"]).update(revision=20)
        return {"value": 2}

    with patch("plane.app.views.custom_dashboard.widget_data", reconfigure):
        assert assert_status(query(session_client, w), 409)["code"] == "revision_conflict"

    def revoke(*_):
        ProjectMember.objects.filter(project=q, member=create_user).update(is_active=False)
        return {"value": 2}

    with patch("plane.app.views.custom_dashboard.widget_data", revoke):
        assert assert_status(query(session_client, w), 404)["code"] == "scope_not_found"


@pytest.mark.django_db(transaction=True)
def test_concurrent_writers_only_one_matching_revision(session_client, workspace, create_user):
    p = make_project(workspace, create_user, "LOCK")
    b, _, etag = create_board(session_client, workspace, [p])
    ready = Barrier(2, timeout=5)

    def write(name):
        close_old_connections()
        try:
            client = APIClient()
            client.force_authenticate(create_user)
            ready.wait()
            return client.patch(b, {"name": name}, format="json", HTTP_IF_MATCH=etag).status_code
        finally:
            close_old_connections()

    with ThreadPoolExecutor(max_workers=2) as executor:
        assert sorted(executor.map(write, ("One", "Two"))) == [200, 409]
    assert assert_status(session_client.get(b))["revision"] == 2
