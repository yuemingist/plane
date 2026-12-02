# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from datetime import timedelta

from celery import shared_task
from django.db.models import Q
from django.utils import timezone

from plane.bgtasks.export_task import discard
from plane.db.models import ExporterHistory
from plane.utils.report_exports import storage_key


@shared_task
def delete_old_s3_link():
    now = timezone.now()
    expired = ExporterHistory.objects.filter(
        Q(expires_at__lte=now) | Q(url__isnull=False, created_at__lte=now - timedelta(days=8))
    ).exclude(key="")
    for job in expired.only("id", "workspace_id", "key", "expires_at").iterator(chunk_size=200):
        own_key = job.key == storage_key(job)
        legacy_key = job.expires_at is None and job.key.startswith(f"{job.workspace_id}/export-")
        if (own_key or legacy_key) and discard(job.key, legacy=legacy_key):
            expired.filter(pk=job.pk, key=job.key).update(key="", url=None, download_scope=None)
