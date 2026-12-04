# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from types import SimpleNamespace
from uuid import uuid4

import pytest

from plane.utils.page_access_fence import PageFenceError
from plane.utils.page_asset_access import valid_page_asset_prefix
from plane.utils.page_document_schema import inspect_page_document, mask_legacy_references, mask_reference_json
from plane.utils.page_exports import build_html
from plane.utils.page_versions import blocks
from time import monotonic

pytestmark = pytest.mark.unit


@pytest.mark.parametrize(
    "mime, payload, expected",
    [
        ("video/mp4", b"\x00\x00\x00\x18ftypmp42", True),
        ("video/mp4", b"<html>not a video", False),
        ("video/webm", b"\x1a\x45\xdf\xa3...webm", True),
        ("video/webm", b"\x1a\x45\xdf\xa3...matroska", False),
        ("image/svg+xml", b"<svg></svg>", False),
        ("application/pdf", b"%PDF-1.7", True),
        ("text/plain", b"plain\x00text", False),
    ],
)
def test_page_asset_content_prefix(mime, payload, expected):
    assert valid_page_asset_prefix(mime, payload) is expected


def test_html_projection_requires_the_same_opaque_ref_and_safe_attributes():
    ref = str(uuid4())
    doc = {"type": "doc", "content": [{"type": "page-embed-component", "attrs": {"ref_id": ref, "kind": "page"}}]}
    html = f'<page-embed-component data-ref-id="{ref}" data-kind="page"></page-embed-component>'
    assert inspect_page_document(doc, html, 2)[0] == html
    with pytest.raises(PageFenceError):
        inspect_page_document(doc, html.replace(ref, str(uuid4())), 2)
    with pytest.raises(PageFenceError):
        inspect_page_document(doc, html, 1)
    with pytest.raises(PageFenceError):
        inspect_page_document(doc, html + '<img src="x" onerror="bad()">', 2)
    with pytest.raises(PageFenceError):
        inspect_page_document(doc, html.replace("data-kind", "project_identifier"), 2)


def test_safe_historic_reference_and_diff_placeholder():
    ref = str(uuid4())
    opaque = f'<issue-embed-component data-ref-id="{ref}" data-kind="issue"></issue-embed-component>'
    raw = (
        '<issue-embed-component entity_identifier="legacy-id" project_identifier="secret">'
        "target name</issue-embed-component>"
    )
    assert mask_legacy_references(opaque) == opaque
    assert mask_legacy_references(raw) == "<p>[Reference]</p>"
    assert mask_legacy_references(opaque, include_opaque=True) == "<p>[Reference]</p>"
    node = {
        "type": "issue-embed-component",
        "attrs": {"ref_id": ref, "kind": "issue", "entity_identifier": "legacy-id"},
    }
    assert "legacy-id" not in str(mask_reference_json(node))
    canonical = {
        "type": "doc",
        "content": [
            {"type": "issue-embed-component", "attrs": {"ref_id": ref, "kind": "issue"}},
            {"type": "mermaidComponent", "attrs": {"code": "graph TD\nA-->B"}},
            {"type": "paragraph", "content": [{"type": "equationInline", "attrs": {"latex": "x^2"}}]},
        ],
    }
    assert [b["text"] for b in blocks(canonical, monotonic() + 1)] == ["[Reference]", "graph TD\nA-->B", "x^2"]


@pytest.mark.parametrize("format", ["markdown", "html", "pdf"])
def test_rich_export_has_static_layout_text_and_only_fixed_reference_placeholders(format):
    ref = str(uuid4())
    raw = (
        '<div data-type="columns" data-columns="2"><div data-type="column"><p>Left</p></div>'
        '<div data-type="column"><p>Right</p></div></div>'
        '<div data-type="tabs" data-active-index="0">'
        '<div data-type="tab" data-label="First"><p>First tab text</p></div>'
        '<div data-type="tab" data-label="Inactive"><p>Also exported</p></div></div>'
        '<div data-type="mermaid" data-code="graph TD&#10;A --&gt; B"><pre>Raw fallback unused</pre></div>'
        '<p>With <span data-type="equation-inline" data-latex="x^2">x^2</span></p>'
        f'<div data-type="video" data-asset-id="{ref}" data-caption="secret caption"></div>'
        f'<issue-embed-component data-ref-id="{ref}" data-kind="issue"></issue-embed-component>'
    )

    class NoAssets:
        job = SimpleNamespace(format=format)

        def read(self, *args, **kwargs):
            return None

    safe, images = build_html(SimpleNamespace(description_html=raw), None, NoAssets())
    assert safe.index("Left") < safe.index("Right") < safe.index("First tab text") < safe.index("Also exported")
    assert "<h3>Inactive</h3>" in safe
    assert "<pre><code>graph TD\nA --&gt; B</code></pre>" in safe
    assert "<code>x^2</code>" in safe
    assert "\\[Reference\\]" in safe if format == "markdown" else "[Reference]" in safe
    assert ref not in safe and "secret caption" not in safe and not images
