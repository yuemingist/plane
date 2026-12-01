# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from datetime import UTC, date, datetime

import pytest
from django.urls import reverse
from django.utils import timezone

from plane.db import models as db

pytestmark = [pytest.mark.unit, pytest.mark.django_db]


def issue(project, name, group="started", date_=None, **kwargs):
    state, _ = db.State.objects.get_or_create(project=project, name=group, defaults={"group": group})
    return db.Issue.objects.create(project=project, name=name, state=state, target_date=date_, **kwargs)


def activity(item, *, field="state", actor=None, timestamp=None):
    row = db.IssueActivity.objects.create(
        issue=item,
        project=item.project,
        actor=actor,
        field=field,
        verb="updated",
        old_value="Internal diff",
    )
    if timestamp:
        db.IssueActivity.objects.filter(pk=row.id).update(created_at=timestamp)
    return row


def overview(project):
    return reverse("project-overview", kwargs={"slug": project.workspace.slug, "project_id": project.id})


def test_project_overview_aggregates_only_the_project_and_uses_its_local_day(
    session_client, workspace, create_user, monkeypatch
):
    monkeypatch.setattr(timezone, "now", lambda: datetime(2030, 2, 1, 3, tzinfo=UTC))
    project = db.Project.objects.create(
        workspace=workspace,
        name="Roadmap",
        identifier="ROAD",
        description="Release goal",
        cover_image="https://example.test/cover.png",
    )
    db.Project.objects.filter(pk=project.id).update(timezone="America/Los_Angeles")
    db.ProjectMember.objects.create(project=project, member=create_user, role=15)
    other = db.Project.objects.create(workspace=workspace, name="Other", identifier="OTH")
    db.ProjectMember.objects.create(project=other, member=create_user, role=15)
    today = issue(project, "Today", date_=date(2030, 1, 31))
    future = issue(project, "Future", date_=date(2030, 2, 2), group="backlog")
    completed = issue(project, "Completed", date_=date(2030, 1, 31), group="completed")
    issue(project, "Cancelled", date_=date(2030, 1, 31), group="cancelled")
    issue(project, "Overdue", date_=date(2030, 1, 30))
    draft = issue(project, "Draft", date_=date(2030, 1, 31), is_draft=True)
    issue(project, "Archived", date_=date(2030, 1, 31), archived_at=date(2030, 1, 1))
    activity(issue(other, "Different project", date_=date(2030, 1, 31)))
    earlier = activity(today, timestamp=datetime(2030, 2, 1, 0, tzinfo=UTC))
    latest = activity(completed, actor=create_user, timestamp=datetime(2030, 2, 1, 1, tzinfo=UTC))
    activity(draft)
    activity(future, field="vote")
    result = session_client.get(overview(project), {"limit": 2})
    assert result.status_code == 200, result.data
    data = result.json()
    assert data["project"]["name"] == "Roadmap" and data["project"]["description"] == "Release goal"
    assert data["project"]["cover_image_url"] == "https://example.test/cover.png"
    assert data["progress"] == {
        "total_issues": 5,
        "started_issues": 2,
        "completed_issues": 1,
        "cancelled_issues": 1,
        "backlog_issues": 1,
        "unstarted_issues": 0,
    }
    assert [row["id"] for row in data["upcoming_issues"]] == [str(today.id), str(future.id)]
    assert [row["id"] for row in data["recent_updates"]] == [str(latest.id), str(earlier.id)]
    assert data["recent_updates"][0]["actor"]["id"] == str(create_user.id)
    assert "Internal diff" not in result.content.decode()
    one = session_client.get(overview(project), {"limit": 1}).json()
    assert len(one["recent_updates"]) == len(one["upcoming_issues"]) == 1
    assert session_client.get(overview(project), {"limit": 0}).status_code == 400
    assert session_client.get(overview(project), {"limit": 21}).status_code == 400


def test_overview_guest_filters_every_work_item_reference(session_client, workspace, create_user):
    project = db.Project.objects.create(workspace=workspace, name="Guest project", identifier="GST")
    assert session_client.get(overview(project)).status_code == 403
    db.ProjectMember.objects.create(project=project, member=create_user, role=5)
    own = issue(project, "Own", date_=date(2099, 1, 2))
    other = issue(project, "Hidden", date_=date(2099, 1, 1))
    db.Issue.objects.filter(pk=own.id).update(created_by=create_user)
    activity(own)
    activity(other)
    data = session_client.get(overview(project)).json()
    assert data["progress"]["total_issues"] == 1
    assert [row["issue_id"] for row in data["recent_updates"]] == [str(own.id)]
    assert [row["id"] for row in data["upcoming_issues"]] == [str(own.id)]
    db.Project.objects.filter(pk=project.id).update(guest_view_all_features=True)
    assert session_client.get(overview(project)).json()["progress"]["total_issues"] == 2
    db.Project.objects.filter(pk=project.id).update(archived_at=timezone.now())
    assert session_client.get(overview(project)).status_code == 403
