# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from datetime import date

import pytest
from django.urls import reverse
from rest_framework.test import APIClient

from plane.db.models import Issue, IssueTimeLog, Project, ProjectMember, User, WorkspaceMember

pytestmark = [pytest.mark.unit, pytest.mark.django_db]
PAYLOAD = {"duration_minutes": 45, "date": "2026-11-20", "description": "Review"}


@pytest.fixture
def work_item(workspace, create_user):
    project = Project.objects.create(
        name="Work Logs", identifier="LOG", workspace=workspace, is_time_tracking_enabled=True
    )
    ProjectMember.objects.create(project=project, member=create_user, role=20)
    return Issue.objects.create(project=project, name="Work item")


def endpoint(issue, suffix="s", **kwargs):
    return reverse(
        f"issue-time-log{suffix}",
        kwargs={"slug": issue.workspace.slug, "project_id": issue.project_id, "issue_id": issue.pk, **kwargs},
    )


def make_entry(issue, author, minutes=20, day=date(2026, 11, 20)):
    entry = IssueTimeLog(issue=issue, project=issue.project, duration_minutes=minutes, date=day)
    entry.save(created_by_id=author.pk)
    return entry


def project_client(project, role, active=True):
    user = User.objects.create(email="peer@plane.so", username="peer", display_name="Peer")
    WorkspaceMember.objects.create(workspace=project.workspace, member=user, role=role or 15)
    if role is not None:
        ProjectMember.objects.create(project=project, member=user, role=role, is_active=active)
    client = APIClient()
    client.force_authenticate(user=user)
    return client, user


def test_crud_and_server_owned_fields(session_client, create_user, work_item):
    response = session_client.post(endpoint(work_item), {**PAYLOAD, "created_by": None}, format="json")
    assert response.status_code == 201, response.data
    data = response.json()
    assert set(data) == {"id", "duration_minutes", "date", "description", "created_by", "created_at"}
    assert data["created_by"] == str(create_user.pk)
    entry = IssueTimeLog.objects.get(pk=data["id"])
    assert entry.project_id == work_item.project_id
    assert entry.workspace_id == work_item.workspace_id
    assert session_client.get(endpoint(work_item)).json() == [data]

    detail = endpoint(work_item, "", time_log_id=entry.pk)
    response = session_client.patch(detail, {"duration_minutes": 90}, format="json")
    assert response.status_code == 200
    entry.refresh_from_db()
    assert entry.duration_minutes == 90
    assert entry.description == "Review"
    assert entry.updated_by == create_user
    assert session_client.delete(detail).status_code == 204
    assert session_client.get(endpoint(work_item)).json() == []
    assert IssueTimeLog.all_objects.get(pk=entry.pk).deleted_at


@pytest.mark.parametrize("duration", [0, -1, 1.5, 2_147_483_648, True])
def test_invalid_duration(session_client, work_item, duration):
    response = session_client.post(endpoint(work_item), {**PAYLOAD, "duration_minutes": duration}, format="json")
    assert response.status_code == 400


def test_feature_gate_for_all_operations(session_client, create_user, work_item):
    entry = make_entry(work_item, create_user)
    Project.objects.filter(pk=work_item.project_id).update(is_time_tracking_enabled=False)
    collection, detail = endpoint(work_item), endpoint(work_item, "", time_log_id=entry.pk)
    assert session_client.get(collection).status_code == 403
    assert session_client.post(collection, PAYLOAD, format="json").status_code == 403
    assert session_client.patch(detail, {}, format="json").status_code == 403
    assert session_client.delete(detail).status_code == 403
    assert session_client.get(endpoint(work_item, "-summary")).status_code == 403


@pytest.mark.parametrize(
    "role,active,guest_view_all,owns_issue,expected",
    [
        (5, True, False, False, 403),
        (5, True, False, True, 200),
        (5, True, True, False, 200),
        (15, True, False, False, 200),
        (15, False, False, False, 403),
        (None, False, False, False, 403),
    ],
)
def test_visibility(work_item, role, active, guest_view_all, owns_issue, expected):
    client, user = project_client(work_item.project, role, active)
    Project.objects.filter(pk=work_item.project_id).update(guest_view_all_features=guest_view_all)
    if owns_issue:
        Issue.objects.filter(pk=work_item.pk).update(created_by=user)
    assert client.get(endpoint(work_item)).status_code == expected
    assert client.get(endpoint(work_item, "-summary")).status_code == expected
    if role == 5:
        assert client.post(endpoint(work_item), PAYLOAD, format="json").status_code == 403


def test_member_can_edit_their_own_log_but_only_admin_can_edit_others(session_client, create_user, work_item):
    client, _ = project_client(work_item.project, 15)
    admin_entry = make_entry(work_item, create_user)
    admin_detail = endpoint(work_item, "", time_log_id=admin_entry.pk)
    assert client.patch(admin_detail, PAYLOAD, format="json").status_code == 403
    assert client.delete(admin_detail).status_code == 403
    own_id = client.post(endpoint(work_item), PAYLOAD, format="json").json()["id"]
    own_detail = endpoint(work_item, "", time_log_id=own_id)
    assert client.patch(own_detail, {"description": "Updated"}, format="json").status_code == 200
    assert session_client.patch(own_detail, {"duration_minutes": 60}, format="json").status_code == 200
    assert session_client.delete(own_detail).status_code == 204


def test_cannot_use_another_issues_log_id(session_client, create_user, work_item):
    other = Issue.objects.create(project=work_item.project, name="Different work item")
    entry = make_entry(other, create_user)
    detail = endpoint(work_item, "", time_log_id=entry.pk)
    assert session_client.patch(detail, PAYLOAD, format="json").status_code == 404
    assert session_client.delete(detail).status_code == 404


def test_summary_inclusive_bounds_and_constant_queries(
    session_client, create_user, work_item, django_assert_num_queries
):
    _, peer = project_client(work_item.project, 15)
    summary = endpoint(work_item, "-summary") + "?date_from=2026-11-20&date_to=2026-11-21"
    # Membership, issue visibility, issue scope, by day, by member.
    with django_assert_num_queries(5):
        response = session_client.get(summary)
    assert response.json() == {"total_minutes": 0, "by_day": [], "by_member": []}

    make_entry(work_item, create_user, 25)
    make_entry(work_item, peer, 20)
    make_entry(work_item, peer, 10, date(2026, 11, 21))
    make_entry(work_item, peer, 300, date(2026, 11, 22))
    deleted = make_entry(work_item, peer, 50)
    IssueTimeLog.objects.filter(pk=deleted.pk).delete()
    with django_assert_num_queries(5):
        response = session_client.get(summary)
    assert response.status_code == 200, response.data
    data = response.json()
    assert data["total_minutes"] == 55
    assert data["by_day"] == [{"date": "2026-11-20", "total_minutes": 45}, {"date": "2026-11-21", "total_minutes": 10}]
    assert {row["member_id"]: (row["display_name"], row["total_minutes"]) for row in data["by_member"]} == {
        str(create_user.pk): (create_user.display_name, 25),
        str(peer.pk): (peer.display_name, 30),
    }


def test_summary_invalid_dates_and_empty_bounds(session_client, work_item):
    url = endpoint(work_item, "-summary")
    assert session_client.get(url + "?date_from=bad").status_code == 400
    assert session_client.get(url + "?date_from=2026-11-24&date_to=2026-11-20").status_code == 400
    assert session_client.get(url + "?date_from=&date_to=").status_code == 200
