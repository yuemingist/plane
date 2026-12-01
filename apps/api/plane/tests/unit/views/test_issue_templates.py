# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from uuid import uuid4

import pytest
from rest_framework.test import APIClient

from plane.db import models as db

pytestmark = [pytest.mark.unit, pytest.mark.django_db]


@pytest.fixture
def project(workspace, create_user, monkeypatch):
    from plane.app.views.issue import base as issues

    for task in (issues.issue_activity, issues.model_activity, issues.issue_description_version_task):
        monkeypatch.setattr(task, "delay", lambda **kwargs: None)
    project = db.Project.objects.create(workspace=workspace, name="Templates", identifier="TPL")
    db.ProjectMember.objects.create(project=project, member=create_user, role=15)
    return project


def base(project):
    return f"/api/workspaces/{project.workspace.slug}/projects/{project.id}/"


def templates(project):
    return f"{base(project)}issue-templates/"


def create_template(client, project, name="Template", prefill=None, is_default=False):
    return client.post(
        templates(project), {"name": name, "prefill": prefill or {}, "is_default": is_default}, format="json"
    )


def actor(project, role, active=True):
    name = uuid4().hex
    user = db.User.objects.create(email=f"{name}@example.com", username=name)
    if role is not None:
        db.ProjectMember.objects.create(project=project, member=user, role=role, is_active=active)
    client = APIClient()
    client.force_authenticate(user=user)
    return user, client


def test_template_crud_and_apply_is_read_only(session_client, project):
    assert session_client.get(templates(project)).json() == []
    prefill = {"name": "Issue title", "priority": "high", "description_html": "<p>Steps</p>"}
    created = create_template(session_client, project, prefill=prefill)
    assert created.status_code == 201, created.data
    data = created.json()
    assert data["prefill"] == prefill
    url = f"{templates(project)}{data['id']}/"
    assert session_client.get(url).json() == data
    assert session_client.patch(url, {"description": "Checklist"}, format="json").json()["description"] == "Checklist"
    assert session_client.get(f"{url}apply/").json() == {"template_id": data["id"], "prefill": prefill}
    assert not db.Issue.objects.exists()
    assert create_template(session_client, project, prefill={"project_id": str(project.id)}).status_code == 400
    assert session_client.delete(url).status_code == 204
    assert session_client.get(f"{url}apply/").status_code == 404


def test_one_default_can_be_replaced_but_is_not_applied_implicitly(session_client, project):
    one = create_template(session_client, project, "One", {"priority": "high"}, is_default=True).json()
    two = create_template(session_client, project, "Two", {"priority": "urgent"}, is_default=True).json()
    rows = session_client.get(templates(project)).json()
    assert [row["id"] for row in rows if row["is_default"]] == [two["id"]]
    assert (
        session_client.patch(f"{templates(project)}{one['id']}/", {"is_default": True}, format="json").status_code
        == 200
    )
    assert str(db.IssueTemplate.objects.get(is_default=True).id) == one["id"]
    db.State.objects.create(project=project, name="Todo", group="backlog", default=True)
    plain = session_client.post(f"{base(project)}issues/", {"name": "No template"}, format="json")
    assert plain.status_code == 201, plain.data
    assert plain.json()["priority"] == "none"


def property_setup(project):
    project.is_issue_type_enabled = True
    project.save(update_fields=["is_issue_type_enabled"])
    state = db.State.objects.create(project=project, name="Todo", group="backlog", default=True)
    type_ = db.IssueType.objects.create(workspace=project.workspace, name="Task")
    binding = db.ProjectIssueType.objects.create(project=project, issue_type=type_)
    props = []
    for name in ("Amount", "Other amount"):
        prop = db.IssueProperty.objects.create(project=project, name=name, property_type="decimal", is_active=True)
        db.IssueTypeIssueProperty.objects.create(issue_type=type_, issue_property=prop)
        props.append(prop)
    return state, type_, binding, props


def test_template_issue_creation_merges_explicit_fields_and_property_values(session_client, project):
    state, type_, binding, (first, second) = property_setup(project)
    binding.states.add(state)
    label = db.Label.objects.create(project=project, workspace=project.workspace, name="Bug")
    assignee, _ = actor(project, 15)
    db.Project.objects.filter(pk=project.id).update(default_assignee_id=assignee.id)
    prefill = {
        "name": "Template name",
        "priority": "high",
        "state_id": str(state.id),
        "type_id": str(type_.id),
        "label_ids": [str(label.id)],
        "assignee_ids": [str(assignee.id)],
        "issue_property_values": {str(first.id): 1, str(second.id): 2},
    }
    response = create_template(session_client, project, prefill=prefill)
    assert response.status_code == 201, response.data
    template_id = response.json()["id"]
    real = session_client.post(
        f"{base(project)}issues/",
        {
            "template_id": template_id,
            "name": "Override",
            "assignee_ids": [],
            "issue_property_values": {str(first.id): 3.5, second.id.hex.upper(): None},
        },
        format="json",
    )
    assert real.status_code == 201, real.data
    assert real.json()["issue_property_values"] == {str(first.id): 3.5}
    issue = db.Issue.objects.get()
    assert issue.name == "Override" and issue.priority == "high"
    assert issue.type_id == type_.id and issue.state_id == state.id
    assert set(issue.label_issue.values_list("label_id", flat=True)) == {label.id}
    assert not issue.issue_assignee.exists()
    assert list(issue.issue_property_values.values_list("issue_property_id", "value")) == [(first.id, 3.5)]
    malformed = session_client.post(
        f"{base(project)}issues/",
        {"template_id": template_id, "issue_property_values": {str(first.id): "bad"}},
        format="json",
    )
    assert malformed.status_code == 400
    assert db.Issue.objects.count() == 1


def test_template_rejects_stale_references_and_wrong_projects(session_client, project, create_user):
    other = db.Project.objects.create(workspace=project.workspace, name="Other", identifier="OTH")
    db.ProjectMember.objects.create(project=other, member=create_user, role=20)
    foreign = db.State.objects.create(project=other, name="Other", group="started")
    assert create_template(session_client, project, prefill={"state_id": str(foreign.id)}).status_code == 400
    local = db.State.objects.create(project=project, name="Local", group="started")
    created = create_template(session_client, project, prefill={"state_id": str(local.id), "name": "Task"}).json()
    assert session_client.get(f"{templates(other)}{created['id']}/apply/").status_code == 404
    assert (
        session_client.post(f"{base(other)}issues/", {"template_id": created["id"]}, format="json").status_code == 404
    )
    db.State.objects.filter(pk=local.id).delete()
    stale = session_client.get(f"{templates(project)}{created['id']}/apply/")
    assert stale.status_code == 409 and stale.json()["code"] == "template_stale"
    assert (
        session_client.post(f"{base(project)}issues/", {"template_id": created["id"]}, format="json").status_code == 400
    )


def test_permission_matrix_and_custom_property_double_gate(session_client, project):
    _, guest = actor(project, 5)
    _, outsider = actor(project, None)
    _, inactive = actor(project, 20, active=False)
    _, admin = actor(project, 20)
    template = create_template(admin, project).json()
    for denied in (guest, outsider, inactive):
        assert denied.get(templates(project)).status_code == 403
        assert create_template(denied, project).status_code == 403
        assert denied.get(f"{templates(project)}{template['id']}/apply/").status_code == 403
    assert session_client.get(f"{templates(project)}{template['id']}/apply/").status_code == 200
    _, type_, _, (prop, _) = property_setup(project)
    prefill = {"type_id": str(type_.id), "issue_property_values": {str(prop.id): 1}}
    assert create_template(session_client, project, prefill=prefill).status_code == 201
    db.IssueProperty.objects.filter(pk=prop.id).update(is_active=False)
    assert create_template(session_client, project, prefill=prefill).status_code == 400
    db.IssueProperty.objects.filter(pk=prop.id).update(is_active=True)
    db.IssueTypeIssueProperty.objects.filter(issue_property=prop).delete()
    assert create_template(session_client, project, prefill=prefill).status_code == 400
