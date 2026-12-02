# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import csv
import io
import json
from datetime import UTC, date, datetime
from unittest.mock import patch
from uuid import uuid4
from zipfile import ZipFile

import pytest
from openpyxl import load_workbook

from plane.bgtasks.export_task import issue_export_task
from plane.db.models import (
    Cycle,
    CycleIssue,
    ExporterHistory,
    Issue,
    IssueAssignee,
    IssueComment,
    IssueProperty,
    IssuePropertyValue,
    IssueRelation,
    IssueTimeLog,
    Module,
    ModuleIssue,
    Project,
    ProjectMember,
    User,
    WorkspaceMember,
)
from plane.utils.report_exports import storage_key

pytestmark = [pytest.mark.contract, pytest.mark.django_db]


def project(workspace, owner, identifier, role=20):
    row = Project.objects.create(
        workspace=workspace, name=identifier, identifier=identifier, is_time_tracking_enabled=True
    )
    if role:
        ProjectMember.objects.create(project=row, member=owner, role=role)
    return row


def item(project, title, actor=None, **kwargs):
    row = Issue(project=project, name=title, **kwargs)
    row.save(created_by_id=actor.pk if actor else None)
    return row


def log(issue, actor, minutes, day, description=""):
    row = IssueTimeLog(
        issue=issue,
        project=issue.project,
        duration_minutes=minutes,
        date=date.fromisoformat(day),
        description=description,
    )
    row.save(created_by_id=actor.pk if actor else None)
    return row


def other_user(workspace):
    user = User.objects.create(email=f"report-{uuid4()}@example.invalid", username=f"report-{uuid4()}")
    WorkspaceMember.objects.create(workspace=workspace, member=user, role=15)
    return user


def url(workspace):
    return f"/api/workspaces/{workspace.slug}"


def download_route(workspace, job):
    prefix = "export-issues" if job.type == "issue_exports" else "issue-time-logs/exports"
    return f"{url(workspace)}/{prefix}/{job.pk}/download/"


def execute(export_id):
    objects = {}

    def upload(artifact, key):
        objects[key] = artifact.read()

    with patch("plane.bgtasks.export_task.upload_to_s3", side_effect=upload):
        issue_export_task(export_id)
        issue_export_task(export_id)  # Duplicate message cannot republish.
    job = ExporterHistory.objects.get(pk=export_id)
    assert job.status == "completed", job.reason
    assert set(objects) == {storage_key(job)}
    assert not job.url
    return job, objects[job.key]


def test_axes_cross_product_drill_and_keyset(session_client, workspace, create_user):
    p = project(workspace, create_user, "VIEW")
    hidden = project(workspace, create_user, "HIDDEN", role=5)
    second = other_user(workspace)
    a, b, unassigned = item(p, "a"), item(p, "b", archived_at=date(2026, 11, 1)), item(p, "unassigned")
    item(hidden, "not permitted")
    item(p, "draft", is_draft=True)
    cycle = Cycle.objects.create(project=p, name="Cycle", owned_by=create_user)
    for issue in (a, b):
        CycleIssue.objects.create(project=p, issue=issue, cycle=cycle)
    mods = [Module.objects.create(project=p, name=label) for label in ("Module 1", "Module 2")]
    for issue, assignees, modules in ((a, (create_user, second), mods), (b, (create_user,), mods[:1])):
        for user in assignees:
            IssueAssignee.objects.create(project=p, issue=issue, assignee=user)
        for module in modules:
            ModuleIssue.objects.create(project=p, issue=issue, module=module)
    # A corrupt cross-project through row must not turn a hidden label into a bucket.
    foreign_module = Module.objects.create(project=hidden, name="private module")
    ModuleIssue.objects.create(project=p, issue=unassigned, module=foreign_module)
    breakdown, drill = (f"{url(workspace)}/m2-reports/{endpoint}/" for endpoint in ("breakdown", "work-items"))
    params = {"group_by": "assignee", "group_by2": "module", "per_page": "1"}
    first = session_client.get(breakdown, params)
    assert first.status_code == 200, first.json()
    result = first.json()
    assert result["total_count"] == 3
    assert result["results"][0]["count"] == 2
    assert result["results"][0]["bucket"]["key"] == str(create_user.pk)
    assert result["results"][0]["bucket2"] == {"key": str(mods[0].pk), "label": "Module 1"}
    seen = list(result["results"])
    cursor = result["next_cursor"]
    assert session_client.get(breakdown, params | {"group_by2": "cycle", "cursor": cursor}).status_code == 400
    while cursor:
        result = session_client.get(breakdown, params | {"cursor": cursor}).json()
        seen += result["results"]
        cursor = result["next_cursor"]
    assert len(seen) == 5  # 2x2 plus the unassigned cell
    for axis in ("project", "cycle", "state", "state_group", "priority", "type"):
        grouped = session_client.get(breakdown, {"group_by": axis})
        assert grouped.status_code == 200, grouped.json()
        assert grouped.json()["total_count"] == 3
    assert seen[-1]["bucket2"]["key"] is None
    assert sum(record["count"] for record in seen) == 6
    selected = session_client.get(
        breakdown, params | {"assignee_ids": str(second.pk), "cycle_ids": str(cycle.pk)}
    ).json()
    assert selected["total_count"] == 1
    assert selected["results"][0]["bucket"]["key"] == str(second.pk)
    args = params | {"bucket": str(create_user.pk), "bucket2": str(mods[0].pk)}
    items = session_client.get(drill, args).json()
    second_page = session_client.get(drill, args | {"cursor": items["next_cursor"]}).json()
    assert {entry["name"] for entry in items["results"] + second_page["results"]} == {"a", "b"}
    assert session_client.get(drill, args | {"project_ids": str(hidden.pk)}).status_code == 404
    empty = session_client.get(drill, {"group_by": "module", "bucket": "__none__"}).json()
    assert [row["name"] for row in empty["results"]] == ["unassigned"]


def test_worklogs_summary_history_and_issue_membership(session_client, workspace, create_user):
    p = project(workspace, create_user, "LOG")
    hidden = project(workspace, create_user, "HIDDEN", role=None)
    peer = other_user(workspace)
    saved = item(p, "old item")
    hidden_issue = item(hidden, "secret")
    entry = log(saved, create_user, 60, "2026-11-01")
    log(saved, peer, 25, "2026-11-30")
    log(saved, None, 35, "2026-11-30")
    log(saved, create_user, 500, "2026-12-01")
    log(item(p, "draft", is_draft=True), create_user, 500, "2026-11-30")
    log(hidden_issue, create_user, 500, "2026-11-30")
    Project.objects.filter(pk=p.pk).update(is_time_tracking_enabled=False)
    base = f"{url(workspace)}/projects/{p.pk}/issue-time-logs/"
    params = {
        "date_from": "2026-11-01",
        "date_to": "2026-11-30",
        "member_ids": f"{create_user.pk},{peer.pk}",
        "per_page": "1",
    }
    page = session_client.get(base, params).json()
    next_page = session_client.get(base, params | {"cursor": page["next_cursor"]}).json()
    assert next_page["results"][0]["id"] == str(entry.pk)
    summary = session_client.get(f"{url(workspace)}/issue-time-logs/summary/", params | {"group_by": "member"}).json()
    assert summary["total_minutes"] == 85
    assert summary["total_entries"] == 2
    assert summary["buckets"]["next_cursor"]
    remaining = session_client.get(
        f"{url(workspace)}/issue-time-logs/summary/",
        params | {"group_by": "member", "cursor": summary["buckets"]["next_cursor"]},
    ).json()
    assert remaining["total_minutes"] == 85
    assert len(remaining["buckets"]["results"]) == 1
    assert remaining["buckets"]["next_cursor"] is None
    all_members = session_client.get(f"{base}summary/", {"date_to": "2026-11-30"}).json()
    assert all_members["total_minutes"] == 120
    assert all_members["buckets"]["results"][-1]["bucket"] == {"key": None, "label": None}
    issue_url = f"{url(workspace)}/projects/{p.pk}/work-items/{saved.pk}/issue-time-logs/"
    assert session_client.get(issue_url).status_code == 403
    Project.objects.filter(pk=p.pk).update(is_time_tracking_enabled=True)
    assert session_client.patch(f"{issue_url}{entry.pk}/", {"duration_minutes": 90}, format="json").status_code == 200
    WorkspaceMember.objects.filter(workspace=workspace, member=create_user).update(is_active=False)
    assert session_client.get(issue_url).status_code == 403


def test_issue_export_filters_nested_visibility_and_revocation(
    session_client, workspace, create_user, django_capture_on_commit_callbacks
):
    p = project(workspace, create_user, "EXPORT")
    hidden = project(workspace, create_user, "HIDE", role=None)
    private = item(hidden, "private")
    peer = other_user(workspace)
    target = item(p, "include", create_user, priority="high", parent=private)
    excluded = item(p, "exclude", create_user, priority="high")
    item(p, "draft", create_user, priority="high", is_draft=True)
    IssueAssignee.objects.create(project=p, assignee=peer, issue=excluded)
    IssueRelation.objects.create(project=p, issue=target, related_issue=private)
    IssueComment.objects.create(project=hidden, issue=target, comment_html="private comment")
    IssueComment.objects.create(project=p, issue=target, comment_html="allowed comment")
    prop = IssueProperty.objects.create(project=p, name="Custom", property_type="text", is_active=True)
    IssuePropertyValue.objects.create(issue=target, issue_property=prop, value="expected")
    Issue.objects.filter(pk__in=[target.pk, excluded.pk]).update(created_at=datetime(2026, 11, 30, 23, 0, tzinfo=UTC))
    route = f"{url(workspace)}/export-issues/"
    rich = {
        "and": [
            {"or": [{"priority": "high"}, {"project_id": str(hidden.pk)}]},
            {"not": {"assignee_id": str(peer.pk)}},
            {"created_at__range": "2026-11-01,2026-11-30"},
        ]
    }
    with patch("plane.app.views.exporter.base.issue_export_task.delay") as publish:
        with django_capture_on_commit_callbacks(execute=True):
            response = session_client.post(
                route, {"provider": "json", "project": [str(p.pk)], "rich_filters": rich}, format="json"
            )
    assert response.status_code == 200, response.json()
    export_id = response.json()["export_id"]
    publish.assert_called_once_with(export_id)
    job, content = execute(export_id)
    assert job.rich_filters["and"][2]["created_at__range"] == ["2026-11-01", "2026-11-30"]
    with ZipFile(io.BytesIO(content)) as artifact:
        rows = json.loads(artifact.read(artifact.namelist()[0]))
    assert [row["name"] for row in rows] == ["include"]
    assert rows[0]["parent"] == "" and rows[0]["relations"] == []
    assert [entry["comment"] for entry in rows[0]["comments"]] == ["allowed comment"]
    assert rows[0]["Custom"] == "expected"
    assert job.download_scope[str(p.pk)]["issues"] == [str(target.pk)]
    history = session_client.get(f"{route}?per_page=10&cursor=10:0:0").json()
    path = download_route(workspace, job)
    assert history["results"][0]["url"].endswith(path)
    assert "rich_filters" not in history["results"][0]
    with patch("plane.app.views.exporter.base.storage_client") as client:
        client.return_value.get_object.return_value = {"Body": io.BytesIO(content), "ContentLength": len(content)}
        response = session_client.get(path)
        assert response.status_code == 200
        assert response["Cache-Control"] == "private, no-store"
        assert b"".join(response.streaming_content) == content
        Issue.objects.filter(pk=target.pk).update(is_draft=True)
        assert session_client.get(path).status_code == 404
        assert client.return_value.get_object.call_count == 1
    assert (
        session_client.post(route, {"provider": "json", "project": [str(hidden.pk)]}, format="json").status_code == 404
    )


@pytest.mark.parametrize(
    "rich",
    [
        None,
        [],
        {"and": []},
        {"or": [{}, {"priority": "high"}]},
        {"not": {"is_draft": False}},
        {"created_at__range": ["2026-11-01"]},
        {"priority__in": ["invalid"]},
    ],
)
def test_rich_filter_rejects_invalid_plan_without_queueing(session_client, workspace, rich):
    response = session_client.post(
        f"{url(workspace)}/export-issues/", {"provider": "csv", "rich_filters": rich}, format="json"
    )
    assert response.status_code == 400
    assert not ExporterHistory.objects.filter(workspace=workspace).exists()


@pytest.mark.parametrize("provider", ["csv", "xlsx"])
def test_worklog_export_localized_cells_and_current_memberships(session_client, workspace, create_user, provider):
    p = project(workspace, create_user, "LOG")
    issue = item(p, "记录")
    entry = log(issue, create_user, 45, "2026-11-30", "\ufeff＝1+1")
    log(issue, create_user, 90, "2026-12-01")
    route = f"{url(workspace)}/issue-time-logs/exports/"
    response = session_client.post(
        route,
        {"provider": provider, "locale": "zh-CN", "project_ids": [str(p.pk)], "date_to": "2026-11-30"},
        format="json",
    )
    assert response.status_code == 202, response.json()
    job, content = execute(response.json()["export_id"])
    with ZipFile(io.BytesIO(content)) as zip_file:
        raw = zip_file.read(zip_file.namelist()[0])
    if provider == "xlsx":
        workbook = load_workbook(io.BytesIO(raw), read_only=True)
        assert workbook.sheetnames == ["工时记录"]
        header, row = list(workbook.active.rows)
        assert header[0].value == "项目"
        assert row[4].is_date and row[5].value == 45 and row[6].data_type == "s"
        workbook.close()
    else:
        assert raw.startswith(b"\xef\xbb\xbf")
        header, row = list(csv.reader(io.StringIO(raw.decode("utf-8-sig"))))
        assert header[0] == "项目"
        assert row[4:6] == ["2026-11-30", "45"] and row[6].startswith("'")
    history = session_client.get(route, {"project_id": str(p.pk)}).json()
    assert [row["id"] for row in history["results"]] == [str(job.pk)]
    assert job.download_scope[str(p.pk)]["logs"] == [str(entry.pk)]
    IssueTimeLog.objects.filter(pk=entry.pk).delete()
    assert session_client.get(download_route(workspace, job)).status_code == 404


def test_queued_job_fails_closed_if_project_access_is_withdrawn(session_client, workspace, create_user):
    p = project(workspace, create_user, "REVOKE")
    item(p, "Do not publish")
    route = f"{url(workspace)}/export-issues/"
    queued = session_client.post(route, {"provider": "csv", "project": [str(p.pk)]}, format="json")
    job = ExporterHistory.objects.get(pk=queued.json()["export_id"])
    assert session_client.get(download_route(workspace, job)).status_code == 409
    ProjectMember.objects.filter(project=p, member=create_user).update(is_active=False)
    with patch("plane.bgtasks.export_task.upload_to_s3") as upload:
        issue_export_task(str(job.pk))
    upload.assert_not_called()
    job.refresh_from_db()
    assert (job.status, job.reason, job.download_scope) == ("failed", "scope_changed", None)
    assert session_client.get(download_route(workspace, job)).status_code == 404
    history = session_client.get(f"{route}?per_page=10&cursor=10:0:0").json()["results"]
    assert history[0]["url"] is None and history[0]["project"] == []


def test_legacy_file_is_never_returned(session_client, workspace, create_user):
    legacy = ExporterHistory.objects.create(
        workspace=workspace,
        initiated_by=create_user,
        project=[],
        provider="csv",
        status="completed",
        url="https://s3.example.invalid/legacy",
        key="legacy",
    )
    with patch("plane.app.views.exporter.base.storage_client") as client:
        response = session_client.get(download_route(workspace, legacy))
    assert response.status_code == 410
    client.assert_not_called()
