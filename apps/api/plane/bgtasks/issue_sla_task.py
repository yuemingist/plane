# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from celery import shared_task
from django.db import transaction
from django.db.models import F
from django.utils import timezone

from plane.db.models import IssueSLA, SLAStatus
from plane.utils.issue_sla import CLOCKS

BATCH_SIZE = 200
MAX_BATCHES_PER_CLOCK = 50


@shared_task
def scan_issue_sla_deadlines():
    now = timezone.now()
    marked = 0
    for clock, _ in CLOCKS:
        deadline = f"{clock}_due_at"
        state = f"{clock}_status"
        breach = f"{clock}_breached_at"
        for _ in range(MAX_BATCHES_PER_CLOCK):
            with transaction.atomic():
                rows = list(
                    IssueSLA.objects.filter(
                        **{state: SLAStatus.PENDING, f"{deadline}__lt": now},
                        stopped_at__isnull=True,
                        issue__deleted_at__isnull=True,
                        project__deleted_at__isnull=True,
                        project_id=F("issue__project_id"),
                        workspace_id=F("issue__workspace_id"),
                    )
                    .select_for_update(of=("self",), skip_locked=True)
                    .order_by(deadline, "id")[:BATCH_SIZE]
                )
                for row in rows:
                    setattr(row, state, SLAStatus.BREACHED)
                    setattr(row, breach, getattr(row, deadline))
                    row.updated_at = now
                marked += IssueSLA.objects.bulk_update(rows, [state, breach, "updated_at"])
            if len(rows) < BATCH_SIZE:
                break
    return marked
