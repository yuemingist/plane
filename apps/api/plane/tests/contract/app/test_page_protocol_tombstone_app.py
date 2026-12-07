# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import hashlib
import hmac
import json
import secrets
import time
from uuid import uuid4

import pytest
from rest_framework.test import APIClient

from plane.app.views.page.protocol import schema_v2_deployment_ready
from plane.db.models import LiveNodeRegistration


def _post_live(client, secret, action, boot_id, payload):
    path = f"/api/internal/live/v1/nodes/{action}/"
    body = json.dumps(payload, separators=(",", ":")).encode()
    timestamp = str(int(time.time()))
    nonce = secrets.token_hex(16)
    signed = "\n".join(
        (
            "POST",
            path,
            timestamp,
            nonce,
            str(boot_id),
            hashlib.sha256(b"").hexdigest(),
            hashlib.sha256(body).hexdigest(),
        )
    )
    signature = hmac.digest(secret.encode(), signed.encode(), "sha256").hex()
    return client.post(
        path,
        data=body,
        content_type="application/json",
        HTTP_X_LIVE_TIME=timestamp,
        HTTP_X_LIVE_NONCE=nonce,
        HTTP_X_LIVE_BOOT=str(boot_id),
        HTTP_X_LIVE_SIGNATURE=signature,
    )


@pytest.mark.contract
@pytest.mark.django_db
def test_retire_before_register_persists_tombstone_and_blocks_late_register(settings):
    settings.PAGE_LIVE_INTERNAL_SECRET = "explicit-isolated-unit-test-key-only"
    settings.PAGE_LIVE_DEPLOYMENT = "test-tombstone"
    client = APIClient()

    # Keep an existing v2 node registered so we verify schema_v2_deployment_ready() stays unpolluted.
    healthy_boot = uuid4()
    LiveNodeRegistration.objects.create(boot_id=healthy_boot, deployment="test-tombstone", schema_version=2)
    assert schema_v2_deployment_ready() is True

    # 1. Uncertain client times out on register and calls nodes/retire before register reaches the server.
    boot_id = uuid4()
    retire_res = _post_live(client, settings.PAGE_LIVE_INTERNAL_SECRET, "retire", boot_id, {})
    assert retire_res.status_code == 204
    tombstone = LiveNodeRegistration.objects.get(pk=boot_id)
    assert tombstone.deployment == "test-tombstone"
    assert tombstone.retired_at is not None
    assert not LiveNodeRegistration.objects.filter(pk=boot_id, retired_at__isnull=True).exists()
    assert schema_v2_deployment_ready() is True

    # 2. Late nodes/register for the retired boot_id must be rejected with 404.
    late_register = _post_live(
        client,
        settings.PAGE_LIVE_INTERNAL_SECRET,
        "register",
        boot_id,
        {"boot_id": str(boot_id), "protocol": 2, "schema_version": 2},
    )
    assert late_register.status_code == 404
    assert not LiveNodeRegistration.objects.filter(pk=boot_id, retired_at__isnull=True).exists()
    assert schema_v2_deployment_ready() is True


@pytest.mark.contract
@pytest.mark.django_db
def test_retire_is_idempotent_and_scoped_by_deployment(settings):
    settings.PAGE_LIVE_INTERNAL_SECRET = "explicit-isolated-unit-test-key-only"
    settings.PAGE_LIVE_DEPLOYMENT = "test-tombstone-scope"
    client = APIClient()

    boot_id = uuid4()
    reg_res = _post_live(
        client,
        settings.PAGE_LIVE_INTERNAL_SECRET,
        "register",
        boot_id,
        {"boot_id": str(boot_id), "protocol": 2, "schema_version": 2},
    )
    assert reg_res.status_code == 204
    assert LiveNodeRegistration.objects.get(pk=boot_id).retired_at is None

    assert _post_live(client, settings.PAGE_LIVE_INTERNAL_SECRET, "retire", boot_id, {}).status_code == 204
    assert LiveNodeRegistration.objects.get(pk=boot_id).retired_at is not None
    assert _post_live(client, settings.PAGE_LIVE_INTERNAL_SECRET, "retire", boot_id, {}).status_code == 204

    foreign_boot = uuid4()
    LiveNodeRegistration.objects.create(boot_id=foreign_boot, deployment="other-deployment", schema_version=2)
    assert _post_live(client, settings.PAGE_LIVE_INTERNAL_SECRET, "retire", foreign_boot, {}).status_code == 404
    assert LiveNodeRegistration.objects.get(pk=foreign_boot).retired_at is None
