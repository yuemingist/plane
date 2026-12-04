# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from datetime import UTC, datetime
from types import SimpleNamespace

import pytest

from plane.utils.page_access_fence import PageFenceError
from plane.utils.page_exports import asset_reference, build_html, content_type
from plane.utils.page_versions import changed_block_ids, diff_changes, window_end

pytestmark = pytest.mark.unit


def json_doc(*items):
    return {
        "type": "doc",
        "content": [
            {"type": "paragraph", "attrs": {"data-id": key}, "content": [{"type": "text", "text": text}]}
            for key, text in items
        ],
    }


def snapshot(*items):
    return {"description_json": json_doc(*items), "title": "Title", "description_html": ""}


def test_version_uses_stable_block_identity_for_move_and_does_not_attribute_duplicate_ids():
    left = snapshot(("one", "第一段"), ("two", "第二段"))
    right = snapshot(("two", "第二段"), ("one", "第一段"))
    changes, limited = diff_changes(left, right)
    assert not limited
    assert {(row["block_id"], row["op"], row["_stable"]) for row in changes} == {
        ("one", "move", True),
        ("two", "move", True),
    }
    duplicate = json_doc(("one", "two"), ("one", "three"))
    assert changed_block_ids(duplicate, duplicate) == []


def test_version_text_budget_downgrades_and_document_budget_refuses():
    changes, limited = diff_changes(snapshot(("one", "A " * 500)), snapshot(("one", "B " * 500)))
    assert limited and changes[0]["op"] == "update" and "segments" not in changes[0]
    with pytest.raises(PageFenceError) as exc:
        diff_changes(snapshot(*[(str(i), "x") for i in range(2001)]), snapshot())
    assert exc.value.status_code == 413


def test_notification_boundaries_match_the_duration_for_each_class():
    at = datetime(2026, 12, 3, 10, 2, 59, 1234, tzinfo=UTC)
    assert window_end(at, 60) == datetime(2026, 12, 3, 10, 3, tzinfo=UTC)
    assert window_end(at, 300) == datetime(2026, 12, 3, 10, 5, tzinfo=UTC)


@pytest.mark.parametrize(
    ("format", "count", "children", "mime"),
    [
        ("pdf", 1, False, "application/pdf"),
        ("html", 1, False, "application/zip"),
        ("markdown", 2, False, "application/zip"),
        ("pdf", 1, True, "application/zip"),
    ],
)
def test_export_zip_is_only_needed_for_multiple_pages_or_separate_assets(format, count, children, mime):
    job = SimpleNamespace(format=format, roots=list(range(count)), no_assets=False, include_children=children)
    assert content_type(job) == mime


def test_export_has_no_active_markup_hidden_titles_or_bearer_urls():
    raw = '<script>BAD</script><a href="https://example.invalid/token">Label</a><img src="http://localhost/" />'
    raw += '<issue-embed-component id="hidden">Secret title</issue-embed-component><columns><p>Column</p></columns>'
    raw += '<tabs><tab label="Second"><p>Body</p></tab></tabs><mermaid source="A --&gt; B"/>'

    class ExportAssets:
        job = SimpleNamespace(format="html")

        def read(self, value, *_args, **_kwargs):
            assert not asset_reference(value)
            return None

    rendered, assets = build_html(SimpleNamespace(description_html=raw), None, ExportAssets())
    assert not assets and "BAD" not in rendered and "Secret title" not in rendered and "example.invalid" not in rendered
    assert (
        "[Reference]" in rendered
        and "[Image]" in rendered
        and "Column" in rendered
        and "Second" in rendered
        and "A --&gt; B" in rendered
    )
