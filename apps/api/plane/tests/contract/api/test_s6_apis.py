# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Contract tests for S6 v1 APIs: Worklogs, M2 Reports, Analytics, Custom Dashboards, Exporters, Automations, Recurrence & Webhooks (isolated, zero external outbound HTTP)."""

from uuid import uuid4

import pytest
import requests
from rest_framework import status

from plane.db.models import APIToken, Issue, Label, Project, ProjectMember, State, User, WorkspaceMember

ADMIN, MEMBER, GUEST = 20, 15, 5
pytestmark = pytest.mark.contract


def _client(user):
    from rest_framework.test import APIClient

    token = APIToken.objects.create(user=user, label="s6-test")
    c = APIClient()
    c.credentials(HTTP_X_API_KEY=token.token)
    return c


def _setup(create_user, workspace, ident="S6A"):
    project = Project.objects.create(
        name=f"Proj-{ident}",
        identifier=ident,
        workspace=workspace,
        created_by=create_user,
        timezone="Asia/Shanghai",
    )
    WorkspaceMember.objects.get_or_create(workspace=workspace, member=create_user, defaults={"role": ADMIN})
    ProjectMember.objects.create(project=project, member=create_user, workspace=workspace, role=ADMIN, is_active=True)
    todo = State.objects.create(name="Todo", project=project, workspace=workspace, group="unstarted", default=True)
    done = State.objects.create(name="Done", project=project, workspace=workspace, group="completed")
    return project, todo, done


def test_s6_1_worklogs_reports_analytics_dashboards_and_exporters(db, create_user, workspace, monkeypatch):
    # Ensure zero accidental outbound network calls
    monkeypatch.setattr(requests, "request", lambda *a, **kw: (_ for _ in ()).throw(AssertionError("outbound HTTP forbidden")))
    monkeypatch.setattr(requests, "post", lambda *a, **kw: (_ for _ in ()).throw(AssertionError("outbound HTTP forbidden")))

    project, todo, done = _setup(create_user, workspace, "S61")
    uid = uuid4().hex[:6]
    guest = User.objects.create(email=f"g61-{uid}@plane.so", username=f"g61_{uid}")
    guest.set_password("pw")
    guest.save()
    WorkspaceMember.objects.create(workspace=workspace, member=guest, role=GUEST)
    ProjectMember.objects.create(project=project, member=guest, workspace=workspace, role=GUEST, is_active=True)

    c = _client(create_user)
    gc = _client(guest)
    wbase = f"/api/v1/workspaces/{workspace.slug}"
    pbase = f"{wbase}/projects/{project.id}"

    wi = c.post(f"{pbase}/work-items/", {"name": "S6 Worklog Task", "state": str(todo.id)}, format="json").data

    # Disabled toggle rejects time logging -> enable via project PATCH -> works cleanly
    assert c.post(f"{pbase}/work-items/{wi['id']}/issue-time-logs/", {"duration_minutes": 45, "date": "2026-12-17"}, format="json").status_code == status.HTTP_403_FORBIDDEN
    assert c.patch(f"{wbase}/projects/{project.id}/", {"is_time_tracking_enabled": True}, format="json").status_code == status.HTTP_200_OK
    assert gc.post(f"{pbase}/work-items/{wi['id']}/issue-time-logs/", {"duration_minutes": 15, "date": "2026-12-17"}, format="json").status_code == status.HTTP_403_FORBIDDEN

    tl = c.post(
        f"{pbase}/work-items/{wi['id']}/issue-time-logs/",
        {"duration_minutes": 90, "date": "2026-12-17", "description": "Dev work"},
        format="json",
    )
    assert tl.status_code == status.HTTP_201_CREATED
    assert c.get(f"{pbase}/work-items/{wi['id']}/issue-time-logs/summary/").data["total_minutes"] == 90
    assert c.get(f"{wbase}/issue-time-logs/summary/?date_from=2026-12-17&date_to=2026-12-17").data["total_minutes"] == 90

    # M2 Reports + Analytics
    assert c.get(f"{wbase}/m2-reports/summary/?project_ids={project.id}").status_code == status.HTTP_200_OK
    assert c.get(f"{wbase}/m2-reports/breakdown/?project_ids={project.id}&group_by=priority").status_code == status.HTTP_200_OK
    assert c.get(f"{wbase}/m2-reports/work-items/?project_ids={project.id}&group_by=priority&bucket=none").status_code == status.HTTP_200_OK
    assert c.get(f"{wbase}/default-analytics/").status_code == status.HTTP_200_OK
    assert c.get(f"{wbase}/project-stats/").status_code == status.HTTP_200_OK

    # Custom Dashboards CRUD + Widget + Data + Clone
    db_res = c.post(
        f"{wbase}/custom-dashboards/",
        {"name": "S6 Exec Board", "project_ids": [str(project.id)]},
        format="json",
    )
    assert db_res.status_code == status.HTTP_201_CREATED
    did = db_res.data["id"]
    w_res = c.post(
        f"{wbase}/custom-dashboards/{did}/widgets/",
        {"title": "KPI Card", "type": "counter", "config": {"metric": "issue_count"}},
        format="json",
        HTTP_IF_MATCH=f'"{db_res.data["revision"]}"',
    )
    assert w_res.status_code == status.HTTP_201_CREATED
    wid = w_res.data["widget"]["id"]
    assert c.post(f"{wbase}/custom-dashboards/{did}/widgets/{wid}/data/", {}, format="json").status_code == status.HTTP_200_OK
    assert c.post(f"{wbase}/custom-dashboards/{did}/clone/", {"name": "S6 Clone"}, format="json").status_code == status.HTTP_201_CREATED

    # Exporters (issues & worklogs CSV download)
    ex_i = c.post(f"{wbase}/export-issues/", {"provider": "csv", "project": [str(project.id)], "multiple": False}, format="json")
    assert ex_i.status_code in (status.HTTP_200_OK, status.HTTP_201_CREATED)
    ex_w = c.post(f"{wbase}/issue-time-logs/exports/", {"provider": "csv", "project_ids": [str(project.id)]}, format="json")
    assert ex_w.status_code in (status.HTTP_200_OK, status.HTTP_201_CREATED, status.HTTP_202_ACCEPTED)


def test_s6_2_automations_recurrence_and_isolated_webhooks(db, create_user, workspace, monkeypatch):
    monkeypatch.setattr(requests, "request", lambda *a, **kw: (_ for _ in ()).throw(AssertionError("outbound HTTP forbidden")))
    monkeypatch.setattr(requests, "post", lambda *a, **kw: (_ for _ in ()).throw(AssertionError("outbound HTTP forbidden")))

    project, todo, _ = _setup(create_user, workspace, "S62")
    label = Label.objects.create(name="AutoLabel", project=project, workspace=workspace, created_by=create_user)
    uid = uuid4().hex[:6]
    member = User.objects.create(email=f"m62-{uid}@plane.so", username=f"m62_{uid}")
    member.set_password("pw")
    member.save()
    WorkspaceMember.objects.create(workspace=workspace, member=member, role=MEMBER)
    ProjectMember.objects.create(project=project, member=member, workspace=workspace, role=MEMBER, is_active=True)

    c = _client(create_user)
    mc = _client(member)
    wbase = f"/api/v1/workspaces/{workspace.slug}"
    pbase = f"{wbase}/projects/{project.id}"

    # Automation rule CRUD & runs (Admin only)
    rule_payload = {
        "name": "Tag High Priority",
        "enabled": True,
        "trigger": {"type": "issue_created"},
        "condition": {"priority": "high"},
        "actions": [{"type": "add_label", "label_id": str(label.id)}],
    }
    assert mc.post(f"{pbase}/automations/", rule_payload, format="json").status_code == status.HTTP_403_FORBIDDEN
    rule = c.post(f"{pbase}/automations/", rule_payload, format="json")
    assert rule.status_code == status.HTTP_201_CREATED
    rid = rule.data["id"]
    assert len(c.get(f"{pbase}/automations/").data) == 1
    assert c.get(f"{pbase}/automations/{rid}/runs/").status_code == status.HTTP_200_OK

    # Recurring work item config (no Beat needed)
    wi = c.post(f"{pbase}/work-items/", {"name": "Weekly Review", "state": str(todo.id)}, format="json").data
    rec = c.put(
        f"{pbase}/work-items/{wi['id']}/recurrence/",
        {"enabled": True, "frequency": "weekly", "interval": 1, "weekly_by_days": [0]},
        format="json",
    )
    assert rec.status_code == status.HTTP_200_OK
    assert c.get(f"{pbase}/recurring-work-items/").status_code == status.HTTP_200_OK

    # Webhook CRUD + secret regenerate + logs (inactive + offline URL validation mock; zero outbound HTTP)
    monkeypatch.setattr("plane.app.serializers.webhook.validate_url", lambda url, **kw: "93.184.216.34")
    wh = c.post(
        f"{wbase}/webhooks/",
        {"url": "https://webhook.example.com/hook", "is_active": False, "issue": True},
        format="json",
    )
    assert wh.status_code == status.HTTP_201_CREATED
    wid = wh.data["id"]
    regen = c.post(f"{wbase}/webhooks/{wid}/regenerate/", {}, format="json")
    assert regen.status_code == status.HTTP_200_OK
    assert regen.data["secret_key"] != wh.data["secret_key"]
    assert c.get(f"{wbase}/webhook-logs/{wid}/").status_code == status.HTTP_200_OK
    assert c.delete(f"{wbase}/webhooks/{wid}/").status_code == status.HTTP_204_NO_CONTENT
