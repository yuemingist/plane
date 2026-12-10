# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import re

import nh3
from bs4 import BeautifulSoup
from rest_framework.exceptions import ValidationError

from plane.utils.content_validator import MAX_SIZE

TEMPLATE_ALLOWED_TAGS = frozenset(
    {
        "p",
        "br",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "ul",
        "ol",
        "li",
        "blockquote",
        "pre",
        "code",
        "hr",
        "strong",
        "b",
        "em",
        "i",
        "u",
        "s",
        "strike",
        "del",
        "mark",
        "sub",
        "sup",
        "a",
        "span",
        "div",
        "table",
        "thead",
        "tbody",
        "tfoot",
        "tr",
        "th",
        "td",
        "colgroup",
        "col",
        "label",
        "input",
    }
)

TEMPLATE_ALLOWED_ATTRIBUTES = {
    "*": {
        "data-type",
        "data-checked",
        "data-tight",
        "data-background-color",
        "data-text-color",
        "data-icon-name",
        "data-icon-color",
        "data-background",
        "data-block-type",
    },
    "ol": {"start", "type"},
    "a": {"href", "target"},
    "th": {"colspan", "rowspan", "colwidth"},
    "td": {"colspan", "rowspan", "colwidth"},
    "pre": {"language", "class"},
    "code": {"language", "class", "spellcheck"},
    "input": {"type", "checked"},
}

TEMPLATE_SAFE_URL_SCHEMES = {"http", "https", "mailto"}

TEMPLATE_STRIP_SUBTREE_TAGS = frozenset(
    {
        "script",
        "style",
        "iframe",
        "object",
        "embed",
        "svg",
        "math",
        "form",
        "textarea",
        "select",
        "button",
        "img",
        "image-component",
        "video",
        "audio",
        "source",
        "mention-component",
        "issue-embed-component",
        "page-embed-component",
        "issue-embed",
        "work-item-embed",
        "page-embed",
    }
)

TEMPLATE_FORBIDDEN_DATA_TYPES = frozenset(
    {
        "attachment",
        "video",
        "mermaid",
        "equation-block",
        "equation-inline",
        "mention",
        "issue-embed",
        "page-embed",
    }
)

SAFE_COVER_URL_RE = re.compile(r"^(https?://|/[^/])", re.IGNORECASE)
SAFE_LINK_URL_RE = re.compile(r"^(https?://|mailto:)", re.IGNORECASE)


def sanitize_template_html(html: str, *, allow_empty: bool = False) -> str:
    """Strictly sanitize page template HTML to safe basic blocks and inline formatting."""
    if not isinstance(html, str):
        raise ValidationError("Page content must be a string.")
    if len(html.encode("utf-8")) > MAX_SIZE:
        raise ValidationError("Page content exceeds maximum size limit (10MB).")

    soup = BeautifulSoup(html, "html.parser")

    for tag in list(soup.find_all(True)):
        if tag.parent is None:
            continue
        name = (tag.name or "").lower()
        if name in TEMPLATE_STRIP_SUBTREE_TAGS:
            tag.decompose()
            continue
        if any(attr in tag.attrs for attr in ("data-ref-id", "data-asset-id", "data-kind", "data-block-id")):
            tag.decompose()
            continue
        if (tag.get("data-type") or "").lower() in TEMPLATE_FORBIDDEN_DATA_TYPES:
            tag.decompose()
            continue
        if name == "input" and (tag.get("type") or "").lower() != "checkbox":
            tag.decompose()
            continue
        if name == "a":
            href = (tag.get("href") or "").strip()
            if not href or not SAFE_LINK_URL_RE.match(href):
                tag.unwrap()

    cleaned = nh3.clean(
        str(soup),
        tags=TEMPLATE_ALLOWED_TAGS,
        attributes=TEMPLATE_ALLOWED_ATTRIBUTES,
        url_schemes=TEMPLATE_SAFE_URL_SCHEMES,
    )

    visible_text = BeautifulSoup(cleaned, "html.parser").get_text()
    visible_text = re.sub(r"[\s\u200b\xa0]+", "", visible_text)
    if not allow_empty and not visible_text:
        raise ValidationError("Page content is required.")

    return cleaned


def validate_safe_cover_image(value: str | None) -> str | None:
    """Allow empty/null, http(s) URLs, or single-slash local static cover paths."""
    if value is None:
        return None
    trimmed = value.strip()
    if not trimmed:
        return None
    if len(trimmed) > 1000 or not SAFE_COVER_URL_RE.match(trimmed):
        raise ValidationError("Cover image must be a valid http(s) URL or local static path.")
    return trimmed
