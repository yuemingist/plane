# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from uuid import uuid4

import pytest
from rest_framework.test import APIClient

from plane.db import models as db

pytestmark = [pytest.mark.unit, pytest.mark.django_db]


@pytest.fixture
def scope(workspace, create_user, monkeypatch):
    from plane.app.views.issue import base

    for task in (
        base.issue_activity,
        base.model_activity,
        base.issue_description_version_task,
        base.recent_visited_task,
    ):
        monkeypatch.setattr(task, "delay", lambda **_: None)
    project = db.Project.objects.create(
        workspace=workspace, name="Property semantics", identifier="PROP", is_issue_type_enabled=True
    )
    db.ProjectMember.objects.create(project=project, member=create_user, role=20)
    db.State.objects.create(project=project, name="Open", default=True, group="backlog")
    return project, make_type(project, "Task"), make_type(project, "Bug")


def make_type(project, name):
    issue_type = db.IssueType.objects.create(workspace=project.workspace, name=name)
    db.ProjectIssueType.objects.create(project=project, issue_type=issue_type)
    return issue_type


def make_property(project, issue_type, kind, name="Property", **kwargs):
    kwargs.setdefault("is_active", True)
    prop = db.IssueProperty.objects.create(project=project, name=name, property_type=kind, **kwargs)
    db.IssueTypeIssueProperty.objects.create(issue_type=issue_type, issue_property=prop)
    return prop


def prefix(project):
    return f"/api/workspaces/{project.workspace.slug}/projects/{project.id}/"


def values_url(project, issue_id):
    return f"{prefix(project)}work-items/{issue_id}/issue-property-values/"


def missing(prop):
    return {"error": "Required properties missing", "properties": [{"id": str(prop.id), "name": prop.name}]}


def test_required_create_patch_and_type_change_are_atomic(session_client, scope):
    project, task, bug = scope
    prop = make_property(project, task, "text", is_required=True)
    inactive = make_property(project, task, "text", name="Disabled", is_required=True, is_active=False)
    new_prop = make_property(project, bug, "decimal", name="Numeric", is_required=True)
    url = prefix(project) + "issues/"
    base = {"name": "Untouched", "type_id": str(task.id)}
    for empty in ({}, {str(prop.id): None}, {str(prop.id): "   "}, {str(prop.id): []}):
        response = session_client.post(url, {**base, "issue_property_values": empty}, format="json")
        assert response.status_code == 400 and response.json() == missing(prop)
    assert not db.Issue.objects.filter(project=project).exists()
    assert not db.IssueSequence.objects.filter(project=project).exists()
    assert not db.IssuePropertyValue.objects.filter(issue_property__in=[prop, inactive, new_prop]).exists()
    response = session_client.post(url, {**base, "issue_property_values": {str(prop.id): "Evidence"}}, format="json")
    assert response.status_code == 201, response.data
    assert response.json()["issue_property_values"] == {str(prop.id): "Evidence"}
    issue = db.Issue.objects.get(pk=response.json()["id"])
    detail = f"{url}{issue.id}/"
    rejected = session_client.patch(
        detail, {"name": "Rejected", "issue_property_values": {str(prop.id): None}}, format="json"
    )
    assert rejected.status_code == 400 and rejected.json() == missing(prop)
    issue.refresh_from_db()
    assert issue.name == "Untouched" and db.IssuePropertyValue.objects.get(issue=issue).value == "Evidence"
    assert session_client.patch(detail, {"name": "Retain existing"}, format="json").status_code == 204
    changed = session_client.patch(detail, {"type_id": str(bug.id)}, format="json")
    assert changed.status_code == 400 and changed.json() == missing(new_prop)
    changed = session_client.patch(
        detail, {"type_id": str(bug.id), "issue_property_values": {str(new_prop.id): 0}}, format="json"
    )
    assert changed.status_code == 204, changed.data
    issue.refresh_from_db()
    assert (
        issue.type_id == bug.id and db.IssuePropertyValue.objects.get(issue=issue, issue_property=new_prop).value == 0
    )


def test_independent_endpoint_can_repair_but_not_clear_required_and_bulk_edit_remains_exempt(session_client, scope):
    project, task, _ = scope
    required = make_property(project, task, "boolean", name="Reviewed", is_required=True)
    optional = make_property(project, task, "text", name="Notes")
    issue = db.Issue.objects.create(project=project, type=task, name="Legacy item")
    url = values_url(project, issue.id)
    rejected = session_client.patch(f"{prefix(project)}issues/{issue.id}/", {"name": "Does not apply"}, format="json")
    assert rejected.status_code == 400 and rejected.json() == missing(required)
    bulk = session_client.post(
        prefix(project) + "bulk-edit-issues/",
        {"issue_ids": [str(issue.id)], "fields": {"priority": "high"}},
        format="json",
    )
    assert bulk.status_code == 200, bulk.data
    issue.refresh_from_db()
    assert issue.priority == "high" and issue.name == "Legacy item"
    partial = session_client.post(url, {"values": {str(optional.id): "Original"}}, format="json")
    assert partial.status_code == 200, partial.data
    assert session_client.post(url, {"values": {str(required.id): False}}, format="json").status_code == 200
    cleared = session_client.post(url, {"values": {str(required.id): None, str(optional.id): "Lost"}}, format="json")
    assert cleared.status_code == 400 and cleared.json() == missing(required)
    assert db.IssuePropertyValue.objects.get(issue=issue, issue_property=required).value is False
    assert db.IssuePropertyValue.objects.get(issue=issue, issue_property=optional).value == "Original"


def test_template_required_values_use_effective_overrides(session_client, scope):
    project, task, _ = scope
    prop = make_property(project, task, "text", is_required=True)
    body = {
        "name": "Prefill",
        "prefill": {"name": "Default", "type_id": str(task.id), "issue_property_values": {str(prop.id): "Kept"}},
    }
    template = session_client.post(prefix(project) + "issue-templates/", body, format="json")
    assert template.status_code == 201, template.data
    opts = {"template_id": template.json()["id"]}
    url = prefix(project) + "issues/"
    response = session_client.post(url, {**opts, "issue_property_values": {str(prop.id): None}}, format="json")
    assert response.status_code == 400 and response.json() == missing(prop)
    assert not db.Issue.objects.filter(project=project).exists()
    result = session_client.post(url, opts, format="json")
    assert result.status_code == 201 and result.json()["issue_property_values"] == {str(prop.id): "Kept"}


def test_rich_text_is_sanitized_at_every_write_path_and_reads_remain_html(session_client, scope):
    project, task, _ = scope
    prop = make_property(project, task, "rich_text", is_required=True)
    prop_id = str(prop.id)
    html = '<unknown><p data-extra="discard">Text <strong>kept</strong></p></unknown>'
    url = prefix(project) + "issues/"
    base = {"name": "HTML", "type_id": str(task.id)}
    invalid = session_client.post(url, {**base, "issue_property_values": {prop_id: "<p>&nbsp;<br></p>"}}, format="json")
    assert invalid.status_code == 400 and invalid.json() == missing(prop)
    result = session_client.post(url, {**base, "issue_property_values": {prop_id: html}}, format="json")
    expected = "<p>Text <strong>kept</strong></p>"
    assert result.status_code == 201 and result.json()["issue_property_values"] == {prop_id: expected}
    issue_id = result.json()["id"]
    val_url = values_url(project, issue_id)
    assert session_client.get(val_url).json()[0]["value"] == expected
    assert (
        session_client.patch(
            f"{url}{issue_id}/", {"issue_property_values": {prop_id: "<p>" + "x" * 10001 + "</p>"}}, format="json"
        ).status_code
        == 400
    )
    changed = session_client.post(val_url, {"values": {prop_id: html.replace("kept", "changed")}}, format="json")
    assert changed.status_code == 200 and changed.json()[0]["value"] == expected.replace("kept", "changed")
    tpl = session_client.post(
        prefix(project) + "issue-templates/",
        {"name": "Rich template", "prefill": {"type_id": str(task.id), "issue_property_values": {prop_id: html}}},
        format="json",
    )
    assert tpl.status_code == 201 and tpl.json()["prefill"]["issue_property_values"][prop_id] == expected


@pytest.mark.parametrize(
    ("kind", "smaller", "larger"),
    [("text", "apple", "Banana"), ("decimal", 2.125, 10), ("date", "2025-W01-1", "20250102")],
)
def test_ordering_is_typed_and_nulls_last_in_both_directions(session_client, scope, kind, smaller, larger):
    project, task, bug = scope
    prop = make_property(project, task, kind)
    low, high, missing_value, not_bound = [
        db.Issue.objects.create(project=project, type=typ, name=name)
        for typ, name in ((task, "Low"), (task, "High"), (task, "No value"), (bug, "Not bound"))
    ]
    for issue, value in ((low, smaller), (high, larger), (not_bound, smaller), (missing_value, None)):
        db.IssuePropertyValue.objects.create(issue=issue, issue_property=prop, value=value)
    for route in ("issues/", "issues-detail/", "issues/list/"):
        for desc in (False, True):
            params = {"orderby": f"{'-' if desc else ''}customproperty_{prop.id}"}
            if route == "issues/list/":
                params["issues"] = ",".join(str(issue.id) for issue in (low, high, missing_value, not_bound))
            response = session_client.get(prefix(project) + route, params)
            assert response.status_code == 200, response.data
            data = response.json()
            results = data if isinstance(data, list) else data["results"]
            sorted_rows = (high, low) if desc else (low, high)
            assert [row["id"] for row in results[:2]] == [str(x.id) for x in sorted_rows], (
                route,
                desc,
                [row["name"] for row in results],
            )
            assert {row["id"] for row in results[2:]} == {str(not_bound.id), str(missing_value.id)}


@pytest.mark.parametrize("parameter", ["orderby", "order_by"])
@pytest.mark.parametrize("grouped", [False, True])
def test_project_list_property_order_survives_pagination(session_client, scope, parameter, grouped):
    project, task, _ = scope
    prop = make_property(project, task, "decimal")
    # The newest item has no value, so a silent fallback to creation time fails in both directions.
    high, low, missing_value = [
        db.Issue.objects.create(project=project, type=task, name=name) for name in ("Ten", "Two", "Missing")
    ]
    for item, number in ((high, 10), (low, 2)):
        result = session_client.post(values_url(project, item.id), {"values": {str(prop.id): number}}, format="json")
        assert result.status_code == 200, result.data

    url = prefix(project) + "issues/"
    params = {"layout": "list", "per_page": 2, "sub_issue": "true"}
    if grouped:
        params["group_by"] = "state_id"

    def page_ids(body):
        results = body["results"]
        if grouped:
            results = results[str(high.state_id)]["results"]
        return [row["id"] for row in results]

    for sign, first_page in (("", [low, high]), ("-", [high, low])):
        params[parameter] = f"{sign}customproperty_{prop.id}"
        first = session_client.get(url, params)
        assert first.status_code == 200, first.data
        assert page_ids(first.json()) == [str(item.id) for item in first_page]
        assert first.json()["next_page_results"] is True
        second = session_client.get(url, {**params, "cursor": first.json()["next_cursor"]})
        assert second.status_code == 200, second.data
        assert page_ids(second.json()) == [str(missing_value.id)]


def test_property_failure_rolls_back_work_item_create_and_patch(session_client, scope, monkeypatch):
    from django.db import IntegrityError

    project, task, _ = scope
    prop = make_property(project, task, "text", is_required=True)
    url = prefix(project) + "issues/"
    body = {"name": "Original", "type_id": str(task.id), "issue_property_values": {str(prop.id): "Before"}}

    def fail(*args, **kwargs):
        raise IntegrityError("Simulated value persistence error")

    with monkeypatch.context() as patch:
        patch.setattr(db.IssuePropertyValue.objects, "bulk_create", fail)
        response = session_client.post(url, body, format="json")
        assert response.status_code == 400, response.data
        assert not db.Issue.objects.filter(project=project).exists()
    response = session_client.post(url, body, format="json")
    assert response.status_code == 201, response.data
    issue_id = response.json()["id"]
    monkeypatch.setattr(db.IssuePropertyValue.objects, "bulk_update", fail)
    response = session_client.patch(
        f"{url}{issue_id}/", {"name": "Changed", "issue_property_values": {str(prop.id): "After"}}, format="json"
    )
    assert response.status_code == 400, response.data
    assert db.Issue.objects.get(id=issue_id).name == "Original"
    assert db.IssuePropertyValue.objects.get(issue_id=issue_id, issue_property=prop).value == "Before"


def test_foreign_sort_falls_back_and_guest_visibility_continues(session_client, scope):
    project, task, _ = scope
    other = db.Project.objects.create(
        workspace=project.workspace, name="Another", identifier="OTHER", is_issue_type_enabled=True
    )
    prop = make_property(other, task, "decimal")
    own_id = uuid4().hex
    guest = db.User.objects.create(email=f"{own_id}@example.com", username=own_id)
    db.WorkspaceMember.objects.create(workspace=project.workspace, member=guest, role=15)
    db.ProjectMember.objects.create(project=project, member=guest, role=5)
    first = db.Issue(project=project, name="Guest item", type=task)
    first.save(created_by_id=guest.id)
    second = db.Issue.objects.create(project=project, type=task, name="Another actor's item")
    db.IssuePropertyValue.objects.create(issue=first, issue_property=prop, value=1)
    db.IssuePropertyValue.objects.create(issue=second, issue_property=prop, value=3)
    url = prefix(project) + "issues/"
    order = {"orderby": f"customproperty_{prop.id}"}
    results = session_client.get(url, order).json()["results"]
    assert [row["id"] for row in results] == [str(second.id), str(first.id)]
    guest_client = APIClient()
    guest_client.force_authenticate(user=guest)
    assert [row["id"] for row in guest_client.get(url, order).json()["results"]] == [str(first.id)]
    assert (
        guest_client.post(values_url(project, first.id), {"values": {str(prop.id): 5}}, format="json").status_code
        == 403
    )
