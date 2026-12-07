# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import base64
from datetime import datetime, timezone as dt_timezone
import hashlib
import hmac
import json
import re
from uuid import UUID

from django.conf import settings
from django.db import connection, transaction
from django.db.models import Case, CharField, Exists, F, Func, IntegerField, OuterRef, Q, Subquery, Value, When
from rest_framework import status
from rest_framework.response import Response

from plane.app.permissions import ROLE, WorkspaceUserPermission
from plane.app.views.base import BaseAPIView
from plane.db.models import (
    Cycle,
    CycleIssue,
    IntakeIssue,
    IssueComment,
    Module,
    Page,
    Project,
    SearchProjectionEntityType,
    SearchTextProjection,
)
from plane.db.models.intake import IntakeIssueStatus
from plane.db.models.search_projection import SEARCH_PROJECTION_VERSION
from plane.utils.page_policy import accessible_page_links
from plane.utils.project_issue_summary import (
    accessible_issues,
    active_issue_project_members,
    active_issue_workspace_members,
)
from plane.utils.view_policy import visible_project_views

ENTITY_ALL = "all"
SEARCHABLE_ENTITIES = (
    "issue",
    "project",
    "page",
    "comment",
    "cycle",
    "module",
    "issue_view",
    "intake",
)
VALID_ENTITIES = frozenset((ENTITY_ALL, *SEARCHABLE_ENTITIES))
MAX_QUERY_LENGTH = 200
MAX_QUERY_TOKENS = 5
MAX_PROJECT_FILTERS = 100
DEFAULT_PER_PAGE = 20
MAX_PER_PAGE = 50
MAX_EXCERPT_LENGTH = 120
MAX_PG_INT32 = 2_147_483_647
IDENT_SEQ_RE = re.compile(r"^([A-Za-z0-9]+)-(\d+)$")
UNIX_EPOCH = datetime(1970, 1, 1, tzinfo=dt_timezone.utc)

RANK_EXACT = 0
RANK_PREFIX = 1
RANK_TITLE = 2
RANK_BODY = 3


class PgSha256Utf8(Func):
    function = "encode"
    template = "encode(sha256(convert_to(COALESCE(%(expressions)s, ''), 'UTF8')), 'hex')"
    output_field = CharField()


def normalize_search_query(raw_query: str | None) -> str:
    if not raw_query:
        return ""
    return re.sub(r"\s+", " ", raw_query.replace("\u3000", " ")).strip()


def _parse_ident_seq(token: str) -> tuple[str, int] | None:
    match = IDENT_SEQ_RE.fullmatch(token)
    if not match:
        return None
    seq = int(match.group(2))
    if seq < 0 or seq > MAX_PG_INT32:
        return None
    return match.group(1), seq


def _parse_project_ids(raw_projects: str | None) -> list[UUID] | None:
    if raw_projects is None or not raw_projects.strip():
        return None
    parts = [part.strip() for part in raw_projects.split(",") if part.strip()]
    if not parts:
        return None
    if len(parts) > MAX_PROJECT_FILTERS:
        raise ValueError(f"At most {MAX_PROJECT_FILTERS} projects can be filtered at once.")
    parsed: list[UUID] = []
    seen: set[UUID] = set()
    for part in parts:
        try:
            uid = UUID(part)
        except (ValueError, AttributeError, TypeError) as exc:
            raise ValueError("Invalid projects filter.") from exc
        if uid not in seen:
            seen.add(uid)
            parsed.append(uid)
    return parsed


def _parse_per_page(raw_per_page: str | None) -> int:
    if raw_per_page is None or raw_per_page == "":
        return DEFAULT_PER_PAGE
    try:
        value = int(raw_per_page)
    except (ValueError, TypeError) as exc:
        raise ValueError("Invalid per_page parameter.") from exc
    if value < 1:
        raise ValueError("per_page must be at least 1.")
    return min(value, MAX_PER_PAGE)


def _cursor_context_hash(
    user_id: UUID,
    workspace_id: UUID,
    normalized_q: str,
    entity: str,
    project_ids: list[UUID] | None,
) -> str:
    sorted_projects = ",".join(sorted(str(pid) for pid in (project_ids or [])))
    raw = f"{user_id}|{workspace_id}|{normalized_q}|{entity}|{sorted_projects}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _sign_cursor_payload(payload_b64: str) -> str:
    key = settings.SECRET_KEY.encode("utf-8")
    digest = hmac.new(key, payload_b64.encode("ascii"), hashlib.sha256).digest()
    return base64.urlsafe_b64encode(digest).decode("ascii").rstrip("=")


def encode_search_cursor(
    *,
    ctx_hash: str,
    rank: int,
    updated_at: datetime,
    kind: str,
    item_id: UUID,
) -> str:
    payload = {
        "v": 1,
        "ctx": ctx_hash,
        "r": rank,
        "u": updated_at.astimezone(dt_timezone.utc).isoformat(),
        "k": kind,
        "i": str(item_id),
    }
    raw_bytes = json.dumps(payload, separators=(",", ":"), sort_keys=True).encode("utf-8")
    payload_b64 = base64.urlsafe_b64encode(raw_bytes).decode("ascii").rstrip("=")
    sig = _sign_cursor_payload(payload_b64)
    return f"{payload_b64}.{sig}"


def decode_search_cursor(cursor: str, *, expected_ctx_hash: str) -> dict:
    if not cursor or "." not in cursor or len(cursor) > 1024:
        raise ValueError("Invalid cursor.")
    payload_b64, sig = cursor.split(".", 1)
    expected_sig = _sign_cursor_payload(payload_b64)
    if not hmac.compare_digest(sig, expected_sig):
        raise ValueError("Invalid cursor signature.")
    try:
        padded = payload_b64 + "=" * (-len(payload_b64) % 4)
        payload = json.loads(base64.urlsafe_b64decode(padded).decode("utf-8"))
    except Exception as exc:
        raise ValueError("Malformed cursor payload.") from exc
    if not isinstance(payload, dict) or payload.get("v") != 1:
        raise ValueError("Unsupported cursor version.")
    if payload.get("ctx") != expected_ctx_hash:
        raise ValueError("Cursor does not match query context.")
    rank = payload.get("r")
    kind = payload.get("k")
    updated_iso = payload.get("u")
    item_id_str = payload.get("i")
    if rank not in (RANK_EXACT, RANK_PREFIX, RANK_TITLE, RANK_BODY):
        raise ValueError("Invalid cursor rank.")
    if kind not in SEARCHABLE_ENTITIES:
        raise ValueError("Invalid cursor kind.")
    try:
        dt = datetime.fromisoformat(updated_iso)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=dt_timezone.utc)
        item_uuid = UUID(item_id_str)
    except Exception as exc:
        raise ValueError("Invalid cursor position.") from exc
    return {"r": rank, "dt": dt, "k": kind, "i": item_uuid}


def build_plain_excerpt(safe_text: str | None, tokens: list[str], *, always_include: bool = False) -> str | None:
    """Extract a <=120-char plain-text snippet around the earliest token match."""
    if not safe_text:
        return None
    flat = " ".join(safe_text.split())
    if not flat:
        return None

    lowered = flat.lower()
    first_idx = -1
    for tok in tokens:
        idx = lowered.find(tok.lower())
        if idx != -1 and (first_idx == -1 or idx < first_idx):
            first_idx = idx

    if first_idx == -1:
        if not always_include:
            return None
        first_idx = 0

    if len(flat) <= MAX_EXCERPT_LENGTH:
        return flat

    start = max(0, first_idx - 32)
    prefix = "…" if start > 0 else ""
    max_body = MAX_EXCERPT_LENGTH - len(prefix)
    remaining = len(flat) - start
    if remaining <= max_body:
        # Shift window left to show as much trailing context as fits in 120 chars.
        start = max(0, len(flat) - max_body)
        prefix = "…" if start > 0 else ""
        return f"{prefix}{flat[start:]}"[:MAX_EXCERPT_LENGTH]

    end = start + max_body - 1
    return f"{prefix}{flat[start:end]}…"


def _datetime_micros(dt: datetime) -> int:
    utc_dt = dt.astimezone(dt_timezone.utc) if dt.tzinfo else dt.replace(tzinfo=dt_timezone.utc)
    delta = utc_dt - UNIX_EPOCH
    return (delta.days * 86_400 + delta.seconds) * 1_000_000 + delta.microseconds


def _apply_keyset_cursor(qs, kind: str, cursor_data: dict | None):
    if cursor_data is None:
        return qs
    c_rank = cursor_data["r"]
    c_dt = cursor_data["dt"]
    c_kind = cursor_data["k"]
    c_id = cursor_data["i"]

    cond = Q(rank__gt=c_rank) | Q(rank=c_rank, updated_at__lt=c_dt)
    if kind > c_kind:
        cond |= Q(rank=c_rank, updated_at=c_dt)
    elif kind == c_kind:
        cond |= Q(rank=c_rank, updated_at=c_dt, pk__lt=c_id)
    return qs.filter(cond)


class AdvancedSearchEndpoint(BaseAPIView):
    permission_classes = (WorkspaceUserPermission,)

    def _empty_counts(self) -> dict[str, int]:
        return {ENTITY_ALL: 0, **{kind: 0 for kind in SEARCHABLE_ENTITIES}}

    def _valid_projection_qs(self, *, entity_type: str, fk_field: str, html_field: str):
        return SearchTextProjection.objects.using("default").filter(
            **{f"{fk_field}_id": OuterRef("pk")},
            workspace_id=OuterRef("workspace_id"),
            entity_type=entity_type,
            projection_version=SEARCH_PROJECTION_VERSION,
            source_sha256=PgSha256Utf8(OuterRef(html_field)),
        ).exclude(safe_text="")

    def _issue_like_queryset(self, base_qs, normalized_q: str, tokens: list[str], full_ident_seq):
        valid_proj = self._valid_projection_qs(
            entity_type=SearchProjectionEntityType.ISSUE.value,
            fk_field="issue",
            html_field="description_html",
        )
        match_q = Q()
        title_all_q = Q()
        has_token_ident_seq = False
        token_ident_q = Q()

        for tok in tokens:
            parsed = _parse_ident_seq(tok)
            title_tok_q = Q(name__icontains=tok)
            if parsed is not None:
                ident, seq = parsed
                ident_q = Q(project__identifier__iexact=ident, sequence_id=seq)
                title_tok_q |= ident_q
                token_ident_q |= ident_q
                has_token_ident_seq = True
            title_all_q &= title_tok_q
            match_q &= title_tok_q | Exists(valid_proj.filter(safe_text__icontains=tok))

        exact_q = Q(name__iexact=normalized_q)
        if full_ident_seq is not None:
            exact_q |= Q(project__identifier__iexact=full_ident_seq[0], sequence_id=full_ident_seq[1])

        prefix_q = Q(name__istartswith=normalized_q)
        if has_token_ident_seq and len(tokens) > 1:
            prefix_q |= token_ident_q

        rank_expr = Case(
            When(exact_q, then=Value(RANK_EXACT)),
            When(prefix_q, then=Value(RANK_PREFIX)),
            When(title_all_q, then=Value(RANK_TITLE)),
            default=Value(RANK_BODY),
            output_field=IntegerField(),
        )
        return base_qs.filter(match_q).annotate(rank=rank_expr), valid_proj

    def _page_queryset(self, user, workspace, project_ids, normalized_q: str, tokens: list[str]):
        links = accessible_page_links(user, workspace_id=workspace.id)
        if project_ids is not None:
            links = links.filter(project_id__in=project_ids)
        base_qs = (
            Page.objects.using("default")
            .filter(
                workspace_id=workspace.id,
                archived_at__isnull=True,
                deleted_at__isnull=True,
            )
            .filter(Exists(links.filter(page_id=OuterRef("pk"))))
        )
        valid_proj = self._valid_projection_qs(
            entity_type=SearchProjectionEntityType.PAGE.value,
            fk_field="page",
            html_field="description_html",
        )
        match_q = Q()
        title_all_q = Q()
        for tok in tokens:
            tok_title = Q(name__icontains=tok)
            title_all_q &= tok_title
            match_q &= tok_title | Exists(valid_proj.filter(safe_text__icontains=tok))

        rank_expr = Case(
            When(name__iexact=normalized_q, then=Value(RANK_EXACT)),
            When(name__istartswith=normalized_q, then=Value(RANK_PREFIX)),
            When(title_all_q, then=Value(RANK_TITLE)),
            default=Value(RANK_BODY),
            output_field=IntegerField(),
        )
        visible_links = links.filter(page_id=OuterRef("pk")).order_by("project_id")
        return base_qs.filter(match_q).annotate(rank=rank_expr), valid_proj, visible_links

    def _comment_queryset(self, user, workspace, project_ids, tokens: list[str]):
        readable_issues = accessible_issues(
            user,
            workspace_id=workspace.id,
            project_ids=project_ids,
            include_archived=False,
            include_intake=False,
        )
        base_qs = IssueComment.objects.using("default").filter(
            workspace_id=workspace.id,
            deleted_at__isnull=True,
            access__in=("INTERNAL", "EXTERNAL"),
            project_id=F("issue__project_id"),
            issue__workspace_id=F("workspace_id"),
        )
        if project_ids is not None:
            base_qs = base_qs.filter(project_id__in=project_ids)
        base_qs = base_qs.filter(
            Exists(
                readable_issues.filter(
                    pk=OuterRef("issue_id"),
                    project_id=OuterRef("project_id"),
                    workspace_id=OuterRef("workspace_id"),
                )
            )
        )
        valid_proj = self._valid_projection_qs(
            entity_type=SearchProjectionEntityType.ISSUE_COMMENT.value,
            fk_field="issue_comment",
            html_field="comment_html",
        )
        body_qs = valid_proj
        for tok in tokens:
            body_qs = body_qs.filter(safe_text__icontains=tok)
        return base_qs.filter(Exists(body_qs)).annotate(rank=Value(RANK_BODY, output_field=IntegerField())), valid_proj

    def _cycle_queryset(self, user, workspace, project_ids, normalized_q: str, tokens: list[str]):
        non_guest_members = active_issue_project_members(
            user,
            workspace_id=workspace.id,
            project_ids=project_ids,
            roles=(ROLE.ADMIN.value, ROLE.MEMBER.value),
        ).filter(
            project_id=OuterRef("project_id"),
            workspace_id=OuterRef("workspace_id"),
        )
        all_members = active_issue_project_members(
            user,
            workspace_id=workspace.id,
            project_ids=project_ids,
        ).filter(
            project_id=OuterRef("project_id"),
            workspace_id=OuterRef("workspace_id"),
        )
        guest_cycle_issues = CycleIssue.objects.using("default").filter(
            cycle_id=OuterRef("pk"),
            project_id=OuterRef("project_id"),
            workspace_id=OuterRef("workspace_id"),
            deleted_at__isnull=True,
            issue__in=accessible_issues(user, workspace_id=workspace.id, project_ids=project_ids),
        )
        base_qs = Cycle.objects.using("default").filter(
            workspace_id=workspace.id,
            deleted_at__isnull=True,
            archived_at__isnull=True,
            project__workspace_id=F("workspace_id"),
            project__archived_at__isnull=True,
            project__deleted_at__isnull=True,
        )
        if project_ids is not None:
            base_qs = base_qs.filter(project_id__in=project_ids)
        base_qs = base_qs.filter(
            Exists(non_guest_members)
            | Exists(all_members.filter(project__guest_view_all_features=True))
            | (Exists(all_members.filter(project__guest_view_all_features=False)) & Exists(guest_cycle_issues))
        )
        match_q = Q()
        for tok in tokens:
            match_q &= Q(name__icontains=tok)
        rank_expr = Case(
            When(name__iexact=normalized_q, then=Value(RANK_EXACT)),
            When(name__istartswith=normalized_q, then=Value(RANK_PREFIX)),
            default=Value(RANK_TITLE),
            output_field=IntegerField(),
        )
        return base_qs.filter(match_q).annotate(rank=rank_expr)

    def _module_queryset(self, user, ws_member, workspace, project_ids, normalized_q: str, tokens: list[str]):
        non_guest_members = active_issue_project_members(
            user,
            workspace_id=workspace.id,
            project_ids=project_ids,
            roles=(ROLE.ADMIN.value, ROLE.MEMBER.value),
        ).filter(
            project_id=OuterRef("project_id"),
            workspace_id=OuterRef("workspace_id"),
        )
        any_project_member = active_issue_project_members(
            user,
            workspace_id=workspace.id,
            project_ids=project_ids,
        ).filter(
            project_id=OuterRef("project_id"),
            workspace_id=OuterRef("workspace_id"),
        )
        base_qs = Module.objects.using("default").filter(
            workspace_id=workspace.id,
            deleted_at__isnull=True,
            archived_at__isnull=True,
            project__workspace_id=F("workspace_id"),
            project__archived_at__isnull=True,
            project__deleted_at__isnull=True,
        )
        if project_ids is not None:
            base_qs = base_qs.filter(project_id__in=project_ids)
        if ws_member.role == ROLE.ADMIN.value:
            base_qs = base_qs.filter(Exists(any_project_member))
        else:
            base_qs = base_qs.filter(Exists(non_guest_members))

        match_q = Q()
        for tok in tokens:
            match_q &= Q(name__icontains=tok)
        rank_expr = Case(
            When(name__iexact=normalized_q, then=Value(RANK_EXACT)),
            When(name__istartswith=normalized_q, then=Value(RANK_PREFIX)),
            default=Value(RANK_TITLE),
            output_field=IntegerField(),
        )
        return base_qs.filter(match_q).annotate(rank=rank_expr)

    def _view_queryset(self, user, workspace, project_ids, normalized_q: str, tokens: list[str]):
        base_qs = (
            visible_project_views(user.id)
            .using("default")
            .filter(
                workspace_id=workspace.id,
                workspace__deleted_at__isnull=True,
                deleted_at__isnull=True,
                project_id__isnull=False,
            )
        )
        if project_ids is not None:
            base_qs = base_qs.filter(project_id__in=project_ids)
        match_q = Q()
        for tok in tokens:
            match_q &= Q(name__icontains=tok)
        rank_expr = Case(
            When(name__iexact=normalized_q, then=Value(RANK_EXACT)),
            When(name__istartswith=normalized_q, then=Value(RANK_PREFIX)),
            default=Value(RANK_TITLE),
            output_field=IntegerField(),
        )
        return base_qs.filter(match_q).annotate(rank=rank_expr)

    def _project_queryset(self, user, workspace, project_ids, normalized_q: str, tokens: list[str]):
        members = active_issue_project_members(
            user,
            workspace_id=workspace.id,
            project_ids=project_ids,
        ).filter(
            project_id=OuterRef("pk"),
            workspace_id=OuterRef("workspace_id"),
        )
        base_qs = Project.objects.using("default").filter(
            workspace_id=workspace.id,
            deleted_at__isnull=True,
            archived_at__isnull=True,
        ).filter(Exists(members))
        if project_ids is not None:
            base_qs = base_qs.filter(id__in=project_ids)
        match_q = Q()
        for tok in tokens:
            match_q &= Q(name__icontains=tok) | Q(identifier__icontains=tok)
        rank_expr = Case(
            When(Q(identifier__iexact=normalized_q) | Q(name__iexact=normalized_q), then=Value(RANK_EXACT)),
            When(Q(name__istartswith=normalized_q) | Q(identifier__istartswith=normalized_q), then=Value(RANK_PREFIX)),
            default=Value(RANK_TITLE),
            output_field=IntegerField(),
        )
        return base_qs.filter(match_q).annotate(rank=rank_expr)

    def _build_candidates(
        self,
        *,
        kind: str,
        qs,
        slug: str,
        tokens: list[str],
        cursor_data: dict | None,
        limit: int,
        valid_proj=None,
        visible_links=None,
    ) -> list[dict]:
        paged = _apply_keyset_cursor(qs, kind, cursor_data).order_by("rank", "-updated_at", "-pk")
        if kind in ("issue", "intake"):
            rows = list(
                paged.annotate(safe_text_value=Subquery(valid_proj.values("safe_text")[:1])).values(
                    "id",
                    "name",
                    "sequence_id",
                    "type_id",
                    "project_id",
                    "project__identifier",
                    "project__name",
                    "updated_at",
                    "rank",
                    "safe_text_value",
                )[:limit]
            )
            out = []
            for row in rows:
                excerpt = build_plain_excerpt(row["safe_text_value"], tokens)
                ident = row["project__identifier"]
                seq = row["sequence_id"]
                link = (
                    f"/{slug}/projects/{row['project_id']}/intake/?currentTab=open&inboxIssueId={row['id']}"
                    if kind == "intake"
                    else f"/{slug}/browse/{ident}-{seq}"
                )
                out.append(
                    {
                        "kind": kind,
                        "id": row["id"],
                        "title": row["name"],
                        "excerpt": excerpt,
                        "match_source": (
                            "exact"
                            if row["rank"] == RANK_EXACT
                            else "body"
                            if row["rank"] == RANK_BODY
                            else "title"
                        ),
                        "updated_at": row["updated_at"],
                        "sequence_id": seq,
                        "type_id": row["type_id"],
                        "project": {
                            "id": row["project_id"],
                            "identifier": ident,
                            "name": row["project__name"],
                        },
                        "link": link,
                        "_rank": row["rank"],
                    }
                )
            return out

        if kind == "page":
            rows = list(
                paged.annotate(
                    safe_text_value=Subquery(valid_proj.values("safe_text")[:1]),
                    visible_project_id=Subquery(visible_links.values("project_id")[:1]),
                    visible_project_identifier=Subquery(visible_links.values("project__identifier")[:1]),
                    visible_project_name=Subquery(visible_links.values("project__name")[:1]),
                ).values(
                    "id",
                    "name",
                    "updated_at",
                    "rank",
                    "safe_text_value",
                    "visible_project_id",
                    "visible_project_identifier",
                    "visible_project_name",
                )[:limit]
            )
            out = []
            for row in rows:
                excerpt = build_plain_excerpt(row["safe_text_value"], tokens)
                proj_id = row["visible_project_id"]
                link = f"/{slug}/projects/{proj_id}/pages/{row['id']}" if proj_id else f"/{slug}/wiki/{row['id']}"
                out.append(
                    {
                        "kind": "page",
                        "id": row["id"],
                        "title": row["name"],
                        "excerpt": excerpt,
                        "match_source": (
                            "exact"
                            if row["rank"] == RANK_EXACT
                            else "body"
                            if row["rank"] == RANK_BODY
                            else "title"
                        ),
                        "updated_at": row["updated_at"],
                        "project": (
                            {
                                "id": proj_id,
                                "identifier": row["visible_project_identifier"],
                                "name": row["visible_project_name"],
                            }
                            if proj_id
                            else None
                        ),
                        "link": link,
                        "_rank": row["rank"],
                    }
                )
            return out

        if kind == "comment":
            rows = list(
                paged.annotate(safe_text_value=Subquery(valid_proj.values("safe_text")[:1])).values(
                    "id",
                    "issue_id",
                    "issue__name",
                    "issue__sequence_id",
                    "issue__type_id",
                    "project_id",
                    "project__identifier",
                    "project__name",
                    "updated_at",
                    "rank",
                    "safe_text_value",
                )[:limit]
            )
            out = []
            for row in rows:
                ident = row["project__identifier"]
                seq = row["issue__sequence_id"]
                out.append(
                    {
                        "kind": "comment",
                        "id": row["id"],
                        "title": row["issue__name"],
                        "excerpt": build_plain_excerpt(row["safe_text_value"], tokens, always_include=True),
                        "match_source": "comment",
                        "updated_at": row["updated_at"],
                        "sequence_id": seq,
                        "issue_id": row["issue_id"],
                        "type_id": row["issue__type_id"],
                        "project": {
                            "id": row["project_id"],
                            "identifier": ident,
                            "name": row["project__name"],
                        },
                        "link": f"/{slug}/browse/{ident}-{seq}#comment-{row['id']}",
                        "_rank": row["rank"],
                    }
                )
            return out

        if kind == "project":
            rows = list(paged.values("id", "name", "identifier", "updated_at", "rank")[:limit])
            return [
                {
                    "kind": "project",
                    "id": row["id"],
                    "title": row["name"],
                    "excerpt": None,
                    "match_source": "exact" if row["rank"] == RANK_EXACT else "title",
                    "updated_at": row["updated_at"],
                    "project": {
                        "id": row["id"],
                        "identifier": row["identifier"],
                        "name": row["name"],
                    },
                    "link": f"/{slug}/projects/{row['id']}/issues",
                    "_rank": row["rank"],
                }
                for row in rows
            ]

        segment_map = {"cycle": "cycles", "module": "modules", "issue_view": "views"}
        segment = segment_map[kind]
        rows = list(
            paged.values(
                "id",
                "name",
                "project_id",
                "project__identifier",
                "project__name",
                "updated_at",
                "rank",
            )[:limit]
        )
        return [
            {
                "kind": kind,
                "id": row["id"],
                "title": row["name"],
                "excerpt": None,
                "match_source": "exact" if row["rank"] == RANK_EXACT else "title",
                "updated_at": row["updated_at"],
                "project": {
                    "id": row["project_id"],
                    "identifier": row["project__identifier"],
                    "name": row["project__name"],
                },
                "link": f"/{slug}/projects/{row['project_id']}/{segment}/{row['id']}",
                "_rank": row["rank"],
            }
            for row in rows
        ]

    def _no_store_response(self, data: dict, status_code: int = status.HTTP_200_OK) -> Response:
        response = Response(data, status=status_code)
        response["Cache-Control"] = "private, no-store"
        return response

    def get(self, request, slug):
        ws_member = active_issue_workspace_members(request.user, slug=slug).select_related("workspace").first()
        if ws_member is None:
            return self._no_store_response(
                {"error": "You don't have the required permissions."},
                status_code=status.HTTP_403_FORBIDDEN,
            )
        workspace = ws_member.workspace

        entity = request.query_params.get("entity", ENTITY_ALL)
        if entity not in VALID_ENTITIES:
            return self._no_store_response(
                {"error": "Invalid entity parameter."},
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        try:
            project_ids = _parse_project_ids(request.query_params.get("projects"))
            per_page = _parse_per_page(request.query_params.get("per_page"))
        except ValueError as exc:
            return self._no_store_response({"error": str(exc)}, status_code=status.HTTP_400_BAD_REQUEST)

        normalized_q = normalize_search_query(request.query_params.get("q"))
        if len(normalized_q) > MAX_QUERY_LENGTH:
            return self._no_store_response(
                {"error": f"Search query must be at most {MAX_QUERY_LENGTH} characters."},
                status_code=status.HTTP_400_BAD_REQUEST,
            )

        if not normalized_q:
            return self._no_store_response(
                {
                    "query": "",
                    "entity": entity,
                    "results": [],
                    "counts": self._empty_counts(),
                    "next_cursor": None,
                    "next_page_results": False,
                }
            )

        ctx_hash = _cursor_context_hash(request.user.id, workspace.id, normalized_q, entity, project_ids)
        raw_cursor = request.query_params.get("cursor")
        cursor_data = None
        if raw_cursor:
            try:
                cursor_data = decode_search_cursor(raw_cursor, expected_ctx_hash=ctx_hash)
            except ValueError as exc:
                return self._no_store_response({"error": str(exc)}, status_code=status.HTTP_400_BAD_REQUEST)

        tokens = normalized_q.split(" ")[:MAX_QUERY_TOKENS]
        full_ident_seq = _parse_ident_seq(normalized_q)

        issue_base = accessible_issues(
            request.user,
            workspace_id=workspace.id,
            project_ids=project_ids,
            include_archived=False,
            include_intake=False,
        )
        issue_qs, issue_proj = self._issue_like_queryset(issue_base, normalized_q, tokens, full_ident_seq)

        intake_base = accessible_issues(
            request.user,
            workspace_id=workspace.id,
            project_ids=project_ids,
            include_archived=False,
            include_intake=True,
        ).filter(
            Exists(
                IntakeIssue.objects.using("default").filter(
                    issue_id=OuterRef("pk"),
                    project_id=OuterRef("project_id"),
                    workspace_id=OuterRef("workspace_id"),
                    deleted_at__isnull=True,
                    intake__deleted_at__isnull=True,
                    status__in=(IntakeIssueStatus.PENDING.value, IntakeIssueStatus.SNOOZED.value),
                )
            )
        )
        intake_qs, intake_proj = self._issue_like_queryset(intake_base, normalized_q, tokens, full_ident_seq)

        page_qs, page_proj, page_links = self._page_queryset(request.user, workspace, project_ids, normalized_q, tokens)
        comment_qs, comment_proj = self._comment_queryset(request.user, workspace, project_ids, tokens)
        cycle_qs = self._cycle_queryset(request.user, workspace, project_ids, normalized_q, tokens)
        module_qs = self._module_queryset(request.user, ws_member, workspace, project_ids, normalized_q, tokens)
        view_qs = self._view_queryset(request.user, workspace, project_ids, normalized_q, tokens)
        project_qs = self._project_queryset(request.user, workspace, project_ids, normalized_q, tokens)

        entity_specs = {
            "issue": (issue_qs, issue_proj, None),
            "project": (project_qs, None, None),
            "page": (page_qs, page_proj, page_links),
            "comment": (comment_qs, comment_proj, None),
            "cycle": (cycle_qs, None, None),
            "module": (module_qs, None, None),
            "issue_view": (view_qs, None, None),
            "intake": (intake_qs, intake_proj, None),
        }

        counts = {}
        with transaction.atomic():
            if connection.vendor == "postgresql":
                with connection.cursor() as cursor:
                    cursor.execute("SET LOCAL jit = off")

            for kind, (qs, _, _) in entity_specs.items():
                counts[kind] = qs.count()
            counts[ENTITY_ALL] = sum(counts.values())

            target_kinds = SEARCHABLE_ENTITIES if entity == ENTITY_ALL else (entity,)
            candidates: list[dict] = []
            fetch_limit = per_page + 1
            for kind in target_kinds:
                if counts[kind] == 0:
                    continue
                qs, proj, links = entity_specs[kind]
                candidates.extend(
                    self._build_candidates(
                        kind=kind,
                        qs=qs,
                        slug=slug,
                        tokens=tokens,
                        cursor_data=cursor_data,
                        limit=fetch_limit,
                        valid_proj=proj,
                        visible_links=links,
                    )
                )

        candidates.sort(
            key=lambda item: (
                item["_rank"],
                -_datetime_micros(item["updated_at"]),
                item["kind"],
                -item["id"].int,
            )
        )
        has_more = len(candidates) > per_page
        page_items = candidates[:per_page]

        next_cursor = None
        if has_more and page_items:
            last = page_items[-1]
            next_cursor = encode_search_cursor(
                ctx_hash=ctx_hash,
                rank=last["_rank"],
                updated_at=last["updated_at"],
                kind=last["kind"],
                item_id=last["id"],
            )

        serialized = []
        for item in page_items:
            record = {k: v for k, v in item.items() if k != "_rank"}
            record["id"] = str(record["id"])
            if record.get("issue_id"):
                record["issue_id"] = str(record["issue_id"])
            if record.get("type_id"):
                record["type_id"] = str(record["type_id"])
            if record.get("project"):
                record["project"] = {
                    "id": str(record["project"]["id"]),
                    "identifier": record["project"]["identifier"],
                    "name": record["project"]["name"],
                }
            record["updated_at"] = record["updated_at"].astimezone(dt_timezone.utc).isoformat()
            serialized.append(record)

        return self._no_store_response(
            {
                "query": normalized_q,
                "entity": entity,
                "results": serialized,
                "counts": counts,
                "next_cursor": next_cursor,
                "next_page_results": has_more,
            }
        )
