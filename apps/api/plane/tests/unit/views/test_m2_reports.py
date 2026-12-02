# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from datetime import UTC, date, datetime
from uuid import uuid4

import pytest
from django.urls import reverse

from plane.db.models import (
    Issue,
    IssueProperty,
    IssuePropertyValue,
    IssueTimeLog,
    IssueType,
    IssueTypeIssueProperty,
    Project,
    ProjectMember,
    State,
    Workspace,
    WorkspaceMember,
)

pytestmark = [pytest.mark.unit, pytest.mark.django_db]
EMPTY = {
    "issues_by_type": [],
    "issues_by_state_group": [],
    "property_breakdown": [],
    "timelog_by_type": [],
    "timelog_by_day": [],
}


def endpoint(workspace):
    return reverse("m2-report-summary", kwargs={"slug": workspace.slug})


def make_project(workspace, identifier, member=None, role=20, *, active=True, network=0):
    project = Project.objects.create(
        workspace=workspace, name=identifier, identifier=identifier, is_issue_type_enabled=True, network=network
    )
    if member:
        ProjectMember.objects.create(project=project, member=member, role=role, is_active=active)
    return project


def make_issue(project, *, issue_type=None, state=None, created_on=15, **fields):
    issue = Issue.objects.create(project=project, name="Work item", type=issue_type, state=state, **fields)
    Issue.objects.filter(pk=issue.pk).update(created_at=datetime(2026, 11, created_on, 12, tzinfo=UTC))
    return issue


def make_log(issue, minutes, logged_on=15):
    return IssueTimeLog.objects.create(
        issue=issue, project=issue.project, duration_minutes=minutes, date=date(2026, 11, logged_on)
    )


def option_property(project, name, *types, active=True):
    prop = IssueProperty.objects.create(
        project=project,
        name=name,
        is_active=active,
        property_type="option",
        settings={"is_multi": True, "options": [{"id": "a", "name": "A"}, {"id": "b", "name": "B"}]},
    )
    for issue_type in types:
        IssueTypeIssueProperty.objects.create(issue_type=issue_type, issue_property=prop)
    return prop


def test_summary_groups_and_date_dimensions(session_client, workspace, create_user, django_assert_num_queries):
    project = make_project(workspace, "REP", create_user)
    bug = IssueType.objects.create(workspace=workspace, name="Bug")
    task = IssueType.objects.create(workspace=workspace, name="Task")
    todo = State.objects.create(project=project, group="unstarted", name="To do", default=True)
    done = State.objects.create(project=project, group="completed", name="Done")
    triage = State.all_state_objects.create(project=project, group="triage", name="Triage", is_triage=True)

    existing = make_issue(project, issue_type=bug, state=todo, created_on=10)
    start = make_issue(project, issue_type=bug, state=todo, created_on=14)
    end = make_issue(project, issue_type=bug, state=done, created_on=16, archived_at=date(2026, 11, 20))
    untyped = make_issue(project, state=todo)
    wrong_type = make_issue(project, issue_type=task, state=todo)
    draft = make_issue(project, issue_type=bug, state=todo, is_draft=True)
    intake = make_issue(project, issue_type=bug, state=triage)
    deleted = make_issue(project, issue_type=bug, state=todo)
    Issue.objects.filter(pk=deleted.pk).delete()

    prop = option_property(project, "Category", bug)
    disabled = option_property(project, "Disabled", bug, active=False)
    obsolete = option_property(project, "Obsolete", bug)
    text = IssueProperty.objects.create(project=project, name="Text", property_type="text", is_active=True)
    IssueProperty.objects.filter(pk=obsolete.pk).delete()
    for issue, property_, value in (
        (existing, prop, ["b"]),  # old issue; its log can count but its property value cannot
        (start, prop, ["a", "a", "b", "removed-option"]),
        (end, prop, "a"),  # a legacy scalar option value
        (wrong_type, prop, "b"),  # not bound to this work item's type
        (draft, prop, "b"),
        (deleted, prop, "b"),
        (start, disabled, "b"),
        (start, obsolete, "b"),
        (start, text, "b"),
    ):
        IssuePropertyValue.objects.create(issue=issue, issue_property=property_, value=value)
    make_log(existing, 65, 14)
    make_log(start, 80, 17)
    make_log(end, 35, 16)
    make_log(untyped, 20, 16)
    for ignored in (draft, intake, deleted):
        make_log(ignored, 500, 15)
    log = make_log(end, 200, 15)
    IssueTimeLog.objects.filter(pk=log.pk).delete()

    # Legacy queries plus one bounded transaction (savepoint, set_config, release).
    with django_assert_num_queries(11):
        response = session_client.get(
            endpoint(workspace), {"project_id": str(project.pk), "date_from": "2026-11-14", "date_to": "2026-11-16"}
        )
    assert response.status_code == 200, response.data
    assert response.json() == {
        "issues_by_type": [
            {"type_id": str(bug.pk), "type_name": "Bug", "count": 2},
            {"type_id": str(task.pk), "type_name": "Task", "count": 1},
            {"type_id": None, "type_name": None, "count": 1},
        ],
        "issues_by_state_group": [{"group": "completed", "count": 1}, {"group": "unstarted", "count": 3}],
        "property_breakdown": [
            {
                "property_id": str(prop.pk),
                "property_name": "Category",
                "options": [{"option_name": "A", "count": 2}, {"option_name": "B", "count": 1}],
            }
        ],
        "timelog_by_type": [
            {"type_id": str(bug.pk), "type_name": "Bug", "total_minutes": 100},
            {"type_id": None, "type_name": None, "total_minutes": 20},
        ],
        "timelog_by_day": [{"date": "2026-11-14", "total_minutes": 65}, {"date": "2026-11-16", "total_minutes": 55}],
    }


def test_scopes_every_aggregate_to_eligible_projects_and_requested_project(session_client, workspace, create_user):
    WorkspaceMember.objects.filter(workspace=workspace, member=create_user).update(role=15)
    included = make_project(workspace, "ONE", create_user, role=15)
    second = make_project(workspace, "TWO", create_user, role=20)
    foreign_workspace = Workspace.objects.create(name="Foreign", slug="foreign", owner=create_user)
    excluded = [
        make_project(workspace, "PUB", network=2),
        make_project(workspace, "PRIV"),
        make_project(workspace, "GUEST", create_user, role=5),
        make_project(workspace, "INACTIVE", create_user, role=15, active=False),
        make_project(foreign_workspace, "FOREIGN", create_user),
    ]
    issue_type = IssueType.objects.create(workspace=workspace, name="Bug")
    for project in [included, second, *excluded]:
        issue = make_issue(project, issue_type=issue_type if project.workspace_id == workspace.pk else None)
        make_log(issue, 10)
        prop = option_property(project, project.identifier, issue_type)
        IssuePropertyValue.objects.create(issue=issue, issue_property=prop, value=["a"])

    summary = session_client.get(endpoint(workspace)).json()
    assert summary["issues_by_type"][0]["count"] == 2
    assert summary["timelog_by_type"][0]["total_minutes"] == 20
    assert [row["property_name"] for row in summary["property_breakdown"]] == ["ONE", "TWO"]
    summary = session_client.get(endpoint(workspace), {"project_id": str(included.pk)}).json()
    assert summary["issues_by_type"][0]["count"] == 1
    assert summary["timelog_by_type"][0]["total_minutes"] == 10
    assert [row["property_name"] for row in summary["property_breakdown"]] == ["ONE"]
    for project in excluded:
        assert session_client.get(endpoint(workspace), {"project_id": str(project.pk)}).status_code == 403


@pytest.mark.parametrize("role,active,expected", [(20, True, 200), (15, True, 200), (5, True, 403), (15, False, 403)])
def test_workspace_role_requires_active_member_or_admin(session_client, workspace, create_user, role, active, expected):
    WorkspaceMember.objects.filter(workspace=workspace, member=create_user).update(role=role, is_active=active)
    response = session_client.get(endpoint(workspace))
    assert response.status_code == expected
    if expected == 200:
        assert response.json() == EMPTY


def test_invalid_params_and_blank_bounds(session_client, workspace):
    url = endpoint(workspace)
    for params in (
        {"project_id": "invalid"},
        {"date_from": "not-a-date"},
        {"date_from": "2026-11-20", "date_to": "2026-11-19"},
    ):
        assert session_client.get(url, params).status_code == 400
    assert session_client.get(url, {"project_id": str(uuid4())}).status_code == 403
    assert session_client.get(url, {"project_id": "", "date_from": "", "date_to": ""}).json() == EMPTY


def test_date_range_uses_users_local_day_for_issue_creation(session_client, workspace, create_user):
    create_user.user_timezone = "America/Los_Angeles"
    create_user.save(update_fields=["user_timezone"])
    project = make_project(workspace, "TZ", create_user)
    issue = make_issue(project)
    # Nov 15 UTC, Nov 14 for the request user; the time log still uses its own date field.
    Issue.objects.filter(pk=issue.pk).update(created_at=datetime(2026, 11, 15, 7, 59, tzinfo=UTC))
    make_log(issue, 60, 15)
    result = session_client.get(endpoint(workspace), {"date_from": "2026-11-14", "date_to": "2026-11-14"}).json()
    assert result["issues_by_type"][0]["count"] == 1
    assert result["timelog_by_day"] == []
