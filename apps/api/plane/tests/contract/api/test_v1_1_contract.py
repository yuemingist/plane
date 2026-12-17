# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import json
from unittest.mock import patch
from uuid import uuid4

import pytest
from rest_framework.permissions import IsAuthenticated
from rest_framework.test import APIClient

from plane.api.rate_limit import ApiKeyRateThrottle
from plane.api.views.s4 import V1BulkArchiveIssuesEndpoint
from plane.app.permissions.project import ProjectEntityPermission
from plane.bgtasks.logger_task import log_to_postgres
from plane.db.models import (
    APIToken,
    Issue,
    IssueProperty,
    IssueType,
    IssueTypeIssueProperty,
    Label,
    Module,
    ModuleMember,
    Project,
    ProjectIssueType,
    ProjectMember,
    State,
    User,
    Workspace,
    WorkspaceMember,
)

pytestmark = pytest.mark.contract


@pytest.fixture
def project(workspace, create_user):
    project = Project.objects.create(
        name="Contract", identifier="CON", workspace=workspace, is_issue_type_enabled=True, module_view=True
    )
    ProjectMember.objects.create(project=project, workspace=workspace, member=create_user, role=20)
    State.objects.create(project=project, workspace=workspace, name="Todo", group="unstarted", default=True)
    return project


@pytest.fixture
def base(workspace, project):
    return f"/api/v1/workspaces/{workspace.slug}/projects/{project.id}"


def test_bridge_permissions_and_delete_body(api_key_client, workspace, project, base, create_user):
    permissions = V1BulkArchiveIssuesEndpoint().get_permissions()
    assert [type(p) for p in permissions] == [IsAuthenticated, ProjectEntityPermission]
    url = f"{base}/work-items/bulk-archive/"
    client = APIClient()
    client.force_login(create_user)
    assert client.post(url, {}, format="json").status_code in (401, 403)
    client.credentials(HTTP_X_API_KEY="invalid-key")
    assert client.post(url, {}, format="json").status_code in (401, 403)
    for role in (None, 5, 15):
        user = User.objects.create(username=f"member-{role}", email=f"member-{role}@example.com")
        WorkspaceMember.objects.create(workspace=workspace, member=user, role=role or 15)
        if role:
            ProjectMember.objects.create(project=project, workspace=workspace, member=user, role=role)
        client.credentials(HTTP_X_API_KEY=APIToken.objects.create(user=user, label="test").token)
        # Only a member reaches the handler's empty-list validation.
        assert client.post(url, {}, format="json").status_code == (400 if role == 15 else 403)
    issue = Issue.objects.create(project=project, workspace=workspace, name="Delete me")
    response = api_key_client.delete(f"{base}/work-items/bulk-delete/", {"issue_ids": [str(issue.id)]}, format="json")
    assert response.status_code == 200
    assert not Issue.objects.filter(pk=issue.id).exists()
    assert int(response["X-RateLimit-Remaining"]) >= 0
    assert int(response["X-RateLimit-Reset"]) > 0


def test_notification_shapes_and_cache(api_key_client, workspace):
    url = f"/api/v1/workspaces/{workspace.slug}/users/notifications/"
    plain = api_key_client.get(url)
    page = api_key_client.get(url, {"cursor": "10:0:0", "per_page": 10})
    assert isinstance(plain.data, list)
    assert isinstance(page.data["results"], list)
    assert page["Cache-Control"] == plain["Cache-Control"] == "private, no-store"
    assert "X-RateLimit-Remaining" in page


def test_bridge_preserves_retry_after(api_key_client, workspace, monkeypatch):
    monkeypatch.setattr(ApiKeyRateThrottle, "rate", "1/min")
    url = f"/api/v1/workspaces/{workspace.slug}/users/notifications/"
    assert api_key_client.get(url)["X-RateLimit-Remaining"] == "0"
    limited = api_key_client.get(url)
    assert limited.status_code == 429 and int(limited["Retry-After"]) > 0


def test_only_project_default_drives_required_properties_and_save(api_key_client, workspace, project, base):
    url = f"{base}/work-items/"
    old = IssueType.objects.create(workspace=workspace, name="Workspace default", is_default=True)
    ProjectIssueType.objects.create(project=project, issue_type=old)
    current = IssueType.objects.create(workspace=workspace, name="Project default")
    binding = ProjectIssueType.objects.create(project=project, issue_type=current, is_default=True)
    prop = IssueProperty.objects.create(
        project=project, name="Env", property_type="text", is_required=True, is_active=True
    )
    IssueTypeIssueProperty.objects.create(issue_type=current, issue_property=prop)
    missing = api_key_client.post(url, {"name": "Missing"}, format="json")
    assert missing.status_code == 400 and missing.data["properties"][0]["id"] == str(prop.id)
    data = {"name": "Created", "issue_property_values": {str(prop.id): "test"}}
    created = api_key_client.post(url, data, format="json")
    assert created.status_code == 201
    detail = f"{url}{created.data['id']}/"
    assert str(api_key_client.get(detail).data["type_id"]) == str(current.id)
    binding.delete()
    no_default = api_key_client.post(url, {"name": "No default"}, format="json")
    assert no_default.status_code == 201
    assert Issue.objects.get(pk=no_default.data["id"]).type_id is None
    assert api_key_client.patch(detail, {"type": str(current.id)}, format="json").status_code == 400


def test_explicit_state_type_rules_and_duplicate_external_id(api_key_client, workspace, project, base):
    url = f"{base}/work-items/"
    kind = IssueType.objects.create(workspace=workspace, name="Limited")
    binding = ProjectIssueType.objects.create(project=project, issue_type=kind, is_default=True)
    binding.states.add(State.objects.get(project=project, default=True))
    other = State.objects.create(project=project, workspace=workspace, name="Other", group="started")
    data = {"name": "Test", "state": str(other.id), "external_id": "ext-1", "external_source": "contract"}
    explicit = api_key_client.post(url, {**data, "type_id": str(kind.id)}, format="json")
    assert explicit.status_code == 400
    # A6 does not impose the combination check on an implicit default.
    created = api_key_client.post(url, data, format="json")
    assert created.status_code == 201
    duplicate = api_key_client.post(url, data, format="json")
    assert duplicate.status_code == 409 and duplicate.data["id"] == str(created.data["id"])


def test_type_aliases_scope_switch_and_null(api_key_client, workspace, project, base, create_user):
    url = f"{base}/work-items/"
    first, second, other = [IssueType.objects.create(workspace=workspace, name=name) for name in ("A", "B", "C")]
    for kind in (first, second):
        ProjectIssueType.objects.create(project=project, issue_type=kind)
    another = Project.objects.create(workspace=workspace, name="Another", identifier="OTH")
    ProjectIssueType.objects.create(project=another, issue_type=other)
    foreign = Workspace.objects.create(owner=create_user, name="Foreign", slug="foreign")
    wrong = IssueType.objects.create(workspace=foreign, name="Foreign")
    ProjectIssueType.objects.create(project=project, issue_type=wrong)
    for invalid in (other.id, wrong.id, uuid4(), "bad"):
        assert api_key_client.post(url, {"name": "Bad", "type": str(invalid)}, format="json").status_code == 400
    data = {"name": "Item", "type": str(first.id), "type_id": str(first.id)}
    created = api_key_client.post(url, data, format="json")
    assert created.status_code == 201
    detail = f"{url}{created.data['id']}/"
    data["type_id"] = str(second.id)
    assert api_key_client.post(url, data, format="json").status_code == 400
    assert api_key_client.patch(detail, data, format="json").status_code == 400
    for payload, expected in (
        ({"name": "Rename"}, first.id),
        ({"type_id": str(second.id)}, second.id),
        ({"type": None}, None),
    ):
        assert api_key_client.patch(detail, payload, format="json").status_code == 200
        assert Issue.objects.get(pk=created.data["id"]).type_id == expected


def test_list_filters(api_key_client, project, workspace, create_user, base):
    url = f"{base}/work-items/"
    label = Label.objects.create(project=project, workspace=workspace, name="Label")
    state = State.objects.create(project=project, workspace=workspace, name="Doing", group="started")
    data = {
        "name": "Hit",
        "state": str(state.id),
        "priority": "high",
        "assignees": [str(create_user.id)],
        "labels": [str(label.id)],
    }
    hit = api_key_client.post(url, data, format="json")
    assert hit.status_code == 201
    parent = api_key_client.post(url, {"name": "Miss"}, format="json")
    assert parent.status_code == 201
    Issue.objects.filter(pk=hit.data["id"]).update(parent_id=parent.data["id"])
    assert len(api_key_client.get(url).data["results"]) == 2
    filters = {
        "state": f"{uuid4()},{state.id}",
        "priority": "high",
        "assignee": str(create_user.id),
        "label": str(label.id),
    }
    for key, value in filters.items():
        result = api_key_client.get(url, {key: value})
        assert [row["id"] for row in result.data["results"]] == [hit.data["id"]]
        error = api_key_client.get(url, {key: "invalid"})
        assert error.status_code == 400 and key in error.data
    assert len(api_key_client.get(url, filters).data["results"]) == 1
    assert len(api_key_client.get(url, {**filters, "parent_id": parent.data["id"]}).data["results"]) == 1
    assert api_key_client.get(url, {**filters, "parent_id": str(uuid4())}).data["results"] == []
    assert api_key_client.get(url, {"state": str(uuid4())}).data["results"] == []
    assert api_key_client.get(url, {"state": f"{state.id},bad"}).status_code == 400


def test_module_patch_projection_and_members(api_key_client, project, create_user, base):
    module = Module.objects.create(project=project, name="Module")
    ModuleMember.objects.create(project=project, module=module, member=create_user)
    url = f"{base}/modules/{module.id}/"
    renamed = api_key_client.patch(url, {"name": "Renamed"}, format="json")
    assert renamed.status_code == 200
    assert str(renamed.data["id"]) == str(module.id) and str(renamed.data["project"]) == str(project.id)
    assert renamed.data["updated_at"] and renamed.data["name"] == "Renamed"
    assert renamed.data["members"] == [str(create_user.id)]
    assert ModuleMember.objects.filter(module=module, member=create_user).exists()
    cleared = api_key_client.patch(url, {"members": []}, format="json")
    assert cleared.status_code == 200 and cleared.data["members"] == []
    assert not ModuleMember.objects.filter(module=module).exists()


def test_webhook_methods_and_minimal_audit(api_key_client, workspace, api_token, monkeypatch):
    monkeypatch.setattr("plane.app.serializers.webhook.validate_url", lambda url, **kw: "93.184.216.34")
    url = f"/api/v1/workspaces/{workspace.slug}/webhooks/"
    data = {"url": "https://example.com/body-marker", "is_active": False, "issue": True}
    with (
        patch("plane.middleware.logger.process_logs.delay") as enqueue,
        patch("plane.middleware.logger.api_logger.info") as info,
    ):
        created = api_key_client.post(f"{url}?signed=query-marker", data, format="json", HTTP_X_CUSTOM="header-marker")
    assert created.status_code == 201
    audit = enqueue.call_args.kwargs["log_data"]
    assert set(audit) == {"path", "method", "token_identifier", "response_code", "headers"}
    assert "<str:slug>" in audit["path"] and audit["response_code"] == 201
    metrics = json.loads(audit["headers"])
    assert metrics["duration_ms"] >= 0 and metrics["request_bytes"] > 0 and metrics["response_bytes"] > 0
    for marker in (
        workspace.slug,
        "query-marker",
        "body-marker",
        "header-marker",
        created.data["secret_key"],
        api_token.token,
    ):
        assert marker not in str((enqueue.call_args_list, info.call_args_list))
    assert log_to_postgres(audit)
    detail = f"{url}{created.data['id']}/"
    for path, verbs in ((url, {"GET", "POST"}), (detail, {"GET", "PATCH", "DELETE"})):
        assert api_key_client.get(path).status_code == 200
        assert api_key_client.head(path).status_code == 200
        assert set(api_key_client.options(path)["Allow"].split(", ")) == verbs | {"HEAD", "OPTIONS"}
        for verb in {"POST", "PATCH", "DELETE", "PUT"} - verbs:
            assert api_key_client.generic(verb, path).status_code == 405
    assert api_key_client.patch(detail, {"issue": False}, format="json").status_code == 200
    assert api_key_client.delete(detail).status_code == 204
