# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import hashlib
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
HIDDEN_STYLE_RE = re.compile(r"(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:;|$)", re.I)
RAW_URL_RE = re.compile(r"(?i)\b(?:https?|ftp|file|data|javascript):[^\s<>\"']+")
HORIZONTAL_SPACE_RE = re.compile(r"[ \t\r\f\v]+")


def compute_html_sha256(html: str | None) -> str:
    """Return lowercase UTF-8 SHA-256 hex digest matching PG15 sha256(convert_to(html, 'UTF8'))."""
    return hashlib.sha256((html or "").encode("utf-8")).hexdigest()


def _is_hidden_or_sensitive(tag: Tag) -> bool:
    if tag.has_attr("hidden"):
        return True
    aria_hidden = tag.get("aria-hidden")
    if isinstance(aria_hidden, str) and aria_hidden.strip().lower() == "true":
        return True
    style = tag.get("style")
    if isinstance(style, str) and HIDDEN_STYLE_RE.search(style):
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
        cleaned = RAW_URL_RE.sub(" ", line)
        cleaned = HORIZONTAL_SPACE_RE.sub(" ", cleaned).strip()
        if cleaned:
            lines.append(cleaned)
    return "\n".join(lines)


def _target_spec(instance):
    if isinstance(instance, Page):
        return SearchProjectionEntityType.PAGE, "page", instance.description_html
    if isinstance(instance, Issue):
        return SearchProjectionEntityType.ISSUE, "issue", instance.description_html
    if isinstance(instance, IssueComment):
        return SearchProjectionEntityType.ISSUE_COMMENT, "issue_comment", instance.comment_html
    raise TypeError(f"Unsupported projection target: {type(instance).__name__}")


def sync_search_projection(instance, *, force: bool = False) -> SearchTextProjection:
    """Idempotently compute and persist the safe search projection for a Page, Issue, or IssueComment."""
    entity_type, fk_field, html = _target_spec(instance)
    source_sha256 = compute_html_sha256(html)
    lookup = {fk_field: instance}

    if not force:
        existing = SearchTextProjection.objects.filter(**lookup).first()
        if (
            existing is not None
            and existing.entity_type == entity_type
            and existing.workspace_id == instance.workspace_id
            and existing.projection_version == SEARCH_PROJECTION_VERSION
            and existing.source_sha256 == source_sha256
        ):
            return existing

    safe_text = extract_safe_text(html)
    with transaction.atomic():
        projection, _ = SearchTextProjection.objects.update_or_create(
            **lookup,
            defaults={
                "workspace_id": instance.workspace_id,
                "entity_type": entity_type,
                "safe_text": safe_text,
                "projection_version": SEARCH_PROJECTION_VERSION,
                "source_sha256": source_sha256,
            },
        )
    return projection
