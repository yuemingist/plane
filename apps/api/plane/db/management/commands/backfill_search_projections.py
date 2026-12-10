# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.core.management.base import BaseCommand, CommandError

from plane.db.models import Issue, IssueComment, Page, SearchProjectionEntityType
from plane.db.models.search_projection import SEARCH_PROJECTION_VERSION
from plane.utils.search_projection import (
    compute_html_sha256,
    extract_safe_text,
    is_page_v2_projection_safe,
    sync_search_projection,
)

ENTITY_SPECS = (
    (SearchProjectionEntityType.PAGE.value, Page, "description_html"),
    (SearchProjectionEntityType.ISSUE.value, Issue, "description_html"),
    (SearchProjectionEntityType.ISSUE_COMMENT.value, IssueComment, "comment_html"),
)


class Command(BaseCommand):
    help = "Idempotently backfill SearchTextProjection rows in bounded keyset batches (fail-closed by default)."

    def add_arguments(self, parser):
        parser.add_argument(
            "--entity",
            choices=("all", "page", "issue", "issue_comment"),
            default="all",
            help="Target entity type to backfill.",
        )
        parser.add_argument(
            "--batch-size",
            type=int,
            default=200,
            help="Number of records per keyset batch (1-1000).",
        )
        parser.add_argument(
            "--max-batches",
            type=int,
            default=0,
            help="Maximum batches per entity type in this run (0 means unbounded).",
        )
        parser.add_argument(
            "--workspace-slug",
            type=str,
            default=None,
            help="Optional workspace slug to restrict backfill scope.",
        )
        parser.add_argument(
            "--trust-page-v2",
            action="store_true",
            default=False,
            help=(
                "Opt-in: project schema v2 pages that strictly pass v2 document & HTML safety checks "
                "with trusted=True (default is fail-closed for all historical rows)."
            ),
        )

    @staticmethod
    def _is_trusted_backfill(entity_type: str, obj, *, trust_page_v2: bool) -> bool:
        # Fail-closed by default for all historical rows; never trust unverified Issue/Comment/v1 Page HTML.
        if entity_type != SearchProjectionEntityType.PAGE.value or not trust_page_v2:
            return False
        if obj.content_schema_version != 2:
            return False
        return is_page_v2_projection_safe(obj.description_json, obj.description_html)

    def _backfill_entity(
        self,
        entity_type: str,
        model_cls,
        html_field: str,
        *,
        batch_size: int,
        max_batches: int,
        workspace_slug: str | None,
        trust_page_v2: bool,
    ) -> dict[str, int]:
        stats = {"scanned": 0, "synced": 0, "skipped": 0, "trusted": 0, "untrusted": 0}
        last_pk = None
        batches = 0

        base_qs = (
            model_cls.objects.using("default")
            .filter(deleted_at__isnull=True, workspace__deleted_at__isnull=True)
            .select_related("search_projection")
            .order_by("pk")
        )
        if workspace_slug:
            base_qs = base_qs.filter(workspace__slug=workspace_slug)

        while True:
            if max_batches > 0 and batches >= max_batches:
                break
            batch_qs = base_qs.filter(pk__gt=last_pk) if last_pk is not None else base_qs
            rows = list(batch_qs[:batch_size])
            if not rows:
                break

            batches += 1
            for obj in rows:
                stats["scanned"] += 1
                html = getattr(obj, html_field, None)
                expected_sha = compute_html_sha256(html)
                existing = getattr(obj, "search_projection", None)
                already_synced = (
                    existing is not None
                    and existing.entity_type == entity_type
                    and existing.workspace_id == obj.workspace_id
                    and existing.projection_version == SEARCH_PROJECTION_VERSION
                    and existing.source_sha256 == expected_sha
                )
                if entity_type == SearchProjectionEntityType.PAGE.value:
                    strictly_safe_v2 = obj.content_schema_version == 2 and is_page_v2_projection_safe(
                        obj.description_json, html
                    )
                    if already_synced:
                        if existing.safe_text != "":
                            # Never skip non-empty Page projections without strict proof; downgrade untrusted ones.
                            if strictly_safe_v2 and existing.safe_text == extract_safe_text(html):
                                stats["skipped"] += 1
                                continue
                            trusted = False
                        elif trust_page_v2 and strictly_safe_v2 and bool(extract_safe_text(html)):
                            trusted = True
                        else:
                            stats["skipped"] += 1
                            continue
                    else:
                        trusted = bool(trust_page_v2 and strictly_safe_v2)
                else:
                    if already_synced:
                        stats["skipped"] += 1
                        continue
                    trusted = False

                sync_search_projection(obj, trusted=trusted, force=True)
                stats["synced"] += 1
                if trusted:
                    stats["trusted"] += 1
                else:
                    stats["untrusted"] += 1

            last_pk = rows[-1].pk
            if len(rows) < batch_size:
                break

        return stats

    def handle(self, *args, **options):
        batch_size = options["batch_size"]
        max_batches = options["max_batches"]
        if batch_size < 1 or batch_size > 1000:
            raise CommandError("--batch-size must be between 1 and 1000")
        if max_batches < 0:
            raise CommandError("--max-batches must be >= 0")

        target_entity = options["entity"]
        workspace_slug = options["workspace_slug"]
        trust_page_v2 = bool(options["trust_page_v2"])

        totals = {"scanned": 0, "synced": 0, "skipped": 0, "trusted": 0, "untrusted": 0}
        for entity_type, model_cls, html_field in ENTITY_SPECS:
            if target_entity != "all" and target_entity != entity_type:
                continue
            stats = self._backfill_entity(
                entity_type,
                model_cls,
                html_field,
                batch_size=batch_size,
                max_batches=max_batches,
                workspace_slug=workspace_slug,
                trust_page_v2=trust_page_v2,
            )
            for key in totals:
                totals[key] += stats[key]
            self.stdout.write(
                f"{entity_type}: scanned={stats['scanned']} synced={stats['synced']} "
                f"skipped={stats['skipped']} trusted={stats['trusted']} untrusted={stats['untrusted']}"
            )

        self.stdout.write(
            self.style.SUCCESS(
                f"Backfill complete: scanned={totals['scanned']} synced={totals['synced']} "
                f"skipped={totals['skipped']} trusted={totals['trusted']} untrusted={totals['untrusted']}"
            )
        )
