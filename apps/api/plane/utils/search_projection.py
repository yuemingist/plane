# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import hashlib
import ipaddress
import re

from bs4 import BeautifulSoup, Comment, Doctype, NavigableString, ProcessingInstruction, Tag
from django.db import transaction

from plane.db.models import Issue, IssueComment, Page, SearchProjectionEntityType, SearchTextProjection
from plane.db.models.search_projection import SEARCH_PROJECTION_VERSION

# Only native prose containers and inline formatting tags are traversed.
# Reference nodes, mentions, links, media, hidden blocks, and unknown tags are dropped as whole subtrees.
ALLOWED_BLOCK_TAGS = frozenset({
    "p",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "li",
    "ul",
    "ol",
    "blockquote",
    "pre",
    "div",
    "section",
    "article",
    "header",
    "footer",
    "table",
    "thead",
    "tbody",
    "tfoot",
    "tr",
    "td",
    "th",
    "br",
    "hr",
})
ALLOWED_INLINE_TAGS = frozenset({
    "span",
    "strong",
    "b",
    "em",
    "i",
    "u",
    "s",
    "del",
    "strike",
    "code",
    "mark",
    "sub",
    "sup",
    "small",
})
ALLOWED_DATA_TYPES = frozenset({
    "paragraph",
    "heading",
    "bulletlist",
    "orderedlist",
    "tasklist",
    "taskitem",
    "blockquote",
    "codeblock",
    "horizontalrule",
    "callout",
    "columns",
    "column",
    "tabs",
    "tab",
    "table",
    "tablerow",
    "tablecell",
    "tableheader",
})
SENSITIVE_ATTRS = frozenset({
    "data-ref-id",
    "data-asset-id",
    "data-entity-id",
    "data-entity-identifier",
    "entity_identifier",
    "data-url",
    "href",
    "src",
})
CSS_COMMENT_RE = re.compile(r"/\*.*?\*/", re.S)
CSS_IMPORTANT_RE = re.compile(r"\s*!important\s*$", re.I)
CSS_ZERO_RE = re.compile(r"^[+-]?(?:0+(?:\.0+)?|\.0+)%?$")
CSS_ZERO_LEN_RE = re.compile(r"^(?:0+(?:\.0+)?|\.0+)(?:[a-z%]+)?$")
CSS_GLOBAL_KEYWORDS = frozenset({"inherit", "initial", "unset", "revert", "revert-layer"})
VALID_DISPLAY_VALUES = CSS_GLOBAL_KEYWORDS | frozenset({
    "none",
    "block",
    "inline",
    "inline-block",
    "flex",
    "inline-flex",
    "grid",
    "inline-grid",
    "table",
    "inline-table",
    "table-row",
    "table-cell",
    "table-column",
    "table-header-group",
    "table-footer-group",
    "table-row-group",
    "table-column-group",
    "table-caption",
    "list-item",
    "run-in",
    "contents",
    "flow-root",
    "block flow",
    "inline flow",
    "block flex",
    "inline flex",
    "block grid",
    "inline grid",
    "block flow-root",
    "inline flow-root",
})
VALID_VISIBILITY_VALUES = CSS_GLOBAL_KEYWORDS | frozenset({"visible", "hidden", "collapse"})
VALID_FONT_SIZE_KEYWORDS = CSS_GLOBAL_KEYWORDS | frozenset({
    "xx-small",
    "x-small",
    "small",
    "medium",
    "large",
    "x-large",
    "xx-large",
    "xxx-large",
    "smaller",
    "larger",
    "math",
})
CSS_OPACITY_RE = re.compile(r"^[+-]?(?:\d+(?:\.\d+)?|\.\d+)%?$")
CSS_FONT_SIZE_LEN_RE = re.compile(
    r"^(?:0+(?:\.0+)?|(?:\d+(?:\.\d+)?|\.\d+)(?:px|em|rem|pt|pc|in|cm|mm|q|ex|ch|lh|rlh|vw|vh|vmin|vmax|%))$"
)
HOST_AUTHORITY_RE = (
    r"(?:localhost"
    r"|(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}"
    r"|\[[0-9a-f:.]+\]"
    r"|(?:[a-z0-9-]+\.)+[a-z]{2,})"
)
BRACKETED_HOST_RE = re.compile(r"^(?:[a-z]+://|//)?\[([^\]]+)\]", re.I)
RAW_URL_RE = re.compile(
    r"(?i)"
    r"(?:(?:https?|ftp|file)://[^\s<>\"']+"
    r"|(?<![A-Za-z0-9_])(?:data|javascript|mailto|tel):[^\s<>\"']+"
    rf"|(?<![:A-Za-z0-9_/])//{HOST_AUTHORITY_RE}(?::\d+)?(?:[/?#][^\s<>\"']*)?"
    r"|(?<![A-Za-z0-9_.-])www\.(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:[/?#][^\s<>\"']*)?"
    rf"|(?<![A-Za-z0-9_./:-]){HOST_AUTHORITY_RE}(?::\d+(?:[/?#][^\s<>\"']*)?|[/?#][^\s<>\"']+))"
)
HORIZONTAL_SPACE_RE = re.compile(r"[ \t\r\f\v]+")


def _replace_raw_url(match: re.Match[str]) -> str:
    """Strip matched URLs while preserving invalid bracketed IPv6-like text."""
    token = match.group(0)
    bracket_match = BRACKETED_HOST_RE.match(token)
    if bracket_match:
        try:
            ipaddress.IPv6Address(bracket_match.group(1))
        except ValueError:
            return token
    return " "


def compute_html_sha256(html: str | None) -> str:
    """Return lowercase UTF-8 SHA-256 hex digest matching PG15 sha256(convert_to(html, 'UTF8'))."""
    return hashlib.sha256((html or "").encode("utf-8")).hexdigest()


def _is_valid_css_value(prop: str, val: str) -> bool:
    if prop == "display":
        return val in VALID_DISPLAY_VALUES
    if prop == "visibility":
        return val in VALID_VISIBILITY_VALUES
    if prop == "opacity":
        return val in CSS_GLOBAL_KEYWORDS or bool(CSS_OPACITY_RE.fullmatch(val))
    if prop == "font-size":
        return val in VALID_FONT_SIZE_KEYWORDS or bool(CSS_FONT_SIZE_LEN_RE.fullmatch(val))
    return False


def is_hidden_style(style: str | None) -> bool:
    """Evaluate cascaded inline CSS declarations, ignoring invalid property values."""
    if not style or not isinstance(style, str):
        return False
    cleaned = CSS_COMMENT_RE.sub("", style)
    resolved: dict[str, tuple[str, bool]] = {}
    for declaration in cleaned.split(";"):
        if ":" not in declaration:
            continue
        prop, val = declaration.split(":", 1)
        prop = prop.strip().lower()
        if prop not in ("display", "visibility", "opacity", "font-size"):
            continue
        raw_val = val.strip()
        is_important = bool(CSS_IMPORTANT_RE.search(raw_val))
        norm_val = " ".join(CSS_IMPORTANT_RE.sub("", raw_val).strip().lower().split())
        if not norm_val or not _is_valid_css_value(prop, norm_val):
            continue
        prev = resolved.get(prop)
        if prev is None or is_important or not prev[1]:
            resolved[prop] = (norm_val, is_important)

    if resolved.get("display", ("", False))[0] == "none":
        return True
    if resolved.get("visibility", ("", False))[0] in ("hidden", "collapse"):
        return True
    opacity = resolved.get("opacity", ("", False))[0]
    if opacity and (CSS_ZERO_RE.fullmatch(opacity) or (opacity.startswith("-") and opacity not in CSS_GLOBAL_KEYWORDS)):
        return True
    font_size = resolved.get("font-size", ("", False))[0]
    if font_size and CSS_ZERO_LEN_RE.fullmatch(font_size):
        return True
    return False


def is_hidden_node(tag: Tag) -> bool:
    """Return True if a tag hides its subtree via hidden, aria-hidden, or effective inline CSS."""
    if tag.has_attr("hidden"):
        return True
    aria_hidden = tag.get("aria-hidden")
    if isinstance(aria_hidden, str) and aria_hidden.strip().lower() == "true":
        return True
    return is_hidden_style(tag.get("style"))


def _is_hidden_or_sensitive(tag: Tag) -> bool:
    if is_hidden_node(tag):
        return True
    attr_keys = {k.lower() for k in tag.attrs}
    if attr_keys & SENSITIVE_ATTRS:
        return True
    data_type = tag.get("data-type")
    if isinstance(data_type, str) and data_type.strip().lower() not in ALLOWED_DATA_TYPES:
        return True
    return False


def _collect_block_chunks(node, chunks: list[str]) -> None:
    if isinstance(node, (Comment, Doctype, ProcessingInstruction)):
        return
    if isinstance(node, NavigableString):
        chunks.append(str(node))
        return
    if not isinstance(node, Tag):
        return

    name = (node.name or "").lower()
    if name != "[document]":
        if _is_hidden_or_sensitive(node):
            return
        if name not in ALLOWED_BLOCK_TAGS and name not in ALLOWED_INLINE_TAGS:
            return

    if name in ("br", "hr"):
        chunks.append("\n")
        return

    is_block = name in ALLOWED_BLOCK_TAGS
    if is_block:
        chunks.append("\n")
    for child in node.children:
        _collect_block_chunks(child, chunks)
    if is_block:
        chunks.append("\n")


def extract_safe_text(html: str | None) -> str:
    """Extract viewer-independent plain text from allowlisted HTML prose blocks only."""
    if not html:
        return ""
    soup = BeautifulSoup(html, "html.parser")
    chunks: list[str] = []
    _collect_block_chunks(soup, chunks)
    raw = "".join(chunks)
    lines = []
    for line in raw.splitlines():
        cleaned = RAW_URL_RE.sub(_replace_raw_url, line)
        cleaned = HORIZONTAL_SPACE_RE.sub(" ", cleaned).strip()
        if cleaned:
            lines.append(cleaned)
    return "\n".join(lines)


def is_persisted_html_projection_safe(raw_html: str | None, persisted_html: str | None) -> bool:
    """Return False if sanitization stripped hidden/embed/ref markers while leaving inner text behind."""
    if not raw_html:
        return not extract_safe_text(persisted_html)
    return extract_safe_text(raw_html) == extract_safe_text(persisted_html)


def _target_spec(instance):
    if isinstance(instance, Page):
        return SearchProjectionEntityType.PAGE, "page", instance.description_html
    if isinstance(instance, Issue):
        return SearchProjectionEntityType.ISSUE, "issue", instance.description_html
    if isinstance(instance, IssueComment):
        return SearchProjectionEntityType.ISSUE_COMMENT, "issue_comment", instance.comment_html
    raise TypeError(f"Unsupported projection target: {type(instance).__name__}")


def sync_search_projection(
    instance,
    *,
    trusted: bool = False,
    force: bool = False,
) -> SearchTextProjection:
    """Idempotently compute and persist the safe search projection from the authoritative persisted HTML."""
    entity_type, fk_field, html = _target_spec(instance)
    source_sha256 = compute_html_sha256(html)
    expected_safe_text = extract_safe_text(html) if trusted else ""
    lookup = {fk_field: instance}

    if not force:
        existing = SearchTextProjection.objects.filter(**lookup).first()
        if (
            existing is not None
            and existing.entity_type == entity_type
            and existing.workspace_id == instance.workspace_id
            and existing.projection_version == SEARCH_PROJECTION_VERSION
            and existing.source_sha256 == source_sha256
            and existing.safe_text == expected_safe_text
        ):
            return existing

    with transaction.atomic():
        projection, _ = SearchTextProjection.objects.update_or_create(
            **lookup,
            defaults={
                "workspace_id": instance.workspace_id,
                "entity_type": entity_type,
                "safe_text": expected_safe_text,
                "projection_version": SEARCH_PROJECTION_VERSION,
                "source_sha256": source_sha256,
            },
        )
    return projection


def sync_serializer_search_projection(instance, *, raw_html: str | None) -> SearchTextProjection:
    """Sync SearchTextProjection for serializer-validated HTML with fail-closed safety verification."""
    _, _, persisted_html = _target_spec(instance)
    trusted = is_persisted_html_projection_safe(raw_html, persisted_html)
    return sync_search_projection(instance, trusted=trusted)


PM_MAX_NODES = 10_000
PM_MAX_DEPTH = 32
PM_PROSE_BLOCK_NODES = frozenset({
    "doc",
    "paragraph",
    "heading",
    "bulletList",
    "orderedList",
    "listItem",
    "taskList",
    "taskItem",
    "blockquote",
    "codeBlock",
    "calloutComponent",
    "columns",
    "column",
    "tabs",
    "tab",
    "table",
    "tableRow",
    "tableCell",
    "tableHeader",
})
PM_LINE_BREAK_NODES = frozenset({"hardBreak", "horizontalRule"})
PM_OMITTED_NODES = frozenset({
    "issue-embed-component",
    "page-embed-component",
    "mention",
    "imageComponent",
    "image",
    "attachmentComponent",
    "videoComponent",
    "mermaidComponent",
    "equationBlock",
    "equationInline",
    "emoji",
    "headingsList",
})
PM_ALLOWED_MARKS = frozenset({
    "bold",
    "italic",
    "underline",
    "strike",
    "code",
    "textStyle",
    "customColor",
    "highlight",
    "subscript",
    "superscript",
    "link",
})


class _UnsafePMDocumentError(ValueError):
    """Raised when a ProseMirror JSON document contains unknown/invalid nodes or marks."""


def _validate_pm_marks(node: dict) -> bool:
    """Validate optional ProseMirror marks without risking TypeError; return True if marked as link."""
    marks = node.get("marks")
    if marks is None:
        return False
    if not isinstance(marks, list):
        raise _UnsafePMDocumentError
    is_link = False
    for mark in marks:
        if not isinstance(mark, dict):
            raise _UnsafePMDocumentError
        mark_attrs = mark.get("attrs")
        if mark_attrs is not None and not isinstance(mark_attrs, dict):
            raise _UnsafePMDocumentError
        mark_type = mark.get("type")
        if not isinstance(mark_type, str) or mark_type not in PM_ALLOWED_MARKS:
            raise _UnsafePMDocumentError
        if mark_type == "link":
            is_link = True
    return is_link


def _collect_pm_chunks(node, chunks: list[str], state: list[int], level: int) -> None:
    if level > PM_MAX_DEPTH or not isinstance(node, dict):
        raise _UnsafePMDocumentError
    state[0] += 1
    if state[0] > PM_MAX_NODES:
        raise _UnsafePMDocumentError

    node_type = node.get("type")
    if not isinstance(node_type, str):
        raise _UnsafePMDocumentError

    attrs = node.get("attrs")
    if attrs is not None and not isinstance(attrs, dict):
        raise _UnsafePMDocumentError

    children = node.get("content")
    if children is not None and not isinstance(children, list):
        raise _UnsafePMDocumentError

    is_link = _validate_pm_marks(node)

    if node_type == "text":
        text = node.get("text")
        if not isinstance(text, str) or children:
            raise _UnsafePMDocumentError
        if not is_link:
            chunks.append(text)
        return

    if "text" in node:
        raise _UnsafePMDocumentError

    if node_type in PM_LINE_BREAK_NODES:
        if children:
            raise _UnsafePMDocumentError
        chunks.append("\n")
        return

    if node_type in PM_OMITTED_NODES:
        if children:
            raise _UnsafePMDocumentError
        return

    if node_type not in PM_PROSE_BLOCK_NODES:
        raise _UnsafePMDocumentError

    is_doc = node_type == "doc"
    if not is_doc:
        chunks.append("\n")
    for child in children or ():
        _collect_pm_chunks(child, chunks, state, level + 1)
    if not is_doc:
        chunks.append("\n")


def extract_pm_safe_text(body) -> str | None:
    """Strictly validate ProseMirror JSON allowlist and extract normalized visible prose text."""
    if not isinstance(body, dict) or body.get("type") != "doc":
        return None
    chunks: list[str] = []
    try:
        _collect_pm_chunks(body, chunks, [0], 0)
    except (_UnsafePMDocumentError, TypeError):
        return None
    raw = "".join(chunks)
    lines = []
    for line in raw.splitlines():
        cleaned = RAW_URL_RE.sub(_replace_raw_url, line)
        cleaned = HORIZONTAL_SPACE_RE.sub(" ", cleaned).strip()
        if cleaned:
            lines.append(cleaned)
    return "\n".join(lines)


def is_page_v2_projection_safe(body, html: str | None) -> bool:
    """Verify schema-v2 Page JSON + HTML against strict allowlist, equivalence, and HTML safety policies."""
    if not isinstance(body, dict) or not isinstance(html, str):
        return False
    from plane.utils.page_document_schema import inspect_page_document, mask_legacy_references

    if mask_legacy_references(html) != html:
        return False
    pm_safe_text = extract_pm_safe_text(body)
    if pm_safe_text is None:
        return False
    try:
        cleaned_html, _, _ = inspect_page_document(body, html, 2)
    except Exception:
        return False
    if not is_persisted_html_projection_safe(html, cleaned_html):
        return False
    return pm_safe_text == extract_safe_text(cleaned_html)
