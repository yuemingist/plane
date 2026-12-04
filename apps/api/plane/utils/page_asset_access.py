# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import re
from contextlib import closing

from botocore.exceptions import BotoCoreError, ClientError
from django.conf import settings
from django.http import Http404, StreamingHttpResponse
from django.utils.http import content_disposition_header

from plane.db.models import FileAsset, Page
from plane.settings.storage import S3Storage
from plane.utils.page_access_fence import PageFenceError, page_fence, page_write_guard
from plane.utils.page_policy import accessible_page_links
from plane.utils.path_validator import sanitize_filename


VIDEO_TYPES = frozenset({"video/mp4", "video/webm"})
DOCUMENT_TYPES = frozenset(
    {
        "application/pdf",
        "application/zip",
        "application/msword",
        "application/vnd.ms-excel",
        "application/vnd.ms-powerpoint",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "text/plain",
        "text/markdown",
        "text/csv",
    }
)
PAGE_ASSET_TYPES = settings.INLINE_SAFE_MIME_TYPES | VIDEO_TYPES | DOCUMENT_TYPES
VERIFY_KEY = "page_verified_v1"


def valid_page_asset_prefix(mime, header):
    if mime in ("image/jpeg", "image/jpg"):
        return header.startswith(b"\xff\xd8\xff")
    if mime == "image/png":
        return header.startswith(b"\x89PNG\r\n\x1a\n")
    if mime == "image/gif":
        return header.startswith((b"GIF87a", b"GIF89a"))
    if mime == "image/webp":
        return header.startswith(b"RIFF") and header[8:12] == b"WEBP"
    if mime == "video/mp4":
        return header[4:8] == b"ftyp"
    if mime == "video/webm":
        return header.startswith(b"\x1a\x45\xdf\xa3") and b"webm" in header[:256]
    if mime == "application/pdf":
        return header.startswith(b"%PDF-")
    if mime == "application/zip" or mime.startswith("application/vnd.openxmlformats-"):
        return header.startswith((b"PK\x03\x04", b"PK\x05\x06"))
    if mime in ("application/msword", "application/vnd.ms-excel", "application/vnd.ms-powerpoint"):
        return header.startswith(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1")
    if mime in ("text/plain", "text/markdown", "text/csv"):
        return not re.search(rb"[\x00-\x08\x0b\x0c\x0e-\x1f]", header)
    return False


def verified_metadata(asset):
    entry = asset.storage_metadata.get(VERIFY_KEY) if isinstance(asset.storage_metadata, dict) else None
    if not isinstance(entry, dict):
        return None
    mime, size, etag = entry.get("mime"), entry.get("size"), entry.get("etag")
    if (
        isinstance(mime, str)
        and mime in PAGE_ASSET_TYPES
        and type(size) is int
        and 0 < size <= settings.FILE_SIZE_LIMIT
        and isinstance(etag, str)
        and re.fullmatch(r'"[a-fA-F0-9-]+"', etag)
    ):
        return entry
    return None


def confirm_page_asset(actor, asset):
    if (
        not asset.page_id
        or not asset.project_id
        or asset.created_by_id != actor.pk
        or asset.is_deleted
        or asset.entity_type != FileAsset.EntityTypeContext.PAGE_DESCRIPTION
        or not accessible_page_links(actor, workspace_id=asset.workspace_id, project_id=asset.project_id, intent="edit")
        .filter(page_id=asset.page_id, page__is_locked=False, page__archived_at__isnull=True)
        .exists()
    ):
        raise Http404
    mime = asset.attributes.get("type")
    if mime not in PAGE_ASSET_TYPES:
        raise PageFenceError(400, "invalid_page_asset")
    # Verify against configured object storage, never arbitrary client URLs or mutable request attributes.
    storage = S3Storage()
    try:
        scope = {"Bucket": storage.aws_storage_bucket_name, "Key": asset.asset.name}
        head = storage.s3_client.head_object(**scope)
        size, etag = head.get("ContentLength", 0), head.get("ETag", "")
        if (
            not 0 < size <= min(asset.size, settings.FILE_SIZE_LIMIT)
            or head.get("ContentType") != mime
            or not re.fullmatch(r'"[a-fA-F0-9-]+"', etag)
        ):
            raise PageFenceError(400, "invalid_page_asset")
        result = storage.s3_client.get_object(**scope, Range=f"bytes=0-{min(size, 512) - 1}", IfMatch=etag)
        with closing(result["Body"]) as body:
            if not valid_page_asset_prefix(mime, body.read(512)):
                raise PageFenceError(400, "invalid_page_asset")
    except (BotoCoreError, ClientError):
        raise PageFenceError(409, "page_asset_upload_unconfirmed") from None
    with page_write_guard(asset.workspace_id):
        if (
            not accessible_page_links(
                actor, workspace_id=asset.workspace_id, project_id=asset.project_id, intent="edit"
            )
            .filter(page_id=asset.page_id, page__is_locked=False, page__archived_at__isnull=True)
            .exists()
        ):
            raise Http404
        if not FileAsset.objects.filter(
            pk=asset.pk,
            asset=asset.asset.name,
            page_id=asset.page_id,
            project_id=asset.project_id,
            created_by=actor,
            is_deleted=False,
        ).update(
            is_uploaded=True,
            size=size,
            storage_metadata={VERIFY_KEY: {"mime": mime, "size": size, "etag": etag}},
        ):
            raise Http404


def ensure_rich_assets(page, actor, bindings):
    if not bindings:
        return
    bridges = accessible_page_links(actor, workspace_id=page.workspace_id).filter(page_id=page.pk)
    rows = (
        FileAsset.objects.filter(
            pk__in=bindings,
            page=page,
            workspace_id=page.workspace_id,
            project_id__in=bridges.values("project_id"),
            entity_type=FileAsset.EntityTypeContext.PAGE_DESCRIPTION,
            is_deleted=False,
            is_uploaded=True,
        )
        .select_for_update()
        .in_bulk()
    )
    if set(rows) != set(bindings):
        raise PageFenceError(400, "invalid_page_asset")
    for key, asset in rows.items():
        metadata = verified_metadata(asset)
        if not metadata or ("video" in bindings[key] and metadata["mime"] not in VIDEO_TYPES):
            raise PageFenceError(400, "invalid_page_asset")


def fenced_page_asset(asset):
    if not asset.workspace_id or not (
        asset.page_id or asset.entity_type == FileAsset.EntityTypeContext.PAGE_DESCRIPTION
    ):
        return False
    fence = page_fence(asset.workspace_id)
    return bool(
        (fence and fence.protocol_enabled)
        or verified_metadata(asset)
        or (asset.page_id and Page.objects.filter(pk=asset.page_id, content_schema_version=2).exists())
    )


def proxy_page_asset(request, asset, *, inline=False):
    if not fenced_page_asset(asset):
        return None
    if (
        not asset.page_id
        or not asset.is_uploaded
        or asset.is_deleted
        or not asset.is_project_accessible_to(request.user)
    ):
        raise Http404
    fence = page_fence(asset.workspace_id)
    if not fence or not fence.protocol_enabled:
        raise Http404
    range_value = request.headers.get("Range")
    checked = verified_metadata(asset)
    arguments = {"IfMatch": checked["etag"]} if checked else {}
    if range_value:
        if not re.fullmatch(r"bytes=(?:\d{1,12}-\d{0,12}|-\d{1,12})", range_value):
            raise PageFenceError(416, "invalid_range")
        arguments["Range"] = range_value
    storage = S3Storage()  # Internal object-store endpoint, not the request Host header.
    try:
        artifact = storage.s3_client.get_object(
            Bucket=storage.aws_storage_bucket_name, Key=asset.asset.name, **arguments
        )
    except ClientError as exc:
        status = exc.response.get("ResponseMetadata", {}).get("HTTPStatusCode")
        if status == 416:
            raise PageFenceError(416, "invalid_range") from None
        if status in (404, 412):
            raise Http404 from None
        raise PageFenceError(503, "page_asset_unavailable") from None
    except BotoCoreError:
        raise PageFenceError(503, "page_asset_unavailable") from None
    mime = artifact.get("ContentType", "").split(";", 1)[0]
    if checked and mime != checked["mime"]:
        artifact["Body"].close()
        raise Http404
    inline = inline and (mime in settings.INLINE_SAFE_MIME_TYPES or (checked and mime in VIDEO_TYPES))

    def stream():
        with closing(artifact["Body"]) as body:
            for chunk in body.iter_chunks(chunk_size=128 * 1024):
                current = page_fence(asset.workspace_id)
                if (
                    not current
                    or not current.protocol_enabled
                    or current.pending_operation
                    or current.epoch != fence.epoch
                    or not FileAsset.objects.filter(
                        pk=asset.pk, page_id=asset.page_id, is_deleted=False, is_uploaded=True
                    ).exists()
                    or not asset.is_project_accessible_to(request.user)
                ):
                    break
                yield chunk

    response = StreamingHttpResponse(
        stream(), status=206 if range_value else 200, content_type=mime if inline else "application/octet-stream"
    )
    response["Content-Disposition"] = content_disposition_header(
        not inline, sanitize_filename(asset.attributes.get("name") or "attachment")
    )
    response["X-Content-Type-Options"] = "nosniff"
    response["Cache-Control"] = "private, no-store"
    response["Accept-Ranges"] = "bytes"
    if "ContentLength" in artifact:
        response["Content-Length"] = str(artifact["ContentLength"])
    if "ContentRange" in artifact:
        response["Content-Range"] = artifact["ContentRange"]
    return response
