# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import logging
from datetime import timedelta

from celery import shared_task
from django.conf import settings
from django.db import transaction
from django.utils import timezone

from plane.db.models import PageEmbedRef, PageEventOutbox, PageExportJob, PageVersion, PageVersionCheckpoint
from plane.utils.page_access_fence import PageFenceError, page_write_guard
from plane.utils.page_exports import delete_artifact, generate_export
from plane.utils.page_notifications import deliver_group
from plane.utils.page_versions import materialize_checkpoint, prune_page_versions

LOG = logging.getLogger(__name__)


@shared_task(soft_time_limit=110, time_limit=120)
def run_page_export(job_id):
    with transaction.atomic():
        job = PageExportJob.objects.select_for_update().filter(pk=job_id, status="queued").first()
        if not job:
            return
        job.status = "processing"
        job.started_at = timezone.now()
        job.save(update_fields=["status", "started_at", "updated_at"])
    generate_export(job)


def queue_export(job_id):
    run_page_export.apply_async(args=[str(job_id)], queue=settings.CELERY_EXPORT_TASK_QUEUE or None)


@shared_task(soft_time_limit=25, time_limit=30)
def flush_page_events():
    now = timezone.now()
    due = PageEventOutbox.objects.filter(processed_at__isnull=True, window_end__lte=now)
    groups = list(
        due.order_by("window_end", "page_id", "kind").values_list("page_id", "kind", "window_end").distinct()[:100]
    )
    for page_id, kind, cutoff in groups:
        try:
            deliver_group(page_id, kind, cutoff)
        except PageFenceError as error:
            if error.status_code != 503:
                raise
    checkpoints = (
        PageVersionCheckpoint.objects.filter(closes_at__lte=now)
        .select_related("page")
        .defer(
            "document_binary",
            "document_html",
            "document_json",
            "page__description_binary",
            "page__description_html",
            "page__description_json",
        )
        .order_by("closes_at")[:100]
    )
    for checkpoint in list(checkpoints):
        try:
            materialize_checkpoint(checkpoint)
        except PageFenceError as error:
            if error.status_code != 503:
                raise


@shared_task(soft_time_limit=50, time_limit=60)
def recover_page_exports():
    now = timezone.now()
    cutoff = now - timedelta(minutes=4)
    stale = PageExportJob.objects.filter(status="processing", started_at__lt=cutoff)
    stale.update(status="failed", failure_code="page_export_timed_out", expires_at=now, updated_at=now)
    expired = list(
        PageExportJob.objects.filter(expires_at__lte=now).exclude(status="expired").order_by("expires_at")[:100]
    )
    for job in expired:
        if delete_artifact(job):
            PageExportJob.objects.filter(pk=job.pk).update(
                status="expired", artifact_key="", manifest={}, updated_at=now
            )
    PageExportJob.objects.filter(status="expired", expires_at__lt=now - timedelta(days=7)).delete(soft=False)
    for job_id in (
        PageExportJob.objects.filter(status="queued").order_by("created_at").values_list("pk", flat=True)[:100]
    ):
        queue_export(job_id)


@shared_task(soft_time_limit=180, time_limit=200)
def prune_page_wave2_history():
    for page_id, workspace_id in (
        PageVersion.objects.filter(source_revision__isnull=False)
        .order_by()
        .values_list("page_id", "workspace_id")
        .distinct()
        .iterator(chunk_size=200)
    ):
        try:
            with page_write_guard(workspace_id):
                prune_page_versions(page_id)
        except PageFenceError as error:
            if error.status_code != 503:
                raise
    PageEventOutbox.objects.filter(processed_at__lt=timezone.now() - timedelta(days=7)).delete()
    # Never reap committed history or idempotent selection registrations. Unclaimed upload-style
    # registrations older than a day cannot be inserted, even if their original actor is still an editor.
    with transaction.atomic():
        expired = PageEmbedRef.objects.filter(
            first_revision__isnull=True,
            expires_at__lt=timezone.now() - timedelta(days=1),
            linkcreationrequest__isnull=True,
        )
        ids = list(
            expired.select_for_update(of=("self",), skip_locked=True)
            .order_by("expires_at")
            .values_list("pk", flat=True)[:1000]
        )
        PageEmbedRef.objects.filter(pk__in=ids, first_revision__isnull=True).delete(soft=False)
