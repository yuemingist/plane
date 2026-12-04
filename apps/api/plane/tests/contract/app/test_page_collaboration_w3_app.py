# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import base64
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from io import BytesIO
from threading import Barrier
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from django.utils import timezone
from rest_framework.test import APIClient

from plane.app.views.page.protocol import InternalPageLiveEndpoint
from plane.db.models import (
    FileAsset,
    Issue,
    LinkCreationRequest,
    LiveNodeRegistration,
    Page,
    PageAccessAck,
    PageAccessChange,
    PageCollectionMember,
    PageEmbedRef,
    PageLiveSession,
    PageVersion,
    PageWorkItemLink,
    Project,
    ProjectMember,
    ProjectPage,
    Workspace,
    WorkspaceMember,
)
from plane.tests.contract.app.test_page_collaboration_w1_app import wiki_scope as shared_wiki_scope
from plane.utils.page_access_fence import PageFenceError, finalize_change

pytestmark = [pytest.mark.contract, pytest.mark.django_db]
wiki_scope = shared_wiki_scope


def issue_url(w, project, issue):
    return f"{w}/projects/{project.pk}/issues/{issue.pk}/page-links/"


def live_connection(page, project, actor, settings, *, capable=2):
    browser = APIClient()
    browser.force_login(actor)
    node = LiveNodeRegistration.objects.create(
        boot_id=uuid4(), deployment=settings.PAGE_LIVE_DEPLOYMENT, schema_version=2
    )
    session = PageLiveSession.objects.create(
        page=page,
        actor=actor,
        session_id=browser.session.session_key,
        node=node,
        project=project,
        epoch=1,
        mode="editor",
        expires_at=timezone.now() + timedelta(minutes=2),
        schema_version=capable,
    )
    return browser, node, session


def commit(node, session, revision, body, html, *, version=2):
    return InternalPageLiveEndpoint().commit(
        node,
        session.page_id,
        {
            "session_handle": str(session.pk),
            "epoch": "1",
            "base_revision": str(revision),
            "update_id": str(uuid4()),
            "schema_version": version,
            "description_binary": base64.b64encode(uuid4().bytes).decode(),
            "description_json": body,
            "description_html": html,
            "title": "Canonical",
        },
    )


def opaque(ref):
    return (
        {
            "type": "doc",
            "content": [
                {
                    "type": "issue-embed-component",
                    "attrs": {"kind": "issue", "ref_id": str(ref), "block_id": "identity"},
                }
            ],
        },
        f'<issue-embed-component data-kind="issue" data-ref-id="{ref}" data-block-id="identity">'
        "</issue-embed-component>",
    )


def enable(fence):
    fence.schema_v2_write_enabled = True
    fence.save(update_fields=["schema_v2_write_enabled"])


def test_two_ends_and_independent_sources_only_committed_revision(session_client, wiki_scope, settings):
    w, project, collection, page, viewer, viewer_member, fence = wiki_scope
    _, node, live = live_connection(page, project, page.owned_by, settings)
    enable(fence)
    other = Project.objects.create(workspace=page.workspace, name="Other target", identifier="OTH")
    ProjectMember.objects.create(project=other, workspace=page.workspace, member=page.owned_by, role=20)
    issue = Issue.objects.create(project=other, name="target visible only to its project")
    route = f"{w}/pages/{page.pk}"
    links, embeds = f"{route}/work-item-links/", f"{route}/embed-refs/"
    assert viewer.get(issue_url(w, other, issue)).status_code == 404
    for _ in range(2):
        assert session_client.post(links, {"issue_id": str(issue.pk)}, format="json").status_code == 201
    assert PageWorkItemLink.objects.count() == 1
    PageWorkItemLink.objects.create(workspace=page.workspace, page=page, issue=issue, source="selection")
    registered = session_client.post(embeds, {"kind": "issue", "target_id": str(issue.pk)}, format="json")
    assert registered.status_code == 201, registered.data
    ref = registered.data["ref_id"]
    assert session_client.get(links).data["results"][0]["sources"] == ["manual", "selection"]
    assert commit(node, live, 0, *opaque(ref)).status_code == 200
    assert session_client.get(links).data["results"][0]["sources"] == ["manual", "selection", "embed"]
    response = session_client.get(issue_url(w, other, issue))
    assert response.status_code == 200, response.data
    assert response.data["results"] == [
        {"id": page.pk, "name": "Canonical", "project_id": project.pk, "sources": ["manual", "selection", "embed"]}
    ]

    grant = PageCollectionMember.objects.create(collection=collection, project_member=viewer_member, role="viewer")
    assert viewer.get(links).data == {"results": [], "next_cursor": None}
    resolve_args = {"ref_ids": [str(ref), str(uuid4()), str(ref)]}
    unresolved = viewer.post(f"{embeds}resolve/", resolve_args, format="json")
    assert unresolved.data == {
        "results": [{"ref_id": ref_id, "status": "unavailable"} for ref_id in map(UUID, resolve_args["ref_ids"])]
    }
    assert unresolved["Cache-Control"] == "private, no-store"
    target_membership = ProjectMember.objects.create(
        project=other, workspace=page.workspace, member_id=viewer_member.member_id, role=5
    )
    Project.objects.filter(pk=other.pk).update(guest_view_all_features=False)
    assert viewer.get(issue_url(w, other, issue)).status_code == 404
    Project.objects.filter(pk=other.pk).update(guest_view_all_features=True)
    assert viewer.get(issue_url(w, other, issue)).data["results"][0]["id"] == page.pk
    grant.delete()
    assert viewer.get(issue_url(w, other, issue)).data == {"results": [], "next_cursor": None}
    assert viewer.post(f"{embeds}resolve/", resolve_args, format="json").status_code == 404
    target_membership.delete()

    for _ in range(2):
        assert session_client.delete(f"{links}{issue.pk}/").status_code == 204
    assert session_client.get(links).data["results"][0]["sources"] == ["embed"]
    assert commit(node, live, 1, {"type": "doc", "content": [{"type": "paragraph"}]}, "<p></p>").status_code == 200
    assert session_client.get(links).data["results"] == []
    assert PageEmbedRef.objects.get(pk=ref).active_revision is None
    assert (
        session_client.post(f"{embeds}resolve/", {"ref_ids": [str(ref)]}, format="json").data["results"][0]["status"]
        == "ok"
    )
    Issue.objects.filter(pk=issue.pk).delete()
    assert session_client.post(f"{embeds}resolve/", {"ref_ids": [str(ref)]}, format="json").data["results"] == [
        {"ref_id": ref, "status": "unavailable"}
    ]


def test_selection_permission_scope_replay_and_atomic_rollback(session_client, wiki_scope, monkeypatch, settings):
    settings.APP_BASE_URL = "http://testserver"
    w, project, _, private_page, _, _, fence = wiki_scope
    w1 = f"{w}/pages/{private_page.pk}/work-items/from-selection/"
    quote = "very private emoji 🧪"
    selection = {"revision": "0", "block_id": "stable-id", "from": "AA", "to": "AQ", "quote": quote}
    args = {"target_project_id": str(project.pk), "selection": selection}
    calls = []
    monkeypatch.setattr(
        "plane.app.views.page.references.resolve_page_selections", lambda *_, **__: calls.append(1) or [True]
    )
    assert session_client.post(w1, args, format="json").status_code == 400
    assert (
        session_client.post(
            w1, {**args, "copy_selected_text": True}, format="json", HTTP_IDEMPOTENCY_KEY="bad-copy"
        ).data["code"]
        == "selection_scope_mismatch"
    )
    assert (
        session_client.post(w1, args, format="json", HTTP_IDEMPOTENCY_KEY="manual-required").data["code"]
        == "selection_title_required"
    )
    request_args = {**args, "title": "Manually named", "copy_selected_text": False}
    created = session_client.post(w1, request_args, format="json", HTTP_IDEMPOTENCY_KEY="create-once")
    assert created.status_code == 201, created.data
    assert "embed_ref_id" not in created.data
    issue = Issue.objects.get(pk=created.data["work_item"]["id"])
    assert issue.name == "Manually named" and quote not in issue.description_html
    assert PageWorkItemLink.objects.get(issue=issue).source == "selection"
    before = len(calls)
    Page.objects.filter(pk=private_page.pk).update(content_revision=3)
    replay = session_client.post(w1, request_args, format="json", HTTP_IDEMPOTENCY_KEY="create-once")
    assert replay.data == created.data and len(calls) == before
    conflict = session_client.post(
        w1, {**request_args, "title": "Different"}, format="json", HTTP_IDEMPOTENCY_KEY="create-once"
    )
    assert conflict.status_code == 409
    assert (
        session_client.post(w1, request_args, format="json", HTTP_IDEMPOTENCY_KEY="different").data["code"]
        == "anchor_stale"
    )
    membership = ProjectMember.objects.filter(project=project, member=private_page.owned_by)
    membership.update(is_active=False)
    assert session_client.post(w1, request_args, format="json", HTTP_IDEMPOTENCY_KEY="create-once").status_code == 404
    membership.update(is_active=True)

    # A plain same-project page may copy the verified text (escaped markup) after true issue creation checks.
    public = Page.objects.create(workspace=private_page.workspace, owned_by=private_page.owned_by)
    ProjectPage.objects.create(project=project, workspace=public.workspace, page=public)
    selection["quote"] = "Exportable 🧪 <image>"
    w2 = f"{w}/pages/{public.pk}/work-items/from-selection/"
    success = session_client.post(w2, args, format="json", HTTP_IDEMPOTENCY_KEY="copy")
    assert success.status_code == 201, success.data
    assert "&lt;image&gt;" in Issue.objects.get(pk=success.data["work_item"]["id"]).description_html
    enabled_project = Project.objects.create(workspace=public.workspace, name="Another target", identifier="AT")
    ProjectMember.objects.create(project=enabled_project, workspace=public.workspace, member=public.owned_by, role=15)
    mismatch = session_client.post(
        w2,
        {**args, "target_project_id": str(enabled_project.pk), "copy_selected_text": True},
        format="json",
        HTTP_IDEMPOTENCY_KEY="cross",
    )
    assert mismatch.status_code == 409 and mismatch.data["code"] == "selection_scope_mismatch"
    ProjectMember.objects.filter(project=enabled_project, member=public.owned_by).update(role=5)
    WorkspaceMember.objects.filter(workspace=public.workspace, member=public.owned_by).update(role=15)
    assert (
        session_client.post(
            w2, {**args, "target_project_id": str(enabled_project.pk)}, format="json", HTTP_IDEMPOTENCY_KEY="no-create"
        ).status_code
        == 404
    )

    count = Issue.objects.count()
    link_count = PageWorkItemLink.objects.count()
    enable(fence)

    def reject(*_, **__):
        raise PageFenceError(409, "test_create_rollback")

    monkeypatch.setattr("plane.app.views.page.references.register_ref", reject)
    rollback = session_client.post(w2, args, format="json", HTTP_IDEMPOTENCY_KEY="rollback")
    assert rollback.status_code == 409, rollback.data
    assert Issue.objects.count() == count and not LinkCreationRequest.objects.filter(key="rollback").exists()
    assert PageWorkItemLink.objects.count() == link_count


def test_capability_cas_source_binding_legacy_node_and_asset_denials(session_client, wiki_scope, settings):
    w, project, _, page, viewer, _, fence = wiki_scope
    browser, node, live = live_connection(page, project, page.owned_by, settings)
    url = f"{w}/pages/{page.pk}/live-token/"
    assert browser.post(url, {"schema_version": True}, format="json").status_code == 400
    assert browser.post(url, {"schema_version": 2}, format="json").data["can_write_schema_v2"] is False
    issue = Issue.objects.create(project=project, name="Issue")
    embeds = f"{w}/pages/{page.pk}/embed-refs/"
    target = {"kind": "issue", "target_id": str(issue.pk)}
    assert session_client.post(embeds, target, format="json").data["code"] == "page_schema_write_disabled"
    enable(fence)
    old_node = LiveNodeRegistration.objects.create(boot_id=uuid4(), deployment=settings.PAGE_LIVE_DEPLOYMENT)
    assert browser.post(url, {"schema_version": 2}, format="json").data["can_write_schema_v2"] is False
    registered = session_client.post(embeds, target, format="json").data["ref_id"]
    with pytest.raises(PageFenceError, match="page_schema_live_upgrade_required"):
        commit(node, live, 0, *opaque(registered))
    LiveNodeRegistration.objects.filter(pk=old_node.pk).update(retired_at=timezone.now())
    assert browser.post(url, {"schema_version": 2}, format="json").data["can_write_schema_v2"] is True
    assert browser.post(url, {}, format="json").data["can_write_schema_v2"] is False
    with pytest.raises(PageFenceError, match="invalid_page_embed_ref"):
        commit(node, live, 0, *opaque(uuid4()))
    PageEmbedRef.objects.filter(pk=registered).update(expires_at=timezone.now() - timedelta(seconds=1))
    with pytest.raises(PageFenceError, match="invalid_page_embed_ref"):
        commit(node, live, 0, *opaque(registered))
    fresh = session_client.post(embeds, target, format="json").data["ref_id"]
    asset = FileAsset.objects.create(
        page=page,
        project=project,
        workspace=page.workspace,
        is_uploaded=True,
        asset="fixture.mp4",
        entity_type="PAGE_DESCRIPTION",
    )
    body = {
        "type": "doc",
        "content": [{"type": "videoComponent", "attrs": {"asset_id": str(asset.pk), "caption": None}}],
    }
    html = f'<div data-type="video" data-asset-id="{asset.pk}"></div>'
    with pytest.raises(PageFenceError, match="invalid_page_asset"):
        commit(node, live, 0, body, html)
    assert commit(node, live, 0, *opaque(fresh)).status_code == 200
    old = browser.post(url, {}, format="json")
    assert old.status_code == 409 and old.data == {"code": "page_schema_upgrade_required", "required_schema_version": 2}
    assert viewer.post(url, {}, format="json").status_code == 404
    with pytest.raises(PageFenceError, match="page_revision_conflict"):
        commit(node, live, 0, *opaque(fresh))
    with pytest.raises(PageFenceError, match="page_schema_downgrade"):
        commit(node, live, 1, {"type": "doc", "content": [{"type": "paragraph"}]}, "<p></p>", version=1)
    fence.schema_v2_write_enabled = False
    fence.save(update_fields=["schema_v2_write_enabled"])
    assert browser.post(url, {"schema_version": 2}, format="json").data["mode"] == "viewer"
    with pytest.raises(PageFenceError, match="page_schema_write_disabled"):
        commit(node, live, 1, *opaque(fresh))
    assert (
        session_client.post(f"{embeds}resolve/", {"ref_ids": [str(fresh)]}, format="json").data["results"][0]["status"]
        == "ok"
    )


def test_fenced_video_upload_only_uses_bound_confirmed_etag(session_client, wiki_scope, settings, monkeypatch):
    w, project, collection, page, viewer, member, fence = wiki_scope
    enable(fence)
    _, node, live = live_connection(page, project, page.owned_by, settings)
    asset = FileAsset.objects.create(
        page=page,
        project=project,
        workspace=page.workspace,
        created_by_id=page.owned_by_id,
        asset="wave3-asset.mp4",
        entity_type="PAGE_DESCRIPTION",
        attributes={"name": "video.mp4", "type": "video/mp4"},
        size=16,
    )
    FileAsset.objects.filter(pk=asset.pk).update(created_by_id=page.owned_by_id)
    video = b"\x00\x00\x00\x18ftypmp42abcd"
    etag = '"abcd1234"'
    reads = []
    mock_store = SimpleNamespace(
        aws_storage_bucket_name="fixture",
        s3_client=SimpleNamespace(
            head_object=lambda **_: {"ContentLength": len(video), "ETag": etag, "ContentType": "video/mp4"},
            get_object=lambda **kwargs: reads.append(kwargs)
            or {
                "Body": ClipStream(video),
                "ContentLength": len(video),
                "ContentType": "video/mp4",
            },
        ),
    )
    monkeypatch.setattr("plane.utils.page_asset_access.S3Storage", lambda: mock_store)
    path = f"/api/assets/v2/workspaces/{page.workspace.slug}/projects/{project.pk}/{asset.pk}/"
    assert viewer.patch(path, {}, format="json").status_code == 403
    assert not FileAsset.objects.get(pk=asset.pk).is_uploaded
    assert session_client.patch(path, {"attributes": {"type": "text/html"}}, format="json").status_code == 204
    asset.refresh_from_db()
    assert asset.storage_metadata["page_verified_v1"] == {"etag": etag, "mime": "video/mp4", "size": len(video)}
    assert asset.attributes["type"] == "video/mp4"
    body = {
        "type": "doc",
        "content": [{"type": "videoComponent", "attrs": {"asset_id": str(asset.pk), "caption": None}}],
    }
    html = f'<div data-type="video" data-asset-id="{asset.pk}"></div>'
    assert commit(node, live, 0, body, html).status_code == 200
    assert viewer.get(f"{path}?disposition=inline").status_code == 404
    grant = PageCollectionMember.objects.create(collection=collection, project_member=member, role="viewer")
    allowed = viewer.get(f"{path}?disposition=inline", HTTP_RANGE="bytes=0-15")
    assert allowed.status_code == 206
    assert allowed["Content-Type"] == "video/mp4" and allowed["Content-Disposition"].startswith("inline;")
    assert b"".join(allowed.streaming_content) == video
    assert all(read["IfMatch"] == etag for read in reads)
    grant.delete()
    assert viewer.get(path).status_code == 404


def test_page_embed_is_source_bound_and_restore_does_not_downgrade(session_client, wiki_scope, settings):
    w, project, collection, page, viewer, member, fence = wiki_scope
    enable(fence)
    browser, node, live = live_connection(page, project, page.owned_by, settings)
    target = Page.objects.create(
        workspace=page.workspace, owned_by=page.owned_by, name="Another private page", access=Page.PRIVATE_ACCESS
    )
    ProjectPage.objects.create(workspace=page.workspace, project=project, page=target)
    foreign = Workspace.objects.create(slug="other-wave3-test", name="Other test workspace", owner=page.owned_by)
    foreign_page = Page.objects.create(workspace=foreign, owned_by=page.owned_by, name="Foreign page")
    endpoint = f"{w}/pages/{page.pk}/embed-refs/"
    assert (
        session_client.post(endpoint, {"kind": "page", "target_id": str(foreign_page.pk)}, format="json").status_code
        == 404
    )
    assert session_client.post(endpoint, {"kind": "page", "target_id": str(page.pk)}, format="json").status_code == 400
    response = session_client.post(endpoint, {"kind": "page", "target_id": str(target.pk)}, format="json")
    assert response.status_code == 201, response.data
    ref = response.data["ref_id"]
    rich = {
        "type": "doc",
        "content": [
            {"type": "page-embed-component", "attrs": {"ref_id": str(ref), "kind": "page", "block_id": "page-ref"}}
        ],
    }
    html = (
        f'<page-embed-component data-ref-id="{ref}" data-kind="page" data-block-id="page-ref">'
        "Page reference</page-embed-component>"
    )
    _, other_node, other_live = live_connection(target, project, page.owned_by, settings)
    with pytest.raises(PageFenceError, match="invalid_page_embed_ref"):
        commit(other_node, other_live, 0, rich, html)
    old = PageVersion.objects.create(
        page=page,
        workspace=page.workspace,
        owned_by=page.owned_by,
        title="Old",
        description_binary=b"example",
        description_html="<p>Plain verified revision</p>",
        description_json={"type": "doc", "content": [{"type": "paragraph"}]},
        source_revision=0,
        schema_version=1,
        attribution_state="recorded",
    )
    assert commit(node, live, 0, rich, html).status_code == 200
    PageCollectionMember.objects.create(collection=collection, project_member=member, role="viewer")
    request_refs = {"ref_ids": [str(ref)]}
    assert viewer.post(f"{endpoint}resolve/", request_refs, format="json").data == {
        "results": [{"ref_id": ref, "status": "unavailable"}]
    }
    diff = session_client.get(f"{w}/pages/{page.pk}/version-diff/?base={old.pk}&head=current")
    assert diff.status_code == 200, diff.data
    assert "[Reference]" in diff.data["head"]["description_html"]
    assert str(ref) not in str(diff.data)
    restore = session_client.post(f"{w}/pages/{page.pk}/versions/{old.pk}/restore/", {}, format="json")
    assert restore.status_code == 202, restore.data
    operation = PageAccessChange.objects.get(pk=restore.data["operation_id"])
    for boot in operation.expected_boot_ids:
        PageAccessAck.objects.create(operation=operation, node_id=boot, closed_count=0)
    finalize_change(operation.pk)
    page.refresh_from_db()
    assert (
        page.content_revision == 2
        and page.content_schema_version == 2
        and page.description_html == old.description_html
    )
    assert PageEmbedRef.objects.get(pk=ref).active_revision is None
    resolved = session_client.post(f"{endpoint}resolve/", request_refs, format="json").data["results"][0]
    assert resolved["status"] == "ok" and resolved["target"]["id"] == target.pk
    assert browser.post(f"{w}/pages/{page.pk}/live-token/", {}, format="json").status_code == 409


@pytest.mark.django_db(transaction=True)
def test_concurrent_selection_requests_create_one_issue_and_one_activity(wiki_scope, settings, monkeypatch):
    w, project, _, page, _, _, _ = wiki_scope
    settings.APP_BASE_URL = "http://testserver"
    verified = Barrier(2, timeout=5)
    activities = []

    def selection_checked(*_, **__):
        verified.wait()
        return [True]

    monkeypatch.setattr("plane.app.views.page.references.resolve_page_selections", selection_checked)
    monkeypatch.setattr("plane.app.views.issue.base.issue_activity.delay", lambda **kwargs: activities.append(kwargs))
    monkeypatch.setattr("plane.app.views.issue.base.model_activity.delay", lambda **_: None)
    monkeypatch.setattr("plane.app.views.issue.base.issue_description_version_task.delay", lambda **_: None)
    payload = {
        "target_project_id": str(project.pk),
        "selection": {"revision": "0", "block_id": "stable-id", "from": "AA", "to": "AQ", "quote": "private"},
        "title": "Concurrent item",
        "copy_selected_text": False,
    }

    def create():
        client = APIClient()
        client.force_authenticate(page.owned_by)
        return client.post(
            f"{w}/pages/{page.pk}/work-items/from-selection/", payload, format="json", HTTP_IDEMPOTENCY_KEY="race"
        )

    with ThreadPoolExecutor(max_workers=2) as pool:
        attempts = [pool.submit(create) for _ in range(2)]
        results = [future.result(timeout=10) for future in attempts]
    assert [response.status_code for response in results] == [201, 201]
    assert results[0].data == results[1].data
    assert Issue.objects.filter(project=project, name="Concurrent item").count() == 1
    assert PageWorkItemLink.objects.filter(page=page, source="selection").count() == 1
    assert len(activities) == 1


class ClipStream(BytesIO):
    def iter_chunks(self, chunk_size):
        while chunk := self.read(chunk_size):
            yield chunk
