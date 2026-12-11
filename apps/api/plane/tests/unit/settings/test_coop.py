# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""COOP must not be emitted on untrustworthy plain-HTTP installations."""

import importlib

import pytest

from django.core.management import call_command
from django.test import override_settings

from plane.settings import common


@pytest.fixture
def load_coop(monkeypatch):
    def load(url, override=None):
        if url is None:
            monkeypatch.delenv("WEB_URL", raising=False)
        else:
            monkeypatch.setenv("WEB_URL", url)
        if override is None:
            monkeypatch.delenv("SECURE_CROSS_ORIGIN_OPENER_POLICY", raising=False)
        else:
            monkeypatch.setenv("SECURE_CROSS_ORIGIN_OPENER_POLICY", override)
        return importlib.reload(common).SECURE_CROSS_ORIGIN_OPENER_POLICY

    yield load
    monkeypatch.undo()
    importlib.reload(common)


@pytest.mark.unit
@pytest.mark.parametrize(
    "url, expected",
    [
        (None, None),
        ("", None),
        ("http://119.29.166.66", None),
        ("http://localhost:3000", None),
        ("https://plane.example.com", "same-origin"),
        ("HTTPS://plane.example.com", "same-origin"),
    ],
)
def test_policy_follows_web_url(load_coop, url, expected):
    assert load_coop(url) == expected


@pytest.mark.unit
@pytest.mark.parametrize("override", ["auto", " AUTO ", "Auto", "\taUtO\n"])
@pytest.mark.parametrize("url, expected", [("https://plane.example.com", "same-origin"), ("http://localhost", None)])
def test_auto_policy_follows_scheme_without_warning(load_coop, caplog, url, expected, override):
    policy = load_coop(url, override)
    assert policy == expected
    assert "Invalid SECURE_CROSS_ORIGIN_OPENER_POLICY" not in caplog.text
    with override_settings(SECURE_CROSS_ORIGIN_OPENER_POLICY=policy):
        call_command("check")


@pytest.mark.unit
@pytest.mark.parametrize("override", ["same-origin", "same-origin-allow-popups", "unsafe-none", ""])
@pytest.mark.parametrize("url", ["http://119.29.166.66", "https://plane.example.com"])
def test_explicit_policy_overrides_scheme(load_coop, url, override):
    policy = load_coop(url, override)
    assert policy == (override or None)
    with override_settings(SECURE_CROSS_ORIGIN_OPENER_POLICY=policy):
        call_command("check")


@pytest.mark.unit
@pytest.mark.parametrize("invalid", ["invalid", "Same-Origin", " same-origin ", "null"])
@pytest.mark.parametrize("url, expected", [("https://plane.example.com", "same-origin"), ("http://localhost", None)])
def test_invalid_policy_falls_back_and_passes_check(load_coop, caplog, url, expected, invalid):
    policy = load_coop(url, invalid)
    assert policy == expected
    assert "Invalid SECURE_CROSS_ORIGIN_OPENER_POLICY" in caplog.text
    with override_settings(SECURE_CROSS_ORIGIN_OPENER_POLICY=policy):
        call_command("check")
