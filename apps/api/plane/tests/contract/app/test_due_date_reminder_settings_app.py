# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from uuid import uuid4

import pytest
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from plane.db.models import Project, ProjectDueDateReminderSetting
from plane.tests.factories import ProjectFactory, ProjectMemberFactory, UserFactory, WorkspaceMemberFactory

ADMIN, MEMBER, GUEST = 20, 15, 5

pytestmark = [pytest.mark.contract, pytest.mark.django_db]


def _settings_url(slug, project_id):
    return f"/api/workspaces/{slug}/projects/{project_id}/due-date-reminder-settings/"


def _client_for(workspace, project, *, workspace_role=MEMBER, project_role=None):
    user = UserFactory()
    if workspace_role is not None:
        WorkspaceMemberFactory(workspace=workspace, member=user, role=workspace_role, is_active=True)
    if project_role is not None:
        ProjectMemberFactory(project=project, member=user, role=project_role, is_active=True)
    client = APIClient()
    client.force_authenticate(user=user)
    return client, user


@pytest.fixture
def project(db, workspace, create_user):
    project = ProjectFactory(workspace=workspace, identifier="N03", network=0)
    ProjectMemberFactory(project=project, member=create_user, role=ADMIN, is_active=True)
    return project


class TestDueDateReminderSettingsContract:
    def test_unauthenticated_denied(self, workspace, project):
        client = APIClient()
        url = _settings_url(workspace.slug, project.id)
        assert client.get(url).status_code in (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN)
        assert client.patch(url, {"enabled": True}, format="json").status_code in (
            status.HTTP_401_UNAUTHORIZED,
            status.HTTP_403_FORBIDDEN,
        )

    def test_workspace_admin_cannot_bypass_private_or_non_admin_project(self, workspace, project):
        url = _settings_url(workspace.slug, project.id)

        # Workspace admin who is NOT a member of the private project
        non_member_ws_admin, _ = _client_for(workspace, project, workspace_role=ADMIN, project_role=None)
        assert non_member_ws_admin.get(url).status_code == status.HTTP_403_FORBIDDEN
        assert non_member_ws_admin.patch(url, {"enabled": True}, format="json").status_code == status.HTTP_403_FORBIDDEN

        # Workspace admin who is only a project MEMBER (not direct project ADMIN)
        member_ws_admin, _ = _client_for(workspace, project, workspace_role=ADMIN, project_role=MEMBER)
        assert member_ws_admin.get(url).status_code == status.HTTP_403_FORBIDDEN
        assert member_ws_admin.patch(url, {"enabled": True}, format="json").status_code == status.HTTP_403_FORBIDDEN

    @pytest.mark.parametrize("role", [MEMBER, GUEST])
    def test_project_member_and_guest_forbidden(self, workspace, project, role):
        client, _ = _client_for(workspace, project, workspace_role=role, project_role=role)
        url = _settings_url(workspace.slug, project.id)
        assert client.get(url).status_code == status.HTTP_403_FORBIDDEN
        assert client.patch(url, {"enabled": True}, format="json").status_code == status.HTTP_403_FORBIDDEN

    def test_direct_project_admin_can_read_and_update_with_validation(self, workspace, project):
        # Workspace member + direct project admin succeeds
        client, _ = _client_for(workspace, project, workspace_role=MEMBER, project_role=ADMIN)
        url = _settings_url(workspace.slug, project.id)

        # GET defaults without DB side effects
        get_resp = client.get(url)
        assert get_resp.status_code == status.HTTP_200_OK
        assert get_resp.data == {
            "enabled": False,
            "lead_days": 1,
            "in_app_enabled": True,
            "email_enabled": False,
        }
        assert not ProjectDueDateReminderSetting.objects.filter(project=project).exists()

        # Valid boundary lead_days = 1 and 7
        for days in (1, 7, 3):
            patch_resp = client.patch(
                url,
                {"enabled": True, "lead_days": days, "in_app_enabled": True, "email_enabled": True},
                format="json",
            )
            assert patch_resp.status_code == status.HTTP_200_OK
            assert patch_resp.data["lead_days"] == days
            assert patch_resp.data["enabled"] is True
            assert patch_resp.data["email_enabled"] is True

        # Disabling enabled preserves lead_days and channels
        disable_resp = client.patch(url, {"enabled": False}, format="json")
        assert disable_resp.status_code == status.HTTP_200_OK
        assert disable_resp.data == {
            "enabled": False,
            "lead_days": 3,
            "in_app_enabled": True,
            "email_enabled": True,
        }

        # Invalid lead_days and non-allowlist fields return 400
        for bad_payload in (
            {"lead_days": 0},
            {"lead_days": 8},
            {"lead_days": -1},
            {"lead_days": True},
            {"lead_days": 1.5},
            {"lead_days": "3"},
            {"enabled": "true"},
            {"workspace": str(workspace.id)},
            {"project": str(project.id)},
        ):
            bad_resp = client.patch(url, bad_payload, format="json")
            assert bad_resp.status_code == status.HTTP_400_BAD_REQUEST, bad_payload

    def test_archived_or_missing_project_rejected(self, workspace, project, create_user):
        client = APIClient()
        client.force_authenticate(user=create_user)
        assert client.get(_settings_url(workspace.slug, uuid4())).status_code == status.HTTP_403_FORBIDDEN

        Project.objects.filter(pk=project.id).update(archived_at=timezone.now())
        assert client.get(_settings_url(workspace.slug, project.id)).status_code == status.HTTP_403_FORBIDDEN
