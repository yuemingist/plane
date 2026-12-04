# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import base64
import hashlib
import hmac
import json
import logging
import re
import secrets
import time
from contextlib import closing
from datetime import timedelta
from html import escape
from tempfile import SpooledTemporaryFile
from urllib.parse import urlparse
from uuid import UUID
from zipfile import ZIP_DEFLATED, ZipFile

import nh3
import requests
from botocore.exceptions import BotoCoreError, ClientError
from bs4 import BeautifulSoup, NavigableString
from django.conf import settings
from django.utils import timezone

from plane.db.models import FileAsset, Page, PageExportJob
from plane.settings.storage import S3Storage
from plane.utils.page_access_fence import page_write_guard
from plane.utils.page_asset_access import valid_page_asset_prefix, verified_metadata
from plane.utils.page_notifications import subscription_scope
from plane.utils.page_policy import accessible_page_links, accessible_pages
from plane.utils.report_exports import export_bucket, storage_client

MAX_ROOTS = 20
MAX_PAGES = 200
MAX_DEPTH = 16
MAX_BODY = 20 * 1024 * 1024
MAX_ASSETS = 30 * 1024 * 1024
MAX_ARTIFACT = 50 * 1024 * 1024
MAX_ONE_ASSET = 8 * 1024 * 1024
MIME = {"markdown": "text/markdown; charset=utf-8", "html": "text/html; charset=utf-8", "pdf": "application/pdf"}
EXT = {"markdown": "md", "html": "html", "pdf": "pdf"}
IMAGE = {"image/png": "png", "image/jpeg": "jpg", "image/webp": "webp"}
ASSET_TYPES = {
    **IMAGE,
    "application/pdf": "pdf",
    "text/plain": "txt",
    "text/markdown": "md",
    "text/csv": "csv",
    "application/zip": "zip",
    "application/msword": "doc",
    "application/vnd.ms-excel": "xls",
    "application/vnd.ms-powerpoint": "ppt",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
    "video/mp4": "mp4",
    "video/webm": "webm",
}
LOG = logging.getLogger(__name__)


class ExportError(Exception):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


def eligible_links(user, workspace_id):
    scope = subscription_scope(user, workspace_id)
    return accessible_page_links(user, workspace_id=workspace_id).filter(pk__in=scope.order_by().values("pk"))


def root_bridges(user, workspace_id, ids):
    allowed = {}
    for page, project in (
        eligible_links(user, workspace_id)
        .filter(page_id__in=ids)
        .order_by("project_id")
        .values_list("page_id", "project_id")
    ):
        allowed.setdefault(str(page), str(project))
    if set(allowed) != set(map(str, ids)):
        raise ExportError("page_export_scope_not_found")
    return allowed


def collect_pages(job):
    user = job.requester
    roots = root_bridges(user, job.workspace_id, job.roots)
    output = {}
    for root, root_project in roots.items():
        scope = accessible_pages(user, workspace_id=job.workspace_id, project_id=root_project).filter(
            pk__in=eligible_links(user, job.workspace_id).filter(project_id=root_project).values("page_id")
        )
        scope = scope.only("id", "workspace_id", "collection_id")
        root_page = scope.filter(pk=root).first()
        if root_page is None:
            raise ExportError("page_export_scope_not_found")
        layer = [root_page]
        visited = set()
        depth = 0
        while layer:
            for page in layer:
                if page.pk in visited:
                    raise ExportError("page_export_invalid_tree")
                visited.add(page.pk)
                output.setdefault(page.pk, root_project)
                if len(output) > MAX_PAGES:
                    raise ExportError("page_export_limit")
            if not job.include_children:
                break
            # Never recurse past an invisible child or across collection/bridge boundaries.
            layer = list(
                scope.filter(parent_id__in=[p.pk for p in layer], collection_id=root_page.collection_id).order_by(
                    "position", "id"
                )[: MAX_PAGES + 1]
            )
            depth += 1
            if layer and depth > MAX_DEPTH:
                raise ExportError("page_export_limit")
    return output


def key_for(job):
    return f"page-exports/{job.workspace_id}/{job.pk}.artifact"


def wants_zip(job):
    return len(job.roots) > 1 or job.include_children or (job.format != "pdf" and not job.no_assets)


def content_type(job):
    return "application/zip" if wants_zip(job) else MIME[job.format]


def checks_manifest(job):
    root_bridges(job.requester, job.workspace_id, job.roots)
    manifest = job.manifest
    if not isinstance(manifest, dict) or not isinstance(manifest.get("pages"), list) or not manifest["pages"]:
        return False
    pairs = {(item["id"], item["project"]) for item in manifest["pages"]}
    allowed = {
        (str(page), str(project))
        for page, project in eligible_links(job.requester, job.workspace_id)
        .filter(page_id__in={pair[0] for pair in pairs})
        .values_list("page_id", "project_id")
    }
    if not pairs <= allowed:
        return False
    expected_assets = {
        (entry["id"], entry["page"], entry["stamp"], entry["key"]) for entry in manifest.get("assets", [])
    }
    current = {
        (str(a.pk), str(a.page_id), a.updated_at.isoformat(), hashlib.sha256(a.asset.name.encode()).hexdigest())
        for a in FileAsset.objects.filter(
            pk__in={x[0] for x in expected_assets},
            workspace_id=job.workspace_id,
            page_id__in={x[0] for x in pairs},
            is_uploaded=True,
            is_deleted=False,
            entity_type=FileAsset.EntityTypeContext.PAGE_DESCRIPTION,
        )
    }
    return expected_assets <= current


def asset_reference(value):
    if not isinstance(value, str) or not value or ("/" in value and not value.startswith("/api/assets/v2/workspaces/")):
        return None
    try:
        return UUID(value.rstrip("/").rsplit("/", 1)[-1])
    except ValueError:
        return None


def looks_like_image(body, mime):
    return (
        (mime == "image/png" and body.startswith(b"\x89PNG\r\n\x1a\n"))
        or (mime == "image/jpeg" and body.startswith(b"\xff\xd8\xff"))
        or (mime == "image/webp" and body.startswith(b"RIFF") and body[8:12] == b"WEBP")
    )


class Assets:
    def __init__(self, job):
        self.job = job
        self.entries = {}
        self.manifest = {}
        self.consumed = 0

    def read(self, attribute, page, project, *, image, rich=False):
        if self.job.no_assets:
            return None
        asset_id = asset_reference(attribute)
        if not asset_id:
            return None
        if asset_id in self.entries:
            path, mime, _, page_id = self.entries[asset_id]
            return (path, mime) if page_id == page.pk else None
        asset = FileAsset.objects.filter(
            pk=asset_id,
            page=page,
            workspace_id=page.workspace_id,
            is_uploaded=True,
            is_deleted=False,
            entity_type=FileAsset.EntityTypeContext.PAGE_DESCRIPTION,
        ).first()
        if not asset or (asset.project_id and str(asset.project_id) != project):
            return None
        if not asset.is_project_accessible_to(self.job.requester):
            return None
        checked = verified_metadata(asset)
        if rich and not checked:
            return None
        store = S3Storage()
        # This is an object read against configured storage, not an arbitrary URL resolver.
        metadata = store.s3_client.head_object(Bucket=store.aws_storage_bucket_name, Key=asset.asset.name)
        mime = metadata.get("ContentType", "").split(";", 1)[0].lower()
        if mime not in ASSET_TYPES or (image and mime not in IMAGE) or (self.job.format == "pdf" and not image):
            return None
        size = metadata.get("ContentLength", 0)
        if checked and (metadata.get("ETag"), size, mime) != (checked["etag"], checked["size"], checked["mime"]):
            return None
        if not 0 < size <= MAX_ONE_ASSET or self.consumed + size > MAX_ASSETS:
            raise ExportError("page_export_asset_limit")
        stored = store.s3_client.get_object(
            Bucket=store.aws_storage_bucket_name,
            Key=asset.asset.name,
            **({"IfMatch": metadata["ETag"]} if metadata.get("ETag") else {}),
        )
        with closing(stored["Body"]) as stream:
            body = stream.read(size + 1)
        if len(body) != size:
            raise ExportError("page_export_asset_changed")
        if (image and not looks_like_image(body, mime)) or (rich and not valid_page_asset_prefix(mime, body[:512])):
            return None
        path = f"assets/{asset_id}.{ASSET_TYPES[mime]}"
        self.entries[asset_id] = (path, mime, body, page.pk)
        self.manifest[asset_id] = {
            "id": str(asset_id),
            "page": str(page.pk),
            "stamp": asset.updated_at.isoformat(),
            "key": hashlib.sha256(asset.asset.name.encode()).hexdigest(),
        }
        self.consumed += size
        return path, mime


TAGS = {
    "b",
    "strong",
    "em",
    "i",
    "s",
    "del",
    "p",
    "br",
    "hr",
    "blockquote",
    "code",
    "pre",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "ul",
    "ol",
    "li",
    "table",
    "thead",
    "tbody",
    "tr",
    "th",
    "td",
    "div",
    "section",
    "img",
    "a",
    "input",
    "label",
    "span",
}


def build_html(page, project, assets):
    soup = BeautifulSoup(page.description_html or "", "html.parser")
    pdf_assets = {}
    for tag in list(soup.find_all(True)):
        if not tag.name:
            continue
        name = tag.name.lower()
        kind = tag.get("data-type", "")
        if name in ("script", "style", "iframe", "object", "link", "svg", "form", "embed", "template"):
            tag.decompose()
            continue
        if name in (
            "issue-embed-component",
            "work-item-embed",
            "page-embed-component",
            "page-embed",
            "mention-component",
        ):
            placeholder = soup.new_tag("span" if name == "mention-component" else "p")
            placeholder.string = "[Reference]"
            tag.replace_with(placeholder)
            tag.decompose()
            continue
        if kind in ("mermaid", "equation-block", "equation-inline") or any(
            value in name for value in ("mermaid", "equation", "formula", "math")
        ):
            code = soup.new_tag("code")
            source = tag.get("data-code") or tag.get("data-latex") or tag.get("source") or tag.get("latex")
            code.string = source or tag.get_text() or "[Diagram or equation]"
            if kind == "equation-inline":
                tag.replace_with(code)
            else:
                block = soup.new_tag("pre")
                block.append(code)
                tag.replace_with(block)
            tag.decompose()
            continue
        rich_asset = kind in ("attachment", "video")
        if (
            rich_asset
            or name == "img"
            or any(value in name for value in ("image-component", "file-attachment", "attachment", "video"))
        ):
            image = name == "img" or "image" in name
            label = "Image" if image else "Video" if kind == "video" or "video" in name else "Attachment"
            asset = assets.read(
                tag.get("data-asset-id") or tag.get("asset_id") or tag.get("src"),
                page,
                project,
                image=image,
                rich=rich_asset,
            )
            if not asset:
                placeholder = soup.new_tag("p")
                placeholder.string = f"[{label}]"
                tag.replace_with(placeholder)
                tag.decompose()
                continue
            path, _ = asset
            e = soup.new_tag("img" if image else "a")
            if image:
                e.attrs = {"src": path, "alt": label}
                if assets.job.format == "pdf":
                    pdf_assets[path] = next(
                        (mime, data) for key, mime, data, _ in assets.entries.values() if key == path
                    )
            else:
                e.attrs = {"href": path}
                e.string = label
            tag.replace_with(e)
            tag.decompose()
            continue
        if kind in ("columns", "column", "tabs", "tab") or name in (
            "columns",
            "column",
            "tabs",
            "tab",
            "columns-component",
            "column-component",
            "tabs-component",
            "tab-component",
        ):
            heading = tag.get("data-label") or tag.get("label") or tag.get("title")
            tag.name = "section"
            if kind == "column" and assets.job.format == "markdown":
                # Number each linearized column without dropping its inactive/hidden siblings.
                parent = tag.parent
                columns = parent.find_all(["section", "div"], recursive=False) if parent else [tag]
                index = next((i for i, column in enumerate(columns, 1) if column is tag), 1)
                heading = f"Column {index}"
                if index > 1:
                    tag.insert(0, soup.new_tag("hr"))
            if heading and isinstance(heading, str):
                label = soup.new_tag("h3")
                label.string = heading[:80]
                tag.insert(0, label)
            tag.attrs = {}
        if tag.name == "a":
            # Preserve link text, not a URL from the document (which may be a secret or bearer URL).
            tag.name = "span"
        if tag.name == "input" and tag.get("type") != "checkbox":
            tag.decompose()
            continue
        tag.attrs = {k: v for k, v in tag.attrs.items() if k in ("colspan", "rowspan", "checked", "type", "data-type")}
    if assets.job.format == "markdown":
        for node in list(soup.find_all(string=True)):
            if node.parent and node.parent.name not in ("code", "pre"):
                node.replace_with(NavigableString(re.sub(r"([\\\[\]!])", r"\\\1", str(node))))
    safe = nh3.clean(
        str(soup),
        tags=TAGS,
        attributes={
            "img": {"src", "alt"},
            "a": {"href"},
            "input": {"type", "checked"},
            "li": {"data-type"},
            "th": {"colspan", "rowspan"},
            "td": {"colspan", "rowspan"},
        },
        url_schemes=set(),
        link_rel=None,
    )
    return safe, pdf_assets


def render_internal(format, html, title, images):
    url = settings.PAGE_LIVE_INTERNAL_URL.rstrip("/") + "/internal/page-export/"
    path = urlparse(url)
    secret = settings.PAGE_LIVE_INTERNAL_SECRET
    if not secret or path.scheme not in ("http", "https") or not path.netloc:
        raise ExportError("page_export_renderer_unavailable")
    body = json.dumps(
        {
            "format": format,
            "html": html,
            "title": title,
            "assets": {
                k: {"mime": mime, "data": base64.b64encode(data).decode()} for k, (mime, data) in images.items()
            },
        },
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode()
    if len(body) > 32 * 1024 * 1024:
        raise ExportError("page_export_limit")
    timestamp = str(int(time.time()))
    nonce = secrets.token_hex(16)
    text = "\n".join(["POST", path.path, timestamp, nonce, hashlib.sha256(body).hexdigest()])
    signature = hmac.digest(secret.encode(), text.encode(), "sha256").hex()
    with requests.post(
        url,
        data=body,
        headers={"Content-Type": "application/json", "Authorization": f"PageLive {timestamp}:{nonce}:{signature}"},
        allow_redirects=False,
        stream=True,
        timeout=(1, 20),
    ) as response:
        if response.status_code != 200:
            raise ExportError("page_export_renderer_unavailable")
        output = bytearray()
        for chunk in response.iter_content(chunk_size=64 * 1024):
            output.extend(chunk)
            if len(output) > MAX_ARTIFACT:
                raise ExportError("page_export_limit")
        if format == "pdf" and not output.startswith(b"%PDF-"):
            raise ExportError("page_export_renderer_invalid")
        return bytes(output)


def build_artifact(job):
    bridges = collect_pages(job)
    assets = Assets(job)
    manifest = {"pages": []}
    # Load one committed projection at a time. The tree limit by itself does not bound
    # the sum of its document bodies, and order must remain stable within the archive.
    snapshots = Page.objects.filter(workspace_id=job.workspace_id).only(
        "name", "workspace_id", "description_html", "content_revision"
    )
    artifact = SpooledTemporaryFile(max_size=1024 * 1024, mode="w+b")
    archive = ZipFile(artifact, mode="w", compression=ZIP_DEFLATED) if wants_zip(job) else None
    try:
        size, rendered_size = 0, 0
        for page_id, project in bridges.items():
            page = snapshots.filter(pk=page_id).first()
            if not page:
                raise ExportError("page_export_scope_not_found")
            manifest["pages"].append({"id": str(page_id), "project": project, "revision": str(page.content_revision)})
            raw = page.description_html or ""
            size += len(raw.encode())
            if size > MAX_BODY:
                raise ExportError("page_export_limit")
            safe, images = build_html(page, project, assets)
            if job.format == "html":
                rendered = (
                    '<!doctype html><html><meta charset="utf-8">'
                    '<meta http-equiv="Content-Security-Policy" '
                    "content=\"default-src 'none'; img-src 'self' file:; base-uri 'none'; form-action 'none'\">"
                    f"<title>{escape(page.name)}</title><body><h1>{escape(page.name)}</h1>{safe}</body></html>"
                ).encode()
            else:
                rendered = render_internal(job.format, safe, page.name, images)
            rendered_size += len(rendered)
            if rendered_size + (assets.consumed if job.format != "pdf" else 0) > MAX_ARTIFACT:
                raise ExportError("page_export_limit")
            if archive:
                archive.writestr(f"page-{page.pk}.{EXT[job.format]}", rendered)
            else:
                artifact.write(rendered)
        if archive:
            if job.format != "pdf":
                for path, _, body, _ in assets.entries.values():
                    archive.writestr(path, body)
            archive.close()
        manifest["assets"] = list(assets.manifest.values())
        if artifact.tell() > MAX_ARTIFACT:
            raise ExportError("page_export_limit")
        artifact.seek(0)
        return artifact, manifest
    except BaseException:
        if archive:
            archive.close()
        artifact.close()
        raise


def generate_export(job):
    try:
        artifact, manifest = build_artifact(job)
        with artifact:
            storage_client().upload_fileobj(
                artifact,
                export_bucket(),
                key_for(job),
                ExtraArgs={"ContentType": content_type(job), "CacheControl": "private, no-store"},
            )
        with page_write_guard(job.workspace_id):
            job = PageExportJob.objects.select_for_update().get(pk=job.pk)
            if job.status != "processing":
                raise ExportError("page_export_expired")
            job.manifest = manifest
            if not checks_manifest(job):
                raise ExportError("page_export_scope_not_found")
            job.status = "completed"
            job.artifact_key = key_for(job)
            job.expires_at = timezone.now() + timedelta(hours=24)
            job.save(update_fields=["status", "artifact_key", "expires_at", "manifest", "updated_at"])
    except Exception as exc:
        code = exc.code if isinstance(exc, ExportError) else "page_export_unavailable"
        PageExportJob.objects.filter(pk=job.pk, status="processing").update(
            status="failed",
            failure_code=code,
            expires_at=timezone.now() + timedelta(hours=24),
            updated_at=timezone.now(),
        )
        delete_artifact(job)
        LOG.warning("Page export ended with %s (job %s)", code, job.pk)


def delete_artifact(job):
    try:
        storage_client().delete_object(Bucket=export_bucket(), Key=key_for(job))
        return True
    except (BotoCoreError, ClientError):
        LOG.warning("Could not remove page export object for job %s", job.pk)
        return False
