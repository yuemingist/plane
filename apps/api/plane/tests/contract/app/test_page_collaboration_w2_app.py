# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import io
from datetime import timedelta
from uuid import uuid4
from zipfile import ZipFile

import pytest
from django.utils import timezone

from plane.bgtasks.page_wave2_task import run_page_export
from plane.db.models import (
    LiveNodeRegistration,
    Notification,
    Page,
    PageAccessAck,
    PageAccessChange,
    PageCollectionMember,
    PageContentCommit,
    PageEventOutbox,
    PageSubscription,
    PageVersion,
    PageVersionCheckpoint,
    ProjectPage,
)
from plane.tests.contract.app.test_page_collaboration_w1_app import wiki_scope as shared_wiki_scope
from plane.utils.page_access_fence import finalize_change
from plane.utils.page_notifications import EDITED, deliver_group, page_event
from plane.utils.page_versions import materialize_checkpoint, record_checkpoint

pytestmark = [pytest.mark.contract, pytest.mark.django_db]
wiki_scope = shared_wiki_scope


def doc(text):
    return {
        "type": "doc",
        "content": [{"type": "paragraph", "attrs": {"id": "block-001"}, "content": [{"type": "text", "text": text}]}],
    }


def test_versions_diff_uses_exact_known_actor_and_current_revision(session_client, wiki_scope):
    w, _, collection, page, viewer, member, _ = wiki_scope
    base = PageVersion.objects.create(
        page=page,
        workspace_id=page.workspace_id,
        title="From",
        owned_by=page.owned_by,
        description_json=doc("Old text"),
        description_html="<p>Old text</p>",
        source_revision=2,
        schema_version=1,
        attribution_state="recorded",
    )
    Page.objects.filter(pk=page.pk).update(
        name="To",
        description_json=doc("New text"),
        description_html="<p>New text</p>",
        content_revision=3,
        content_schema_version=1,
    )
    PageContentCommit.objects.create(
        page=page,
        actor_id=member.member_id,
        update_id=uuid4(),
        epoch=1,
        revision=3,
        fingerprint="f" * 64,
        changed_blocks=["block-001", "@title"],
    )
    url = f"{w}/pages/{page.pk}/version-diff/?base={base.pk}&head=current"
    assert viewer.get(url).status_code == 404
    PageCollectionMember.objects.create(collection=collection, project_member=member, role="viewer")
    response = viewer.get(url)
    assert response.status_code == 200, response.data
    assert response.data["head"]["revision"] == "3"
    assert response.data["mode"] == "structured"
    block = next(value for value in response.data["changes"] if value["block_id"] == "block-001")
    assert block["contributors"][0]["id"] == member.member_id
    assert {segment["op"] for segment in block["segments"]} == {"keep", "insert", "delete"}
    assert session_client.get(f"{w}/pages/{page.pk}/versions/").data["results"][0]["source_revision"] == "2"
    assert session_client.get(f"{w}/pages/{page.pk}/versions/{base.pk}/").data["title"] == "From"


def test_checkpoint_publishes_once_and_restore_creates_a_new_revision(session_client, wiki_scope):
    w, project, _, page, _, _, _ = wiki_scope
    page.name = "Archive title"
    page.description_html = "<p>Archived revision</p>"
    page.description_json = doc("Archived revision")
    page.description_binary = b"\x00\x00"
    page.content_revision = 1
    page.content_schema_version = 1
    page.save()
    past = timezone.now() - timedelta(minutes=10)
    record_checkpoint(page, page.owned_by, past)
    checkpoint = PageVersionCheckpoint.objects.get(page=page)
    assert not PageVersion.objects.filter(page=page).exists()
    materialize_checkpoint(checkpoint)
    materialize_checkpoint(checkpoint)
    version = PageVersion.objects.get(page=page, source_revision=1)
    Page.objects.filter(pk=page.pk).update(
        content_revision=2, name="Current", description_html="<p>New</p>", description_json=doc("New")
    )
    boot = LiveNodeRegistration.objects.create(boot_id=uuid4(), deployment="test-wiki-w1")
    response = session_client.post(
        f"{w}/projects/{project.pk}/pages/{page.pk}/versions/{version.pk}/restore/", {}, format="json"
    )
    assert response.status_code == 202, response.data
    operation = PageAccessChange.objects.get(pk=response.data["operation_id"])
    finalize_change(operation.pk)
    assert Page.objects.get(pk=page.pk).content_revision == 2
    PageAccessAck.objects.create(operation=operation, node=boot, closed_count=0)
    finalize_change(operation.pk)
    page.refresh_from_db()
    restored = PageVersion.objects.get(page=page, source_revision=3)
    assert (
        page.content_revision == 3
        and restored.title == "Archive title"
        and restored.description_json == version.description_json
    )
    assert PageVersion.objects.get(pk=version.pk).source_revision == 1


def test_notifications_are_deduplicated_and_read_under_current_page_acl(session_client, wiki_scope):
    w, _, collection, page, viewer, member, _ = wiki_scope
    grant = PageCollectionMember.objects.create(collection=collection, project_member=member, role="viewer")
    subscription = f"{w}/pages/{page.pk}/subscription/"
    assert viewer.put(subscription, {}, format="json").data == {"subscribed": True}
    assert viewer.put(subscription, {}, format="json").status_code == 200
    assert len(session_client.get(f"{w}/pages/{page.pk}/subscribers/").data["results"]) == 1
    now = timezone.now()
    for rev in [1, 1, 2]:
        page_event(page, EDITED, page.owned_by_id, rev, now=now)
    cutoff = PageEventOutbox.objects.filter(page=page).first().window_end
    deliver_group(page.pk, EDITED, cutoff)
    deliver_group(page.pk, EDITED, cutoff)
    note = Notification.objects.get(entity_identifier=page.pk)
    assert note.title == "" and note.data["count"] == 2
    endpoint = f"{w}/users/notifications/"
    payload = viewer.get(endpoint + "?entity=page").data
    assert payload[0]["title"] == page.name
    assert viewer.get(endpoint + "unread/").data["total_unread_notifications_count"] == 1
    assert viewer.post(endpoint + "mark-all-read/", {"entity": "page"}, format="json").status_code == 200
    assert viewer.get(endpoint + "unread/").data["total_unread_notifications_count"] == 0
    PageCollectionMember.objects.filter(pk=grant.pk).delete()
    assert viewer.get(endpoint + "?entity=page").data == []
    assert viewer.get(endpoint + f"{note.pk}/").status_code == 404
    assert viewer.delete(endpoint + f"{note.pk}/").status_code == 404
    assert viewer.post(endpoint + f"{note.pk}/read/").status_code == 404


def test_overdue_windows_cannot_burst_above_rolling_delivery_cap(wiki_scope):
    _, _, collection, page, _, member, _ = wiki_scope
    PageCollectionMember.objects.create(collection=collection, project_member=member, role="viewer")
    sub = PageSubscription.objects.create(page=page, workspace_id=page.workspace_id, user_id=member.member_id)
    first = timezone.now() - timedelta(days=1)
    PageSubscription.objects.filter(pk=sub.pk).update(created_at=first)
    for offset in range(1, 15):
        page_event(page, EDITED, page.owned_by_id, offset, now=first + timedelta(hours=offset))
    for cutoff in PageEventOutbox.objects.filter(page=page).values_list("window_end", flat=True):
        deliver_group(page.pk, EDITED, cutoff)
    assert Notification.objects.filter(entity_identifier=page.pk, receiver_id=member.member_id).count() == 12


class FakeBucket:
    def __init__(self):
        self.objects = {}

    def upload_fileobj(self, handle, bucket, key, **kwargs):
        self.objects[key] = handle.read()

    def get_object(self, *, Bucket, Key):
        payload = self.objects[Key]
        return {"Body": Chunked(payload), "ContentLength": len(payload)}

    def delete_object(self, *, Bucket, Key):
        self.objects.pop(Key, None)


class Chunked(io.BytesIO):
    def iter_chunks(self, chunk_size):
        while payload := self.read(chunk_size):
            yield payload


def test_export_prunes_hidden_subtrees_and_revalidates_completed_download(wiki_scope, monkeypatch):
    w, project, collection, root, viewer, member, _ = wiki_scope
    grant = PageCollectionMember.objects.create(collection=collection, project_member=member, role="viewer")
    Page.objects.filter(pk=root.pk).update(
        description_html='<p>Readable root</p><iframe src="http://example.invalid"></iframe>'
    )
    hidden = Page.objects.create(
        workspace=root.workspace,
        collection=collection,
        position=0,
        parent=root,
        owned_by=root.owned_by,
        name="Hidden",
        access=Page.PRIVATE_ACCESS,
    )
    grandchild = Page.objects.create(
        workspace=root.workspace,
        collection=collection,
        position=0,
        parent=hidden,
        owned_by=root.owned_by,
        name="Skip descendants",
    )
    for page in [hidden, grandchild]:
        ProjectPage.objects.create(page=page, workspace=root.workspace, project=project)
    queued = []
    bucket = FakeBucket()
    monkeypatch.setattr("plane.bgtasks.page_wave2_task.queue_export", lambda oid: queued.append(oid))
    monkeypatch.setattr("plane.utils.page_exports.storage_client", lambda: bucket)
    monkeypatch.setattr("plane.app.views.page.exports.storage_client", lambda: bucket)
    endpoint = f"{w}/wiki/exports/"
    data = {"page_ids": [str(root.pk)], "format": "html", "include_children": True}
    with transaction_callbacks() as callbacks:
        first = viewer.post(endpoint, data, format="json", HTTP_IDEMPOTENCY_KEY="export-test")
        assert first.status_code == 202, first.data
    assert len(callbacks) >= 1 and queued == [first.data["id"]]
    assert viewer.post(endpoint, data, format="json", HTTP_IDEMPOTENCY_KEY="export-test").data["id"] == first.data["id"]
    assert (
        viewer.post(
            endpoint, {**data, "include_children": False}, format="json", HTTP_IDEMPOTENCY_KEY="export-test"
        ).status_code
        == 409
    )
    run_page_export.run(first.data["id"])
    status = viewer.get(endpoint + f"{first.data['id']}/").data
    assert status["status"] == "completed", status
    download = viewer.get(status["download_url"])
    assert download.status_code == 200
    with ZipFile(io.BytesIO(b"".join(download.streaming_content))) as archive:
        assert archive.namelist() == [f"page-{root.pk}.html"]
        html = archive.read(archive.namelist()[0])
        assert b"Readable root" in html and b"example.invalid" not in html
    PageCollectionMember.objects.filter(pk=grant.pk).delete()
    assert viewer.get(status["download_url"]).status_code == 404


def transaction_callbacks():
    from django.test import TestCase

    return TestCase.captureOnCommitCallbacks(execute=True)
