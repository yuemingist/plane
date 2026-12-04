# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import hashlib
import json
import re
from collections import Counter, defaultdict
from datetime import UTC, datetime, timedelta
from difflib import SequenceMatcher
from time import monotonic

from django.db import transaction
from django.utils import timezone

from plane.db.models import Page, PageContentCommit, PageVersion, PageVersionCheckpoint
from plane.utils.page_access_fence import PageFenceError, page_write_guard

MAX_BYTES = 2 * 1024 * 1024
MAX_BLOCKS = 2000
MAX_HISTORY = 50
WINDOW = 300
TOKEN = re.compile(r"[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]|[\w]+|\s+|[^\w\s]", re.UNICODE)


def encode(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()


def deadline_check(deadline):
    if monotonic() >= deadline:
        raise PageFenceError(413, "version_diff_too_large")


def display_diff_text(kind, attrs, children):
    if kind in ("issue-embed-component", "page-embed-component"):
        return "[Reference]"
    if kind in ("attachmentComponent", "videoComponent"):
        return "[Video]" if kind == "videoComponent" else "[Attachment]"
    if kind in ("mermaidComponent", "equationBlock", "equationInline", "tab"):
        return str(attrs.get({"mermaidComponent": "code", "tab": "label"}.get(kind, "latex"), ""))
    parts = []
    for child in children:
        if child.get("type") == "text":
            parts.append(str(child.get("text", "")))
        elif child.get("type") == "equationInline":
            parts.append(str((child.get("attrs") or {}).get("latex", "")))
        elif child.get("type") == "hardBreak":
            parts.append("\n")
    return "".join(parts)


def blocks(body, deadline):
    out = []
    stack = [(body, [])]
    while stack:
        deadline_check(deadline)
        node, path = stack.pop()
        if not isinstance(node, dict) or len(path) > 32:
            continue
        kind = node.get("type")
        children = node.get("content") or []
        attrs = node.get("attrs") or {}
        if not isinstance(children, list) or not isinstance(attrs, dict):
            raise PageFenceError(413, "version_diff_too_large")
        inline = all(
            isinstance(child, dict) and child.get("type") in ("text", "hardBreak", "emoji", "mention", "equationInline")
            for child in children
        )
        if kind != "doc" and kind != "text":
            if len(out) >= MAX_BLOCKS:
                raise PageFenceError(413, "version_diff_too_large")
            ident = attrs.get("data-id") or attrs.get("id")
            if kind in ("issue-embed-component", "page-embed-component"):
                ident = attrs.get("block_id")
            ident = ident if isinstance(ident, str) and 0 < len(ident) <= 200 and not ident.startswith("@") else None
            text = display_diff_text(kind, attrs, children) if inline or kind == "tab" else ""
            fragment = {"kind": kind, "attrs": {k: v for k, v in attrs.items() if k not in ("id", "data-id")}}
            if inline:
                fragment["content"] = children
            else:
                fragment["child_types"] = [child.get("type") for child in children if isinstance(child, dict)]
            out.append(
                {
                    "id": ident,
                    "path": path,
                    "text": text,
                    "kind": kind,
                    "hash": hashlib.sha256(encode(fragment)).hexdigest(),
                }
            )
        if not inline or kind == "doc":
            if len(stack) + len(children) > MAX_BLOCKS * 2:
                raise PageFenceError(413, "version_diff_too_large")
            stack.extend((child, [*path, i]) for i, child in reversed(list(enumerate(children))))
    return out


def unique_ids(rows):
    counts = Counter(block["id"] for block in rows if block["id"])
    return {block["id"]: block for block in rows if counts.get(block["id"]) == 1}


def changed_block_ids(before, after):
    stop = monotonic() + 0.15
    try:
        if len(encode(before)) + len(encode(after)) > MAX_BYTES:
            return None
        older, newer = (unique_ids(blocks(doc, stop)) for doc in (before, after))
        return sorted(key for key in older.keys() | newer.keys() if older.get(key) != newer.get(key))
    except (PageFenceError, ValueError, TypeError):
        return None


def window_end(now, seconds=WINDOW):
    return datetime.fromtimestamp((int(now.timestamp()) // seconds + 1) * seconds, tz=UTC)


def record_checkpoint(page, actor, saved_at, *, immediate=False):
    values = {
        "actor_id": actor.pk if actor else None,
        "revision": page.content_revision,
        "saved_at": saved_at,
        "schema_version": page.content_schema_version,
        "title": page.name,
        "document_json": page.description_json,
        "document_html": page.description_html,
        "document_binary": page.description_binary,
    }
    if immediate:
        persist_snapshot(page, values)
    else:
        PageVersionCheckpoint.objects.update_or_create(page=page, closes_at=window_end(saved_at), defaults=values)


def persist_snapshot(page, value):
    owner = value["actor_id"] or page.owned_by_id
    PageVersion.objects.get_or_create(
        page=page,
        source_revision=value["revision"],
        defaults={
            "workspace_id": page.workspace_id,
            "title": value["title"],
            "owned_by_id": owner,
            "last_saved_at": value["saved_at"],
            "schema_version": value["schema_version"],
            "attribution_state": "recorded" if value["actor_id"] else "legacy_unknown",
            "description_binary": value["document_binary"],
            "description_json": value["document_json"],
            "description_html": value["document_html"],
        },
    )
    prune_page_versions(page.pk)


def prune_page_versions(page_id):
    versions = PageVersion.objects.filter(page_id=page_id).order_by("-last_saved_at", "-id")
    ids = list(versions.values_list("pk", flat=True)[:51])
    if not ids:
        return
    old = versions.exclude(pk=ids[0]).filter(last_saved_at__lt=timezone.now() - timedelta(days=90)).order_by()
    old.delete(soft=False)
    excess = versions.values("pk")[MAX_HISTORY:]
    PageVersion.objects.filter(pk__in=excess).delete(soft=False)


def materialize_checkpoint(checkpoint):
    with transaction.atomic():
        with page_write_guard(checkpoint.page.workspace_id):
            page = Page.objects.select_for_update().filter(pk=checkpoint.page_id).first()
            current = PageVersionCheckpoint.objects.filter(pk=checkpoint.pk, closes_at__lte=timezone.now()).first()
            if not current:
                return
            if page:
                persist_snapshot(page, vars(current))
            current.delete()


def interval_contributors(page_id, base, head):
    if base is None or head is None or base == head:
        return {}
    lower, upper = sorted((base, head))
    if upper - lower > 4000:
        return {}
    commits = list(
        PageContentCommit.objects.filter(page_id=page_id, revision__gt=lower, revision__lte=upper)
        .order_by("revision")
        .values_list("changed_blocks", "actor_id")
    )
    if len(commits) != upper - lower or any(keys is None or actor is None for keys, actor in commits):
        return {}
    authors = defaultdict(set)
    for keys, actor in commits:
        for key in keys:
            authors[key].add(actor)
    return authors


def pair_blocks(left, right):
    l_ids, r_ids = unique_ids(left), unique_ids(right)
    pairs, l_used, r_used = [], set(), set()

    def match(a, b, stable=False):
        l_used.add(tuple(a["path"]))
        r_used.add(tuple(b["path"]))
        pairs.append((a, b, stable))

    for key in l_ids.keys() & r_ids.keys():
        match(l_ids[key], r_ids[key], True)
    # Match an exact unique fingerprint before path matching, so an ID-less reordering isn't a rewrite.
    for field in ("hash", "path"):
        l_rem = [item for item in left if tuple(item["path"]) not in l_used]
        r_rem = [item for item in right if tuple(item["path"]) not in r_used]

        def index(rows):
            out = defaultdict(list)
            for block in rows:
                key = tuple(block[field]) if field == "path" else block[field]
                out[key].append(block)
            return out

        a, b = index(l_rem), index(r_rem)
        for key in a.keys() & b.keys():
            if len(a[key]) == len(b[key]) == 1 and a[key][0]["kind"] == b[key][0]["kind"]:
                match(a[key][0], b[key][0])
    pairs.extend((block, None, l_ids.get(block["id"]) is block) for block in left if tuple(block["path"]) not in l_used)
    pairs.extend(
        (None, block, r_ids.get(block["id"]) is block) for block in right if tuple(block["path"]) not in r_used
    )
    pairs.sort(key=lambda pair: (pair[1] or pair[0])["path"])
    return pairs


def diff_changes(base, head, *, deadline=None):
    deadline = deadline or monotonic() + 0.5
    if sum(len(encode([s["description_json"], s["description_html"], s["title"]])) for s in (base, head)) > MAX_BYTES:
        raise PageFenceError(413, "version_diff_too_large")
    lhs, rhs = (blocks(snapshot["description_json"], deadline) for snapshot in (base, head))
    if base["title"] != head["title"]:
        for rows, snapshot in ((lhs, base), (rhs, head)):
            if snapshot["title"] is not None:
                rows.append(
                    {
                        "id": "@title",
                        "path": [-1],
                        "kind": "title",
                        "text": snapshot["title"],
                        "hash": snapshot["title"],
                    }
                )
    changes, jobs = [], []
    for a, b, verified in pair_blocks(lhs, rhs):
        deadline_check(deadline)
        if a and b:
            if a["hash"] == b["hash"] and a["path"] == b["path"]:
                continue
            op = "move" if a["hash"] == b["hash"] else "update"
        else:
            op = "insert" if b else "delete"
        block = b or a
        item = {
            "op": op,
            "block_id": block["id"] if verified else "path:" + ".".join(map(str, block["path"])),
            **({"base_path": a["path"]} if a else {}),
            **({"head_path": b["path"]} if b else {}),
            "_stable": verified,
        }
        changes.append(item)
        if op == "update" and a["text"] != b["text"]:
            jobs.append((item, a["text"], b["text"], block["kind"]))
    if sum(len(a) + len(b) for _, a, b, _ in jobs) > 200_000 or len(jobs) > 150:
        return changes, True
    for change, a, b, kind in jobs:
        ltok, rtok = (
            text.splitlines(keepends=True)
            if kind in ("codeBlock", "equationBlock", "mermaidComponent")
            else TOKEN.findall(text)
            for text in (a, b)
        )
        if monotonic() >= deadline - 0.06 or len(ltok) * len(rtok) > 100_000:
            for item in changes:
                item.pop("segments", None)
            return changes, True
        segments = []
        for tag, af, at, bf, bt in SequenceMatcher(None, ltok, rtok, autojunk=False).get_opcodes():
            if tag in ("replace", "delete"):
                segments.append({"op": "delete", "text": "".join(ltok[af:at])})
            if tag in ("replace", "insert", "equal"):
                segments.append({"op": "keep" if tag == "equal" else "insert", "text": "".join(rtok[bf:bt])})
        change["segments"] = segments
    deadline_check(deadline)
    return changes, False
