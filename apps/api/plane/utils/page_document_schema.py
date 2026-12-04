# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import re
from uuid import UUID

import nh3
from bs4 import BeautifulSoup, NavigableString

from plane.utils.content_validator import (
    ALLOWED_TAGS,
    ATTRIBUTES,
    SAFE_PROTOCOLS,
    _compute_html_sanitization_diff,
    validate_html_content,
)
from plane.utils.page_access_fence import PageFenceError

REF_TYPES = {"issue-embed-component": "issue", "page-embed-component": "page"}
REF_FIELDS = {"ref_id", "kind", "block_id"}
REF_HTML_FIELDS = {"data-ref-id", "data-kind", "data-block-id"}
REF_FALLBACK = {"issue-embed-component": "Work item reference", "page-embed-component": "Page reference"}
LEGACY_REF_TAGS = {"issue-embed", "work-item-embed", "page-embed"}
DIRECT_MENTIONS = ("issue", "page", "work-item", "work_item")
ASSET_TYPES = {"attachmentComponent": "attachment", "videoComponent": "video"}
RICH_HTML = {
    "columns": ("columns", "data-columns", "columns"),
    "column": ("column", None, None),
    "tabs": ("tabs", "data-active-index", "activeIndex"),
    "tab": ("tab", "data-label", "label"),
    "attachmentComponent": ("attachment", "data-asset-id", "asset_id"),
    "videoComponent": ("video", "data-asset-id", "asset_id"),
    "mermaidComponent": ("mermaid", "data-code", "code"),
    "equationBlock": ("equation-block", "data-latex", "latex"),
    "equationInline": ("equation-inline", "data-latex", "latex"),
}
HTML_TYPES = {value[0]: (node, *value[1:]) for node, value in RICH_HTML.items()}
RICH_ATTRIBUTES = {
    "data-columns",
    "data-active-index",
    "data-label",
    "data-asset-id",
    "data-caption",
    "data-code",
    "data-latex",
}
UUID_PATTERN = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\Z")
BLOCK_ID = re.compile(r"[A-Za-z0-9_-]{1,200}\Z")


def schema_version(value):
    if type(value) is not int or value not in (1, 2):
        raise PageFenceError(400, "invalid_schema_version")
    return value


def require_client_schema(required, capable):
    if (required or 1) > capable:
        raise PageFenceError(409, "page_schema_upgrade_required", required_schema_version=required)


def schema_uuid(value):
    if not isinstance(value, str) or not UUID_PATTERN.fullmatch(value):
        raise PageFenceError(400, "invalid_document")
    return UUID(value)


def inspect_body(body):
    """Walk the Live-authenticated PM projection; return schema 2's bindings for API ACL checks.

    The Yjs decoder and PM grammar live in the shared editor schema used by Live. The API
    separately gates schema and associations and verifies that sanitizing HTML preserves them.
    """
    if body.get("type") != "doc":
        raise PageFenceError(400, "invalid_document")
    projections, refs, assets = [], {}, {}
    todo = [(body, 0)]
    count = 0
    while todo:
        node, level = todo.pop()
        count += 1
        if count > 10_000 or level > 32 or not isinstance(node, dict):
            raise PageFenceError(400, "invalid_document")
        kind, attrs, children = node.get("type"), node.get("attrs", {}), node.get("content", [])
        if not isinstance(kind, str) or not isinstance(attrs, dict) or not isinstance(children, list):
            raise PageFenceError(400, "invalid_document")
        if kind == "mention" and attrs.get("entity_name") in DIRECT_MENTIONS:
            raise PageFenceError(400, "invalid_document")
        if kind in REF_TYPES:
            if set(attrs) - REF_FIELDS or children:
                raise PageFenceError(400, "invalid_document")
            ref = schema_uuid(attrs.get("ref_id"))
            block = attrs.get("block_id")
            if attrs.get("kind") != REF_TYPES[kind] or (
                block is not None and (not isinstance(block, str) or not BLOCK_ID.fullmatch(block))
            ):
                raise PageFenceError(400, "invalid_document")
            if refs.setdefault(ref, REF_TYPES[kind]) != REF_TYPES[kind]:
                raise PageFenceError(400, "invalid_document")
            projections.append((kind, str(ref), attrs["kind"], block))
        elif kind in RICH_HTML:
            node_type, _, key = RICH_HTML[kind]
            value = attrs.get(key) if key else None
            detail = attrs.get("caption") if kind in ASSET_TYPES else None
            projections.append((kind, str(value) if type(value) is int else value, detail))
            if kind in ASSET_TYPES:
                if value is not None:
                    assets.setdefault(schema_uuid(value), set()).add(node_type)
        todo.extend((child, level + 1) for child in reversed(children))
    return projections, refs, assets


def has_only_ref_fallback(node):
    return not node.contents or (
        len(node.contents) == 1
        and type(node.contents[0]) is NavigableString
        and node.contents[0] == REF_FALLBACK[node.name]
    )


def html_projection(html):
    out = []
    for node in BeautifulSoup(html, "html.parser").find_all(True):
        if node.name in REF_TYPES:
            out.append((node.name, node.get("data-ref-id"), node.get("data-kind"), node.get("data-block-id")))
            if set(node.attrs) - REF_HTML_FIELDS or not has_only_ref_fallback(node):
                raise PageFenceError(400, "invalid_document")
        elif node.get("data-type") in HTML_TYPES:
            kind, key, _ = HTML_TYPES[node["data-type"]]
            out.append(
                (kind, node.get(key) if key else None, node.get("data-caption") if kind in ASSET_TYPES else None)
            )
    return out


def inspect_page_document(body, html, version):
    projections, refs, assets = inspect_body(body)
    if version == 1:
        valid, _, clean = validate_html_content(html)
        if not valid or projections or html_projection(html):
            raise PageFenceError(400, "invalid_document")
        return clean if clean is not None else html, refs, assets
    if html_projection(html) != projections:
        raise PageFenceError(400, "invalid_document")
    # Dedicated policy; legacy HTML entry points do not gain rich-node or opaque-ref permissions.
    attrs = {
        **ATTRIBUTES,
        "div": {*ATTRIBUTES.get("div", ()), *RICH_ATTRIBUTES},
        "span": {*ATTRIBUTES.get("span", ()), "data-latex"},
        **{tag: REF_HTML_FIELDS for tag in REF_TYPES},
    }
    cleaned = nh3.clean(html, tags=ALLOWED_TAGS | REF_TYPES.keys(), attributes=attrs, url_schemes=SAFE_PROTOCOLS)
    removed = _compute_html_sanitization_diff(html, cleaned)
    if html_projection(cleaned) != projections or removed["removed_tags"] or removed["removed_attributes"]:
        raise PageFenceError(400, "invalid_document")
    return cleaned, refs, assets


def mask_legacy_references(html, *, include_opaque=False):
    """Legacy HTML may contain unrestricted raw target fields. Only opaque nodes may survive."""
    if not html or not re.search(r"issue-embed|work-item-embed|page-embed|mention-component", html, re.I):
        return html
    soup = BeautifulSoup(html, "html.parser")
    replaced = False
    for tag in soup.find_all([*REF_TYPES, *LEGACY_REF_TAGS, "mention-component"]):
        if tag.name in REF_TYPES:
            if (
                not include_opaque
                and UUID_PATTERN.fullmatch(tag.get("data-ref-id", ""))
                and tag.get("data-kind") == REF_TYPES[tag.name]
                and not (set(tag.attrs) - REF_HTML_FIELDS)
                and has_only_ref_fallback(tag)
            ):
                continue
        elif tag.name == "mention-component" and tag.get("entity_name") not in DIRECT_MENTIONS:
            continue
        replaced = True
        if tag.name in REF_TYPES or tag.name in LEGACY_REF_TAGS:
            placeholder = soup.new_tag("p")
            placeholder.string = "[Reference]"
            tag.replace_with(placeholder)
        else:
            tag.replace_with("[Reference]")
    return str(soup) if replaced else html


def mask_reference_json(node, *, include_opaque=False):
    if not isinstance(node, dict):
        return node
    kind = node.get("type")
    attrs = node.get("attrs") if isinstance(node.get("attrs"), dict) else {}
    if kind == "mention" and attrs.get("entity_name") in DIRECT_MENTIONS:
        return {"type": "text", "text": "[Reference]"}
    if kind in REF_TYPES and (
        include_opaque
        or not isinstance(attrs.get("ref_id"), str)
        or not UUID_PATTERN.fullmatch(attrs["ref_id"])
        or attrs.get("kind") != REF_TYPES[kind]
        or set(attrs) - REF_FIELDS
    ):
        return {"type": "paragraph", "content": [{"type": "text", "text": "[Reference]"}]}
    if isinstance(node.get("content"), list):
        return {**node, "content": [mask_reference_json(c, include_opaque=include_opaque) for c in node["content"]]}
    return node
