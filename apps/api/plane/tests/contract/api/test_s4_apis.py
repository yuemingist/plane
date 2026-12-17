# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""Contract tests for S4 v1 APIs: work-item types, epics, workflows, custom properties, bulk ops, vote, branch, overview & SLA."""

from uuid import uuid4

import pytest
from rest_framework import status

from plane.db.models import APIToken, Issue, IssueRelation, Project, ProjectMember, State, User, WorkspaceMember

ADMIN, MEMBER, GUEST = 20, 15, 5
pytestmark = pytest.mark.contract


def _client(user):
    from rest_framework.test import APIClient

    token = APIToken.objects.create(user=user, label="s4-test")
    c = APIClient()
    c.credentials(HTTP_X_API_KEY=token.token)
    return c


def _setup_project(create_user, workspace, identifier="S4A"):
    project = Project.objects.create(name=f"Proj-{identifier}", identifier=identifier, workspace=workspace, created_by=create_user)
    WorkspaceMember.objects.get_or_create(workspace=workspace, member=create_user, defaults={"role": ADMIN})
    ProjectMember.objects.create(project=project, member=create_user, workspace=workspace, role=ADMIN, is_active=True)
    todo = State.objects.create(name="Todo", project=project, workspace=workspace, group="unstarted", default=True)
    doing = State.objects.create(name="Doing", project=project, workspace=workspace, group="started")
    done = State.objects.create(name="Done", project=project, workspace=workspace, group="completed")
    return project, todo, doing, done


def test_s4_1_types_epics_and_workflows_via_v1(db, create_user, workspace):
    project, todo, doing, done = _setup_project(create_user, workspace, "S41")
    uid = uuid4().hex[:6]
    guest = User.objects.create(email=f"g41-{uid}@plane.so", username=f"g41_{uid}")
    guest.set_password("pw")
    guest.save()
    WorkspaceMember.objects.create(workspace=workspace, member=guest, role=GUEST)
    ProjectMember.objects.create(project=project, member=guest, workspace=workspace, role=GUEST, is_active=True)

    c = _client(create_user)
    gc = _client(guest)
    base = f"/api/v1/workspaces/{workspace.slug}/projects/{project.id}"

    # Before enable: type list gated 403, workflows returns []
    assert c.get(f"{base}/work-item-types/").status_code == status.HTTP_403_FORBIDDEN
    assert c.get(f"{base}/workflows/").data == []

    assert gc.post(f"{base}/work-item-types/enable/", {}, format="json").status_code == status.HTTP_403_FORBIDDEN
    en = c.post(f"{base}/work-item-types/enable/", {}, format="json")
    assert en.status_code == status.HTTP_200_OK

    types = c.get(f"{base}/work-item-types/").data
    assert len(types) >= 2
    bug = c.post(f"{base}/work-item-types/", {"name": "Bug", "is_active": True}, format="json")
    assert bug.status_code in (status.HTTP_200_OK, status.HTTP_201_CREATED)
    bug_id = bug.data["id"]

    assert c.post(f"{base}/work-item-types/{bug_id}/mark-default/", {}, format="json").status_code == status.HTTP_200_OK
    st_put = c.put(f"{base}/work-item-types/{bug_id}/states/", {"state_ids": [str(todo.id), str(doing.id)]}, format="json")
    assert st_put.status_code == status.HTTP_200_OK
    assert set(st_put.data["state_ids"]) == {str(todo.id), str(doing.id)}

    # Epics CRUD & sub-issues
    epic = c.post(f"{base}/epics/", {"name": "S4 Epic"}, format="json")
    assert epic.status_code == status.HTTP_201_CREATED
    epic_id = epic.data["id"]
    assert len(c.get(f"{base}/epics/").data["results"]) == 1

    # Child task assigned to epic
    task = c.post(f"{base}/work-items/", {"name": "Child Task", "state": str(todo.id)}, format="json")
    assert task.status_code == status.HTTP_201_CREATED
    sub_res = c.post(f"{base}/epics/{epic_id}/issues/", {"sub_issue_ids": [task.data["id"]]}, format="json")
    assert sub_res.status_code == status.HTTP_200_OK

    # Workflows enable + transitions + disable + enable + history
    wf = c.post(f"{base}/workflows/", {}, format="json")
    assert wf.status_code in (status.HTTP_200_OK, status.HTTP_201_CREATED)
    wf_id = wf.data["id"]
    tr = c.put(
        f"{base}/workflows/{wf_id}/transitions/",
        {"transitions": [{"from_state": str(todo.id), "to_states": [str(doing.id)]}]},
        format="json",
    )
    assert tr.status_code == status.HTTP_200_OK
    # Disallowed Todo -> Done via v1 work-item PATCH
    denied = c.patch(f"{base}/work-items/{task.data['id']}/", {"state": str(done.id)}, format="json")
    assert denied.status_code == status.HTTP_400_BAD_REQUEST

    assert c.post(f"{base}/workflows/{wf_id}/disable/", {}, format="json").status_code == status.HTTP_200_OK
    assert c.post(f"{base}/workflows/{wf_id}/enable/", {}, format="json").status_code == status.HTTP_200_OK
    hist = c.get(f"{base}/workflows/{wf_id}/change-history/")
    assert hist.status_code == status.HTTP_200_OK
    assert len(hist.data["results"]) >= 3


def test_s4_2_custom_properties_and_relation_filters_via_v1(db, create_user, workspace):
    project, todo, _, _ = _setup_project(create_user, workspace, "S42")
    c = _client(create_user)
    base = f"/api/v1/workspaces/{workspace.slug}/projects/{project.id}"

    c.post(f"{base}/work-item-types/enable/", {}, format="json")
    types = c.get(f"{base}/work-item-types/").data
    task_type_id = next(t["id"] for t in types if not t["is_epic"])

    prop_req = c.post(
        f"{base}/issue-properties/",
        {"name": "Env", "property_type": "text", "is_required": True, "is_active": True, "settings": {"display_format": "single-line"}},
        format="json",
    )
    assert prop_req.status_code == status.HTTP_201_CREATED
    prop_id = str(prop_req.data["id"])

    prop_opt = c.post(
        f"{base}/issue-properties/",
        {
            "name": "Severity",
            "property_type": "option",
            "is_required": False,
            "is_active": True,
            "settings": {"is_multi": False, "options": [{"name": "P0"}, {"name": "P1"}]},
        },
        format="json",
    )
    assert prop_opt.status_code == status.HTTP_201_CREATED
    prop_opt_id = str(prop_opt.data["id"])
    opt_p0 = str(prop_opt.data["settings"]["options"][0]["id"])

    bind = c.post(
        f"{base}/work-item-types/{task_type_id}/properties/",
        {"property_ids": [prop_id, prop_opt_id]},
        format="json",
    )
    assert bind.status_code == status.HTTP_200_OK

    # Required enforced on v1 work-item create, passes when provided inline
    missing = c.post(f"{base}/work-items/", {"name": "NeedEnv", "type": str(task_type_id), "state": str(todo.id)}, format="json")
    assert missing.status_code == status.HTTP_400_BAD_REQUEST

    ok = c.post(
        f"{base}/work-items/",
        {
            "name": "HasEnv",
            "type": str(task_type_id),
            "state": str(todo.id),
            "issue_property_values": {prop_id: "prod", prop_opt_id: opt_p0},
        },
        format="json",
    )
    assert ok.status_code == status.HTTP_201_CREATED
    wi1 = str(ok.data["id"])

    vals = c.get(f"{base}/work-items/{wi1}/issue-property-values/")
    assert vals.status_code == status.HTTP_200_OK
    by_id = {str(v["property"]["id"]): v["value"] for v in vals.data}
    assert by_id[prop_id] == "prod"
    assert by_id[prop_opt_id] == opt_p0

    up = c.post(f"{base}/work-items/{wi1}/issue-property-values/", {"values": {prop_id: "staging"}}, format="json")
    assert up.status_code == status.HTTP_200_OK
    assert {str(v["property"]["id"]): v["value"] for v in up.data}[prop_id] == "staging"

    # Relation filtering on work-items list
    wi2_res = c.post(
        f"{base}/work-items/",
        {"name": "BlockerItem", "type": str(task_type_id), "state": str(todo.id), "issue_property_values": {prop_id: "dev"}},
        format="json",
    )
    wi2 = str(wi2_res.data["id"])
    rel = c.post(f"{base}/work-items/{wi1}/relations/", {"relation_type": "blocked_by", "issues": [wi2]}, format="json")
    assert rel.status_code == status.HTTP_201_CREATED

    filtered = c.get(f"{base}/work-items/?blocked_by={wi2}")
    assert filtered.status_code == status.HTTP_200_OK
    assert [str(r["id"]) for r in filtered.data["results"]] == [wi1]


def test_s4_3_bulk_vote_branch_overview_sla_via_v1(db, create_user, workspace):
    p1, todo1, _, done1 = _setup_project(create_user, workspace, "S43A")
    p2, _, _, _ = _setup_project(create_user, workspace, "S43B")
    c = _client(create_user)
    b1 = f"/api/v1/workspaces/{workspace.slug}/projects/{p1.id}"

    w1 = c.post(f"{b1}/work-items/", {"name": "Fix Login Auth Flow", "state": str(todo1.id)}, format="json").data
    w2 = c.post(f"{b1}/work-items/", {"name": "Copy Candidate", "state": str(done1.id)}, format="json").data

    # Branch name & overview
    br = c.get(f"{b1}/work-items/{w1['id']}/branch-name/")
    assert br.status_code == status.HTTP_200_OK
    assert br.data["branch_name"].startswith("s43a-")

    ov = c.get(f"{b1}/overview/")
    assert ov.status_code == status.HTTP_200_OK
    assert ov.data["project"]["identifier"] == "S43A"

    # Vote POST / GET / DELETE
    assert c.post(f"{b1}/work-items/{w1['id']}/vote/", {"vote": 1}, format="json").data["upvotes"] == 1
    assert c.get(f"{b1}/work-items/{w1['id']}/vote/").data["my_vote"] == 1
    assert c.delete(f"{b1}/work-items/{w1['id']}/vote/").data["upvotes"] == 0

    # SLA policy PUT/GET + work-item SLA GET
    sla_put = c.put(
        f"{b1}/sla/",
        {"enabled": True, "targets": {"urgent": {"response_hours": 1, "resolution_hours": 4}}},
        format="json",
    )
    assert sla_put.status_code == status.HTTP_200_OK
    assert sla_put.data["enabled"] is True
    assert c.get(f"{b1}/work-items/{w1['id']}/sla/").status_code == status.HTTP_200_OK

    # Bulk copy (duplicate), bulk edit, bulk archive, bulk transfer, bulk delete
    copied = c.post(f"{b1}/work-items/bulk-copy/", {"issue_ids": [w1["id"]]}, format="json")
    assert copied.status_code in (status.HTTP_200_OK, status.HTTP_201_CREATED)

    edited = c.post(f"{b1}/work-items/bulk-edit/", {"issue_ids": [w1["id"]], "fields": {"priority": "high"}}, format="json")
    assert edited.status_code == status.HTTP_200_OK

    archived = c.post(f"{b1}/work-items/bulk-archive/", {"issue_ids": [w2["id"]]}, format="json")
    assert archived.status_code == status.HTTP_200_OK

    transferred = c.post(
        f"{b1}/work-items/bulk-transfer/",
        {"issue_ids": [w1["id"]], "target_project_id": str(p2.id)},
        format="json",
    )
    assert transferred.status_code == status.HTTP_200_OK

    b2 = f"/api/v1/workspaces/{workspace.slug}/projects/{p2.id}"
    p2_items = c.get(f"{b2}/work-items/").data["results"]
    assert len(p2_items) == 1
    assert c.delete(f"{b2}/work-items/bulk-delete/", {"issue_ids": [p2_items[0]["id"]]}, format="json").status_code == status.HTTP_200_OK
