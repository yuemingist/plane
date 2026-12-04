# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import hashlib
import json
import re
from contextlib import closing
from time import monotonic

from botocore.exceptions import BotoCoreError, ClientError
from django.db import transaction
from django.http import Http404, StreamingHttpResponse
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import serializers
from rest_framework.response import Response

from plane.app.views.base import BaseAPIView
from plane.app.views.page.collaboration import get_fence
from plane.app.views.page.protocol import no_store
from plane.db.models import PageExportJob
from plane.utils.page_access_fence import PageFenceError, page_fence
from plane.utils.page_exports import (
    EXT,
    MAX_ROOTS,
    ExportError,
    checks_manifest,
    collect_pages,
    content_type,
    key_for,
    root_bridges,
    wants_zip,
)
from plane.utils.report_exports import export_bucket, storage_client


class ExportInput(serializers.Serializer):
    page_ids = serializers.ListField(child=serializers.UUIDField(), min_length=1, max_length=MAX_ROOTS)
    include_children = serializers.BooleanField(default=False)
    format = serializers.ChoiceField(choices=tuple(EXT))
    no_assets = serializers.BooleanField(default=True)


def response_data(job, slug):
    expired = job.expires_at is not None and job.expires_at <= timezone.now()
    status = "expired" if expired or job.status == "expired" else job.status
    return {
        "id": job.pk,
        "status": status,
        "format": job.format,
        "expires_at": job.expires_at,
        "failure_code": job.failure_code or None,
        "download_url": f"/api/workspaces/{slug}/wiki/exports/{job.pk}/download/" if status == "completed" else None,
    }


def check_roots(job):
    try:
        root_bridges(job.requester, job.workspace_id, job.roots)
    except ExportError:
        raise Http404 from None


class PageExportEndpoint(BaseAPIView):
    @transaction.atomic
    def post(self, request, slug):
        from plane.bgtasks.page_wave2_task import queue_export

        fence, _ = get_fence(request, slug, write=True)
        request_key = request.headers.get("Idempotency-Key", "")
        if not re.fullmatch(r"[!-~]{1,128}", request_key):
            raise serializers.ValidationError({"code": "export_idempotency_required"})
        data = ExportInput(data=request.data)
        data.is_valid(raise_exception=True)
        payload = data.validated_data.copy()
        payload["roots"] = list(dict.fromkeys(str(value) for value in payload.pop("page_ids")))
        digest = hashlib.sha256(request_key.encode()).hexdigest()
        fingerprint = hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()
        jobs = PageExportJob.objects.filter(workspace_id=fence.workspace_id)
        prior = jobs.filter(requester=request.user, request_key=digest).first()
        if prior:
            check_job(prior)
            if prior.payload_hash != fingerprint:
                raise PageFenceError(409, "export_idempotency_conflict")
            return no_store(Response(response_data(prior, slug), status=202))
        job = PageExportJob(
            workspace_id=fence.workspace_id,
            requester=request.user,
            request_key=digest,
            payload_hash=fingerprint,
            **payload,
        )
        check_roots(job)
        pending = jobs.filter(status__in=["queued", "processing"])
        if pending.filter(requester=request.user).count() >= 2 or pending.count() >= 5:
            raise PageFenceError(429, "page_export_rate_limited")
        # Check current authorized tree size at enqueue; the worker independently re-plans it.
        try:
            collect_pages(job)
        except ExportError as exc:
            if exc.code == "page_export_scope_not_found":
                raise Http404 from None
            raise PageFenceError(413, exc.code) from None
        job.save(created_by_id=request.user.pk)
        transaction.on_commit(lambda: queue_export(job.pk), robust=True)
        return no_store(Response(response_data(job, slug), status=202))

    def get(self, request, slug, export_id):
        job, _ = export_scope(request, slug, export_id)
        return no_store(Response(response_data(job, slug)))


def export_scope(request, slug, export_id):
    fence, _ = get_fence(request, slug)
    job = get_object_or_404(
        PageExportJob.objects.filter(workspace_id=fence.workspace_id, requester=request.user).select_related(
            "requester"
        ),
        pk=export_id,
    )
    check_job(job)
    return job, fence.epoch


def check_job(job):
    try:
        if job.status == "completed":
            if not checks_manifest(job):
                raise Http404
        else:
            check_roots(job)
    except ExportError:
        raise Http404 from None


class PageExportDownload(BaseAPIView):
    def get(self, request, slug, export_id):
        job, epoch = export_scope(request, slug, export_id)
        if job.status == "expired" or (job.expires_at and job.expires_at <= timezone.now()):
            raise PageFenceError(410, "page_export_expired")
        if job.status != "completed":
            raise PageFenceError(409, "page_export_not_ready")
        if job.artifact_key != key_for(job):
            raise Http404
        try:
            asset = storage_client().get_object(Bucket=export_bucket(), Key=job.artifact_key)
        except (BotoCoreError, ClientError):
            raise PageFenceError(503, "page_export_unavailable") from None

        def stream():
            lease = monotonic() + 1
            with closing(asset["Body"]) as body:
                for chunk in body.iter_chunks(chunk_size=128 * 1024):
                    fence = page_fence(job.workspace_id)
                    if not fence or fence.pending_operation or fence.epoch != epoch or timezone.now() >= job.expires_at:
                        return
                    now = monotonic()
                    if now >= lease:
                        try:
                            if not checks_manifest(job):
                                return
                        except ExportError:
                            return
                        lease = now + 1
                    yield chunk

        suffix = "zip" if wants_zip(job) else EXT[job.format]
        response = StreamingHttpResponse(
            stream(),
            content_type=content_type(job),
            headers={
                "Content-Disposition": f'attachment; filename="pages-{job.pk}.{suffix}"',
                "Cache-Control": "private, no-store",
                "X-Content-Type-Options": "nosniff",
            },
        )
        if "ContentLength" in asset:
            response["Content-Length"] = asset["ContentLength"]
        return response
