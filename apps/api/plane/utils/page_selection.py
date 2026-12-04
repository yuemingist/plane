# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import base64
import hashlib
import hmac
import json
import secrets
import time
from urllib.parse import urlparse

import requests
from django.conf import settings

from plane.utils.page_access_fence import PageFenceError


def resolve_page_selections(page, selections, *, strict=False):
    if not selections or not page.description_binary or not page.content_schema_version:
        return [False] * len(selections)
    url = settings.PAGE_LIVE_INTERNAL_URL.rstrip("/") + "/internal/page-selection/"
    parsed = urlparse(url)
    secret = settings.PAGE_LIVE_INTERNAL_SECRET
    if not secret or parsed.scheme not in ("http", "https") or not parsed.netloc:
        if strict:
            raise PageFenceError(503, "page_selection_unavailable")
        return [False] * len(selections)
    body = json.dumps(
        {"binary": base64.b64encode(page.description_binary).decode(), "selections": selections, "strict": strict},
        separators=(",", ":"),
        ensure_ascii=False,
    ).encode()
    now = str(int(time.time()))
    nonce = secrets.token_hex(16)
    payload = "\n".join(["POST", parsed.path, now, nonce, hashlib.sha256(body).hexdigest()])
    signature = hmac.digest(secret.encode(), payload.encode(), "sha256").hex()
    try:
        response = requests.post(
            url,
            data=body,
            headers={"Content-Type": "application/json", "Authorization": f"PageLive {now}:{nonce}:{signature}"},
            timeout=(0.4, 1.5),
            allow_redirects=False,
        )
        if response.status_code == 200:
            valid = response.json()["attached"]
            if (
                isinstance(valid, list)
                and len(valid) == len(selections)
                and all(isinstance(value, bool) for value in valid)
            ):
                return valid
    except (requests.RequestException, ValueError, KeyError, TypeError):
        pass
    if strict:
        raise PageFenceError(503, "page_selection_unavailable")
    return [False] * len(selections)
