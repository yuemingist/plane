# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from uuid import uuid4

import pytest
from rest_framework import status
from rest_framework.test import APIClient

from plane.db.models import Profile, User

PROFILE_ME_URL = "/api/users/me/profile/"


def _make_user_with_profile(prefix: str) -> tuple[User, Profile]:
    unique_id = uuid4().hex[:8]
    user = User.objects.create(
        email=f"{prefix}-{unique_id}@plane.so",
        username=f"{prefix}_{unique_id}",
        first_name="Test",
        last_name=prefix,
    )
    profile = Profile.objects.create(user=user)
    return user, profile


@pytest.mark.contract
@pytest.mark.django_db
class TestStep05U05ProfilePreferences:
    def test_requires_authentication(self, api_client):
        get_resp = api_client.get(PROFILE_ME_URL)
        assert get_resp.status_code == status.HTTP_401_UNAUTHORIZED

        patch_resp = api_client.patch(
            PROFILE_ME_URL,
            {"submit_on_enter": True, "is_smooth_cursor_enabled": True, "calendar_show_weekends": False},
            format="json",
        )
        assert patch_resp.status_code == status.HTTP_401_UNAUTHORIZED

    def test_owner_can_read_and_update_preference_tri_state(self):
        user, profile = _make_user_with_profile("pref_owner")
        client = APIClient()
        client.force_authenticate(user=user)

        get_resp = client.get(PROFILE_ME_URL)
        assert get_resp.status_code == status.HTTP_200_OK, get_resp.data
        assert get_resp.data["is_smooth_cursor_enabled"] is False
        assert get_resp.data["submit_on_enter"] is False
        assert get_resp.data["calendar_show_weekends"] is None

        # Enable smooth cursor, enter-to-submit, and always-show weekends (True)
        resp_true = client.patch(
            PROFILE_ME_URL,
            {
                "is_smooth_cursor_enabled": True,
                "submit_on_enter": True,
                "calendar_show_weekends": True,
            },
            format="json",
        )
        assert resp_true.status_code == status.HTTP_200_OK, resp_true.data
        assert resp_true.data["is_smooth_cursor_enabled"] is True
        assert resp_true.data["submit_on_enter"] is True
        assert resp_true.data["calendar_show_weekends"] is True

        # Switch weekends to always-hide (False)
        resp_false = client.patch(
            PROFILE_ME_URL,
            {"calendar_show_weekends": False},
            format="json",
        )
        assert resp_false.status_code == status.HTTP_200_OK, resp_false.data
        assert resp_false.data["calendar_show_weekends"] is False

        # Switch weekends back to follow-view (None) and disable booleans
        resp_null = client.patch(
            PROFILE_ME_URL,
            {
                "is_smooth_cursor_enabled": False,
                "submit_on_enter": False,
                "calendar_show_weekends": None,
            },
            format="json",
        )
        assert resp_null.status_code == status.HTTP_200_OK, resp_null.data
        assert resp_null.data["is_smooth_cursor_enabled"] is False
        assert resp_null.data["submit_on_enter"] is False
        assert resp_null.data["calendar_show_weekends"] is None

        profile.refresh_from_db()
        assert profile.is_smooth_cursor_enabled is False
        assert profile.submit_on_enter is False
        assert profile.calendar_show_weekends is None

    @pytest.mark.parametrize(
        "payload",
        [
            {"submit_on_enter": None},
            {"submit_on_enter": "true"},
            {"submit_on_enter": "false"},
            {"submit_on_enter": 1},
            {"submit_on_enter": 0},
            {"submit_on_enter": "yes"},
            {"submit_on_enter": []},
            {"is_smooth_cursor_enabled": None},
            {"is_smooth_cursor_enabled": "true"},
            {"is_smooth_cursor_enabled": 1},
            {"calendar_show_weekends": "true"},
            {"calendar_show_weekends": "false"},
            {"calendar_show_weekends": ""},
            {"calendar_show_weekends": "follow_view"},
            {"calendar_show_weekends": 1},
            {"calendar_show_weekends": 0},
            {"calendar_show_weekends": {}},
        ],
    )
    def test_rejects_non_boolean_preference_values(self, payload):
        user, _profile = _make_user_with_profile("pref_invalid")
        client = APIClient()
        client.force_authenticate(user=user)

        resp = client.patch(PROFILE_ME_URL, payload, format="json")
        assert resp.status_code == status.HTTP_400_BAD_REQUEST, (payload, resp.data)

    def test_cross_user_isolation(self):
        user_a, profile_a = _make_user_with_profile("pref_user_a")
        user_b, profile_b = _make_user_with_profile("pref_user_b")

        client_a = APIClient()
        client_a.force_authenticate(user=user_a)

        # Attempting to target another user's id/user field must only read/update user_a's own profile
        resp = client_a.patch(
            PROFILE_ME_URL,
            {
                "id": str(profile_b.id),
                "user": str(user_b.id),
                "submit_on_enter": True,
                "calendar_show_weekends": False,
            },
            format="json",
        )
        assert resp.status_code == status.HTTP_200_OK, resp.data
        assert str(resp.data["user"]) == str(user_a.id)
        assert str(resp.data["id"]) == str(profile_a.id)

        profile_a.refresh_from_db()
        profile_b.refresh_from_db()
        assert profile_a.submit_on_enter is True
        assert profile_a.calendar_show_weekends is False
        assert profile_b.submit_on_enter is False
        assert profile_b.calendar_show_weekends is None
