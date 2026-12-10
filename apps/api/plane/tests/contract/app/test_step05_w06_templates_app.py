# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import base64
from datetime import timedelta
import json
from uuid import uuid4

import crum
import pytest
import requests
from django.utils import timezone
from rest_framework import status
from rest_framework.exceptions import ValidationError as DRFValidationError
from rest_framework.test import APIClient

from plane.app.views.page.protocol import InternalPageLiveEndpoint
from plane.db import models as db
from plane.utils.page_access_fence import PageFenceError

pytestmark = [pytest.mark.contract, pytest.mark.django_db]


@pytest.fixture(autouse=True)
def _clear_crum():
    crum.set_current_user(None)
    yield
    crum.set_current_user(None)


def _ws_page_tpl_url(slug, tpl_id=None, action=None):
    base = f"/api/workspaces/{slug}/page-templates/"
    if tpl_id:
        base = f"{base}{tpl_id}/"
    if action:
        base = f"{base}{action}/"
    return base


def _proj_page_tpl_url(slug, project_id, tpl_id=None, action=None):
    base = f"/api/workspaces/{slug}/projects/{project_id}/page-templates/"
    if tpl_id:
        base = f"{base}{tpl_id}/"
    if action:
        base = f"{base}{action}/"
    return base


def _ws_proj_tpl_url(slug, tpl_id=None, action=None):
    base = f"/api/workspaces/{slug}/project-templates/"
    if tpl_id:
        base = f"{base}{tpl_id}/"
    if action:
        base = f"{base}{action}/"
    return base


def _make_user_client(workspace, role):
    suffix = uuid4().hex[:8]
    user = db.User.objects.create(email=f"u-{suffix}@example.com", username=f"u_{suffix}")
    if role is not None:
        db.WorkspaceMember.objects.create(workspace=workspace, member=user, role=role)
    client = APIClient()
    client.force_authenticate(user=user)
    return user, client


def _valid_states():
    return [
        {"name": "Backlog", "group": "backlog", "color": "#60646C", "default": True},
        {"name": "In Progress", "group": "started", "color": "#F59E0B", "default": False},
        {"name": "Done", "group": "completed", "color": "#46A758", "default": False},
    ]


class TestPageTemplates:
    def test_workspace_page_template_acl_crud_and_sanitization(self, session_client, workspace):
        _, ws_member = _make_user_client(workspace, 15)
        _, ws_guest = _make_user_client(workspace, 5)
        _, outsider = _make_user_client(workspace, None)

        # Sanitization strips scripts, embeds, mentions, private assets, dangerous URLs
        dirty_html = (
            '<h1>Meeting Notes</h1>'
            '<p>Keep <strong>bold</strong> and <a href="https://example.com">safe link</a> '
            'and <a href="javascript:alert(1)">bad link</a> '
            'and <a href="/api/assets/v2/workspaces/ws/123/">private link</a>.</p>'
            '<script>alert(1)</script>'
            '<iframe src="https://evil.test"></iframe>'
            '<img src="/api/assets/v2/workspaces/ws/secret.png" />'
            '<mention-component entity_name="issue" entity_identifier="x">Secret</mention-component>'
            '<issue-embed-component data-kind="issue" data-ref-id="00000000-0000-0000-0000-000000000001">'
            "Secret Issue</issue-embed-component>"
            '<div data-type="attachment" data-asset-id="00000000-0000-0000-0000-000000000002">secret.pdf</div>'
            '<ul data-type="taskList"><li data-checked="true">'
            '<label><input type="checkbox" checked=""></label><div><p>Action item</p></div></li></ul>'
        )
        created = session_client.post(
            _ws_page_tpl_url(workspace.slug),
            {
                "name": "Weekly Sync",
                "description": "Template for weekly sync",
                "page_title": "Weekly Sync Notes",
                "description_html": dirty_html,
            },
            format="json",
        )
        assert created.status_code == status.HTTP_201_CREATED, created.data
        data = created.json()
        assert data["scope"] == "workspace"
        assert data["version"] == 1
        assert "<h1>Meeting Notes</h1>" in data["description_html"]
        assert "<strong>bold</strong>" in data["description_html"]
        assert 'href="https://example.com"' in data["description_html"]
        assert "<script" not in data["description_html"]
        assert "<iframe" not in data["description_html"]
        assert "javascript:" not in data["description_html"]
        assert "/api/assets/" not in data["description_html"]
        assert "Secret Issue" not in data["description_html"]
        assert "secret.pdf" not in data["description_html"]
        assert "mention-component" not in data["description_html"]
        assert 'type="checkbox"' in data["description_html"]

        # Reject empty / reference-only body and forbidden fields
        assert (
            session_client.post(
                _ws_page_tpl_url(workspace.slug),
                {"name": "Empty", "description_html": "<p>   </p>"},
                format="json",
            ).status_code
            == 400
        )
        assert (
            session_client.post(
                _ws_page_tpl_url(workspace.slug),
                {
                    "name": "EmbedOnly",
                    "description_html": (
                        '<issue-embed-component data-kind="issue" '
                        'data-ref-id="00000000-0000-0000-0000-000000000001">'
                        "Secret</issue-embed-component>"
                    ),
                },
                format="json",
            ).status_code
            == 400
        )
        assert (
            session_client.post(
                _ws_page_tpl_url(workspace.slug),
                {
                    "name": "WithBinary",
                    "description_html": "<p>Valid</p>",
                    "description_binary": "AQID",
                },
                format="json",
            ).status_code
            == 400
        )

        # Member can list & retrieve, cannot create/update/delete
        assert ws_member.get(_ws_page_tpl_url(workspace.slug)).status_code == 200
        assert ws_member.get(_ws_page_tpl_url(workspace.slug, data["id"])).status_code == 200
        assert (
            ws_member.post(
                _ws_page_tpl_url(workspace.slug),
                {"name": "ByMember", "description_html": "<p>Nope</p>"},
                format="json",
            ).status_code
            == 403
        )
        assert (
            ws_member.patch(_ws_page_tpl_url(workspace.slug, data["id"]), {"name": "Hacked"}, format="json").status_code
            == 403
        )
        assert ws_member.delete(_ws_page_tpl_url(workspace.slug, data["id"])).status_code == 403

        # Guest and outsider denied
        for denied in (ws_guest, outsider):
            assert denied.get(_ws_page_tpl_url(workspace.slug)).status_code == 403
            assert (
                denied.post(
                    _ws_page_tpl_url(workspace.slug),
                    {"name": "Denied", "description_html": "<p>x</p>"},
                    format="json",
                ).status_code
                == 403
            )

        # Admin update & delete
        patched = session_client.patch(
            _ws_page_tpl_url(workspace.slug, data["id"]),
            {"name": "Weekly Sync v2", "description_html": "<p>Updated content</p>"},
            format="json",
        )
        assert patched.status_code == 200
        assert patched.json()["version"] == 2
        assert session_client.delete(_ws_page_tpl_url(workspace.slug, data["id"])).status_code == 204
        assert session_client.get(_ws_page_tpl_url(workspace.slug, data["id"])).status_code == 404

    def test_project_page_template_direct_admin_only_and_unfenced_instantiate(
        self, session_client, workspace, create_user, monkeypatch
    ):
        from plane.app.views.template import page as page_tpl_views

        monkeypatch.setattr(page_tpl_views.page_transaction, "delay", lambda **kwargs: None)

        project = db.Project.objects.create(workspace=workspace, name="Docs", identifier="DOCS")
        db.ProjectMember.objects.create(workspace=workspace, project=project, member=create_user, role=15)

        proj_admin_user, proj_admin = _make_user_client(workspace, 15)
        db.ProjectMember.objects.create(workspace=workspace, project=project, member=proj_admin_user, role=20)

        guest_user, proj_guest = _make_user_client(workspace, 5)
        db.ProjectMember.objects.create(workspace=workspace, project=project, member=guest_user, role=5)

        # Workspace admin who is only a project member (not direct project admin) cannot write project templates
        assert (
            session_client.post(
                _proj_page_tpl_url(workspace.slug, project.id),
                {"name": "Denied", "description_html": "<p>Body</p>"},
                format="json",
            ).status_code
            == 403
        )

        # Direct project admin can create
        created = proj_admin.post(
            _proj_page_tpl_url(workspace.slug, project.id),
            {"name": "RFC", "page_title": "RFC: ", "description_html": "<h2>Context</h2><p>Details</p>"},
            format="json",
        )
        assert created.status_code == 201, created.data
        tpl_id = created.json()["id"]

        # Project member can list & instantiate
        assert session_client.get(_proj_page_tpl_url(workspace.slug, project.id)).status_code == 200
        assert proj_guest.get(_proj_page_tpl_url(workspace.slug, project.id)).status_code == 403

        inst = session_client.post(
            _proj_page_tpl_url(workspace.slug, project.id, tpl_id, "instantiate"),
            {"name": "RFC: Auth", "access": db.Page.PRIVATE_ACCESS},
            format="json",
        )
        assert inst.status_code == 201, inst.data
        page_id = inst.json()["id"]
        page = db.Page.objects.get(pk=page_id)
        assert page.owned_by_id == create_user.id
        assert page.name == "RFC: Auth"
        assert page.access == db.Page.PRIVATE_ACCESS
        assert "<h2>Context</h2>" in page.description_html
        assert "Context" in (page.description_stripped or "")
        assert db.ProjectPage.objects.filter(page=page, project=project).exists()

        # Deleting template does not affect instantiated page
        assert proj_admin.delete(_proj_page_tpl_url(workspace.slug, project.id, tpl_id)).status_code == 204
        assert db.Page.objects.filter(pk=page_id, deleted_at__isnull=True).exists()

    def test_wiki_and_fenced_page_template_seed_one_time_consumption(
        self, session_client, workspace, create_user, settings, monkeypatch
    ):
        settings.PAGE_LIVE_INTERNAL_SECRET = "test-secret-for-page-live"
        settings.PAGE_LIVE_INTERNAL_URL = ""
        project = db.Project.objects.create(workspace=workspace, name="WikiProj", identifier="WIK")
        db.ProjectMember.objects.create(workspace=workspace, project=project, member=create_user, role=20)
        collection = db.PageCollection.objects.create(
            workspace=workspace,
            project=project,
            name="Handbook",
            visibility=db.PageCollection.PROJECT,
            position=0,
        )
        tpl = db.PageTemplate.objects.create(
            workspace=workspace,
            name="Runbook",
            page_title="Service Runbook",
            description_html="<h2>Steps</h2><p>Restart safely</p>",
            created_by=create_user,
        )

        # Enable 2.6 fence without live nodes or live internal URL -> must reject with 503 and leave zero blank pages
        db.PageAccessFence.objects.create(workspace=workspace, protocol_enabled=True, epoch=1)
        no_live = session_client.post(
            _ws_page_tpl_url(workspace.slug, tpl.id, "instantiate"),
            {"project_id": str(project.id), "collection_id": str(collection.id)},
            format="json",
        )
        assert no_live.status_code == 503
        assert no_live.json()["code"] == "page_access_unavailable"
        assert not db.Page.objects.exists()
        assert not db.PageTemplateSeed.objects.exists()

        # Register live node, but without PAGE_LIVE_INTERNAL_URL -> still rejects (no static-only bypass)
        node = db.LiveNodeRegistration.objects.create(
            boot_id=uuid4(),
            deployment=settings.PAGE_LIVE_DEPLOYMENT,
            schema_version=2,
        )
        no_live_url = session_client.post(
            _ws_page_tpl_url(workspace.slug, tpl.id, "instantiate"),
            {"project_id": str(project.id), "collection_id": str(collection.id)},
            format="json",
        )
        assert no_live_url.status_code == 503
        assert no_live_url.json()["code"] == "page_access_unavailable"
        assert not db.Page.objects.exists()

        # Configure PAGE_LIVE_INTERNAL_URL, but Live service returns 503 / unreachable -> rejects cleanly
        settings.PAGE_LIVE_INTERNAL_URL = "http://live.internal.test:3100"
        monkeypatch.setattr(
            requests,
            "post",
            lambda *args, **kwargs: (_ for _ in ()).throw(requests.ConnectionError("live down")),
        )
        live_unreachable = session_client.post(
            _ws_page_tpl_url(workspace.slug, tpl.id, "instantiate"),
            {"project_id": str(project.id), "collection_id": str(collection.id)},
            format="json",
        )
        assert live_unreachable.status_code == 503
        assert live_unreachable.json()["code"] == "page_access_unavailable"
        assert not db.Page.objects.exists()
        assert not db.PageTemplateSeed.objects.exists()

        # Live returns valid canonical Yjs document -> instantiates & initializes WITHOUT manual user edit
        live_calls = []

        class _MockLiveResponse:
            def __init__(self, status_code, payload):
                self.status_code = status_code
                self._payload = payload

            def json(self):
                return self._payload

        def _mock_live_post(url, data=None, headers=None, **kwargs):
            live_calls.append((url, json.loads(data.decode()), headers))
            req_body = json.loads(data.decode())
            assert headers["Authorization"].startswith("PageLive ")
            return _MockLiveResponse(
                200,
                {
                    "boot_id": str(node.boot_id),
                    "schema_version": 1,
                    "description_binary": base64.b64encode(uuid4().bytes).decode(),
                    "description_html": req_body["description_html"],
                    "description_json": {"type": "doc", "content": [{"type": "paragraph"}]},
                    "title": req_body["title"],
                },
            )

        monkeypatch.setattr(requests, "post", _mock_live_post)
        inst = session_client.post(
            _ws_page_tpl_url(workspace.slug, tpl.id, "instantiate"),
            {"project_id": str(project.id), "collection_id": str(collection.id)},
            format="json",
        )
        assert inst.status_code == 201, inst.data
        assert len(live_calls) == 1
        assert live_calls[0][0] == "http://live.internal.test:3100/internal/page-template-seed/"
        page_id = inst.json()["id"]
        page = db.Page.objects.get(pk=page_id)
        seed = db.PageTemplateSeed.objects.get(page=page)
        assert page.collection_id == collection.id
        assert "<h2>Steps</h2>" in page.description_html
        assert "Restart safely" in (page.description_stripped or "")
        assert page.description_binary is not None
        assert page.content_revision == 1
        assert page.content_schema_version == 1
        assert seed.consumed_at is not None
        assert seed.consumed_by_id == create_user.id
        assert db.PageContentCommit.objects.filter(page=page, revision=1).exists()

        # Page API immediately returns template content without requiring manual editor keystroke
        retrieved = session_client.get(f"/api/workspaces/{workspace.slug}/projects/{project.id}/pages/{page_id}/")
        assert retrieved.status_code == 200
        assert "<h2>Steps</h2>" in retrieved.json()["description_html"]
        assert "template_seed" not in retrieved.json()

        # Subsequent snapshot uses committed binary and never returns unconsumed seed again
        editor_browser = APIClient()
        editor_browser.force_login(create_user)
        editor_session = db.PageLiveSession.objects.create(
            page=page,
            actor=create_user,
            session_id=editor_browser.session.session_key,
            node=node,
            project=project,
            epoch=1,
            mode="editor",
            expires_at=timezone.now() + timedelta(minutes=2),
            schema_version=2,
        )
        next_snap = InternalPageLiveEndpoint().snapshot(
            node, page.id, {"session_handle": str(editor_session.pk)}
        )
        assert next_snap.status_code == 200
        assert next_snap.data["description_binary"] is not None
        assert next_snap.data["description_html"] is None
        assert next_snap.data["seed_id"] is None

    def test_fenced_protocol_explicit_seed_init_vs_edit_and_concurrency(
        self, session_client, workspace, create_user, settings
    ):
        settings.PAGE_LIVE_INTERNAL_SECRET = "test-secret-for-page-live"
        project = db.Project.objects.create(workspace=workspace, name="ProtoProj", identifier="PRT")
        db.ProjectMember.objects.create(workspace=workspace, project=project, member=create_user, role=20)
        other_editor, _ = _make_user_client(workspace, 15)
        db.ProjectMember.objects.create(workspace=workspace, project=project, member=other_editor, role=20)
        viewer_user, _ = _make_user_client(workspace, 15)
        db.ProjectMember.objects.create(workspace=workspace, project=project, member=viewer_user, role=5)
        db.Project.objects.filter(pk=project.pk).update(guest_view_all_features=True)

        db.PageAccessFence.objects.create(workspace=workspace, protocol_enabled=True, epoch=1)
        node = db.LiveNodeRegistration.objects.create(
            boot_id=uuid4(),
            deployment=settings.PAGE_LIVE_DEPLOYMENT,
            schema_version=2,
        )
        tpl = db.PageTemplate.objects.create(
            workspace=workspace,
            name="Proto Template",
            page_title="Proto Title",
            description_html="<h2>Init</h2><p>Seed paragraph</p>",
            created_by=create_user,
        )

        # Page A: normal user edit commit at rev 0 must NOT mis-consume an uninitialized PageTemplateSeed
        page_a = db.Page.objects.create(
            workspace=workspace,
            owned_by=create_user,
            name="Proto Title",
            description_html="<p></p>",
            description_json={},
            description_binary=None,
            content_revision=0,
            content_schema_version=None,
        )
        db.ProjectPage.objects.create(workspace=workspace, project=project, page=page_a)
        seed_a = db.PageTemplateSeed.objects.create(
            workspace=workspace,
            page=page_a,
            template=tpl,
            description_html="<h2>Init</h2><p>Seed paragraph</p>",
            expected_revision=0,
        )

        editor_browser = APIClient()
        editor_browser.force_login(create_user)
        editor_session_a = db.PageLiveSession.objects.create(
            page=page_a,
            actor=create_user,
            session_id=editor_browser.session.session_key,
            node=node,
            project=project,
            epoch=1,
            mode="editor",
            expires_at=timezone.now() + timedelta(minutes=2),
            schema_version=2,
        )
        snap_a = InternalPageLiveEndpoint().snapshot(node, page_a.id, {"session_handle": str(editor_session_a.pk)})
        assert snap_a.data["seed_id"] == str(seed_a.pk)
        assert "<h2>Init</h2>" in snap_a.data["description_html"]

        edit_commit = InternalPageLiveEndpoint().commit(
            node,
            page_a.id,
            {
                "session_handle": str(editor_session_a.pk),
                "epoch": "1",
                "base_revision": "0",
                "update_id": str(uuid4()),
                "commit_kind": "edit",
                "schema_version": 1,
                "description_binary": base64.b64encode(uuid4().bytes).decode(),
                "description_json": {"type": "doc", "content": [{"type": "paragraph"}]},
                "description_html": "<p>Manual user edit</p>",
                "title": "Proto Title",
            },
        )
        assert edit_commit.status_code == 200
        seed_a.refresh_from_db()
        assert seed_a.consumed_at is None
        assert seed_a.consumed_by is None

        # Invalid commit_kind / missing seed_id / implicit seed_id without commit_kind='seed_init' rejected with 400
        with pytest.raises(DRFValidationError):
            InternalPageLiveEndpoint().commit(
                node,
                page_a.id,
                {
                    "session_handle": str(editor_session_a.pk),
                    "epoch": "1",
                    "base_revision": "1",
                    "update_id": str(uuid4()),
                    "commit_kind": "seed_init",
                    "schema_version": 1,
                    "description_binary": base64.b64encode(uuid4().bytes).decode(),
                    "description_json": {"type": "doc", "content": [{"type": "paragraph"}]},
                    "description_html": "<p>Missing seed id</p>",
                    "title": "Proto Title",
                },
            )

        # Page B: explicit seed_init succeeds once, idempotent on same (actor, update_id),
        # and rejects concurrent second init
        page_b = db.Page.objects.create(
            workspace=workspace,
            owned_by=create_user,
            name="Proto B",
            description_html="<p></p>",
            description_json={},
            description_binary=None,
            content_revision=0,
            content_schema_version=None,
        )
        db.ProjectPage.objects.create(workspace=workspace, project=project, page=page_b)
        seed_b = db.PageTemplateSeed.objects.create(
            workspace=workspace,
            page=page_b,
            template=tpl,
            description_html="<h2>Init</h2><p>Seed paragraph</p>",
            expected_revision=0,
        )

        # Sending seed_id WITHOUT explicit commit_kind='seed_init' (or with 'edit')
        # must be rejected (no implicit promotion)
        page_b_session = db.PageLiveSession.objects.create(
            page=page_b,
            actor=create_user,
            session_id=editor_browser.session.session_key,
            node=node,
            project=project,
            epoch=1,
            mode="editor",
            expires_at=timezone.now() + timedelta(minutes=2),
            schema_version=2,
        )
        for bad_kind in (None, "edit"):
            payload_implicit = {
                "session_handle": str(page_b_session.pk),
                "epoch": "1",
                "base_revision": "0",
                "update_id": str(uuid4()),
                "seed_id": str(seed_b.pk),
                "schema_version": 1,
                "description_binary": base64.b64encode(uuid4().bytes).decode(),
                "description_json": {"type": "doc", "content": [{"type": "paragraph"}]},
                "description_html": "<p>Implicit promotion attempt</p>",
                "title": "Proto B",
            }
            if bad_kind is not None:
                payload_implicit["commit_kind"] = bad_kind
            with pytest.raises(DRFValidationError):
                InternalPageLiveEndpoint().commit(node, page_b.id, payload_implicit)
        seed_b.refresh_from_db()
        page_b.refresh_from_db()
        assert seed_b.consumed_at is None
        assert page_b.content_revision == 0
        page_b_session.delete()

        # Viewer snapshot still never sees seed HTML or seed_id
        viewer_browser = APIClient()
        viewer_browser.force_login(viewer_user)
        viewer_session_b = db.PageLiveSession.objects.create(
            page=page_b,
            actor=viewer_user,
            session_id=viewer_browser.session.session_key,
            node=node,
            project=project,
            epoch=1,
            mode="viewer",
            expires_at=timezone.now() + timedelta(minutes=2),
            schema_version=2,
        )
        viewer_snap_b = InternalPageLiveEndpoint().snapshot(
            node, page_b.id, {"session_handle": str(viewer_session_b.pk)}
        )
        assert viewer_snap_b.data["seed_id"] is None
        assert viewer_snap_b.data["description_html"] == "<p></p>"

        editor_session_b = db.PageLiveSession.objects.create(
            page=page_b,
            actor=create_user,
            session_id=editor_browser.session.session_key,
            node=node,
            project=project,
            epoch=1,
            mode="editor",
            expires_at=timezone.now() + timedelta(minutes=2),
            schema_version=2,
        )
        other_browser = APIClient()
        other_browser.force_login(other_editor)
        other_session_b = db.PageLiveSession.objects.create(
            page=page_b,
            actor=other_editor,
            session_id=other_browser.session.session_key,
            node=node,
            project=project,
            epoch=1,
            mode="editor",
            expires_at=timezone.now() + timedelta(minutes=2),
            schema_version=2,
        )
        seed_update_id = str(uuid4())
        seed_bin_b64 = base64.b64encode(uuid4().bytes).decode()
        first_seed_commit = InternalPageLiveEndpoint().commit(
            node,
            page_b.id,
            {
                "session_handle": str(editor_session_b.pk),
                "epoch": "1",
                "base_revision": "0",
                "update_id": seed_update_id,
                "commit_kind": "seed_init",
                "seed_id": str(seed_b.pk),
                "schema_version": 1,
                "description_binary": seed_bin_b64,
                "description_json": {"type": "doc", "content": [{"type": "paragraph"}]},
                "description_html": "<h2>Init</h2><p>Seed paragraph</p>",
                "title": "Proto B",
            },
        )
        assert first_seed_commit.status_code == 200
        seed_b.refresh_from_db()
        assert seed_b.consumed_at is not None
        assert seed_b.consumed_by_id == create_user.id

        # Same (actor, update_id) replay is idempotent 200
        replay_seed_commit = InternalPageLiveEndpoint().commit(
            node,
            page_b.id,
            {
                "session_handle": str(editor_session_b.pk),
                "epoch": "1",
                "base_revision": "0",
                "update_id": seed_update_id,
                "commit_kind": "seed_init",
                "seed_id": str(seed_b.pk),
                "schema_version": 1,
                "description_binary": seed_bin_b64,
                "description_json": {"type": "doc", "content": [{"type": "paragraph"}]},
                "description_html": "<h2>Init</h2><p>Seed paragraph</p>",
                "title": "Proto B",
            },
        )
        assert replay_seed_commit.status_code == 200
        assert replay_seed_commit.data["content_revision"] == "1"

        # Concurrent/second seed_init from another editor or update_id is rejected cleanly (409)
        with pytest.raises(PageFenceError) as conflict_exc:
            InternalPageLiveEndpoint().commit(
                node,
                page_b.id,
                {
                    "session_handle": str(other_session_b.pk),
                    "epoch": "1",
                    "base_revision": "0",
                    "update_id": str(uuid4()),
                    "commit_kind": "seed_init",
                    "seed_id": str(seed_b.pk),
                    "schema_version": 1,
                    "description_binary": base64.b64encode(uuid4().bytes).decode(),
                    "description_json": {"type": "doc", "content": [{"type": "paragraph"}]},
                    "description_html": "<h2>Init</h2><p>Seed paragraph</p>",
                    "title": "Proto B",
                },
            )
        assert conflict_exc.value.status_code == 409

        # Even if client guesses base_revision=1 on consumed seed_id, rejected as already consumed
        with pytest.raises(PageFenceError) as consumed_exc:
            InternalPageLiveEndpoint().commit(
                node,
                page_b.id,
                {
                    "session_handle": str(other_session_b.pk),
                    "epoch": "1",
                    "base_revision": "1",
                    "update_id": str(uuid4()),
                    "commit_kind": "seed_init",
                    "seed_id": str(seed_b.pk),
                    "schema_version": 1,
                    "description_binary": base64.b64encode(uuid4().bytes).decode(),
                    "description_json": {"type": "doc", "content": [{"type": "paragraph"}]},
                    "description_html": "<h2>Init</h2><p>Seed paragraph</p>",
                    "title": "Proto B",
                },
            )
        assert consumed_exc.value.status_code == 409
        assert consumed_exc.value.detail["code"] == "page_template_seed_already_consumed"


class TestProjectTemplates:
    def test_project_template_crud_and_validation(self, session_client, workspace):
        _, ws_member = _make_user_client(workspace, 15)
        _, ws_guest = _make_user_client(workspace, 5)

        valid_payload = {
            "name": "Engineering Sprint",
            "description": "Standard eng project",
            "default_project_name": "Eng Project",
            "default_project_description": "Sprint workspace",
            "network": 2,
            "is_issue_type_enabled": True,
            "features": {
                "cycle_view": True,
                "module_view": True,
                "issue_views_view": True,
                "page_view": True,
                "intake_view": False,
                "is_time_tracking_enabled": True,
                "is_milestone_enabled": True,
            },
            "states_config": _valid_states(),
            "labels_config": [
                {"name": "Bug", "color": "#EF4444"},
                {"name": "Feature", "color": "#3B82F6"},
            ],
            "issue_types_config": [
                {"name": "Task", "is_default": True, "level": 0},
                {"name": "Epic", "is_epic": True, "level": 1},
            ],
            "starter_items_config": [
                {
                    "name": "Setup repository",
                    "description": "Init CI and lint",
                    "priority": "high",
                    "state_name": "In Progress",
                    "label_names": ["Feature"],
                },
            ],
        }

        created = session_client.post(_ws_proj_tpl_url(workspace.slug), valid_payload, format="json")
        assert created.status_code == status.HTTP_201_CREATED, created.data
        tpl_id = created.json()["id"]

        # Member can list/get, cannot mutate; Guest gets 403
        assert ws_member.get(_ws_proj_tpl_url(workspace.slug)).status_code == 200
        assert ws_member.get(_ws_proj_tpl_url(workspace.slug, tpl_id)).status_code == 200
        assert ws_member.post(_ws_proj_tpl_url(workspace.slug), valid_payload, format="json").status_code == 403
        assert (
            ws_member.patch(_ws_proj_tpl_url(workspace.slug, tpl_id), {"name": "X"}, format="json").status_code
            == 403
        )
        assert ws_member.delete(_ws_proj_tpl_url(workspace.slug, tpl_id)).status_code == 403
        assert ws_guest.get(_ws_proj_tpl_url(workspace.slug)).status_code == 403

        # Validation negative cases
        bad_cases = [
            {**valid_payload, "name": "BadNet", "network": 1},
            {**valid_payload, "name": "BadFeat", "features": {"unknown_flag": True}},
            {**valid_payload, "name": "NoStates", "states_config": []},
            {
                **valid_payload,
                "name": "TwoDefaults",
                "states_config": [
                    {"name": "A", "group": "backlog", "default": True},
                    {"name": "B", "group": "started", "default": True},
                ],
            },
            {
                **valid_payload,
                "name": "NoDefault",
                "states_config": [{"name": "A", "group": "backlog", "default": False}],
            },
            {
                **valid_payload,
                "name": "DupLabels",
                "labels_config": [{"name": "Bug"}, {"name": "bug"}],
            },
            {
                **valid_payload,
                "name": "BadStarterState",
                "starter_items_config": [{"name": "Item", "state_name": "Missing"}],
            },
            {
                **valid_payload,
                "name": "BadStarterLabel",
                "starter_items_config": [{"name": "Item", "label_names": ["MissingLabel"]}],
            },
        ]
        for case in bad_cases:
            res = session_client.post(_ws_proj_tpl_url(workspace.slug), case, format="json")
            assert res.status_code == 400, f"Expected 400 for {case['name']}, got {res.status_code}: {res.data}"

    def test_project_template_instantiate_atomic_idempotent_and_rollback(
        self, session_client, workspace, create_user, monkeypatch
    ):
        from plane.app.views.template import project as proj_tpl_views

        monkeypatch.setattr(proj_tpl_views.model_activity, "delay", lambda **kwargs: None)

        lead_user, ws_member = _make_user_client(workspace, 15)
        _, ws_guest = _make_user_client(workspace, 5)

        tpl_res = session_client.post(
            _ws_proj_tpl_url(workspace.slug),
            {
                "name": "Product Launch",
                "default_project_name": "Launch Q1",
                "default_project_description": "Q1 goals",
                "network": 0,
                "is_issue_type_enabled": True,
                "features": {
                    "cycle_view": True,
                    "module_view": False,
                    "issue_views_view": True,
                    "page_view": True,
                    "intake_view": True,
                    "is_time_tracking_enabled": True,
                    "is_milestone_enabled": True,
                },
                "states_config": _valid_states(),
                "labels_config": [
                    {"name": "Launch", "color": "#10B981"},
                    {"name": "Risk", "color": "#EF4444"},
                ],
                "issue_types_config": [
                    {"name": "Task", "is_default": True, "level": 0},
                    {"name": "Epic", "is_epic": True, "level": 1},
                ],
                "starter_items_config": [
                    {
                        "name": "Draft announcement",
                        "description": "Coordinate comms",
                        "priority": "urgent",
                        "state_name": "In Progress",
                        "label_names": ["Launch"],
                    },
                    {
                        "name": "Legal signoff",
                        "priority": "medium",
                        "label_names": ["Risk"],
                    },
                ],
            },
            format="json",
        )
        assert tpl_res.status_code == 201, tpl_res.data
        tpl_id = tpl_res.json()["id"]

        # Guest cannot instantiate
        assert (
            ws_guest.post(
                _ws_proj_tpl_url(workspace.slug, tpl_id, "instantiate"),
                {"name": "GuestProj", "identifier": "GST1"},
                format="json",
            ).status_code
            == 403
        )

        # Member instantiates with Idempotency-Key
        headers = {"HTTP_IDEMPOTENCY_KEY": "launch-key-1"}
        inst1 = ws_member.post(
            _ws_proj_tpl_url(workspace.slug, tpl_id, "instantiate"),
            {"name": "Launch Alpha", "identifier": "LAL", "project_lead": str(lead_user.id)},
            format="json",
            **headers,
        )
        assert inst1.status_code == 201, inst1.data
        proj_id = inst1.json()["id"]
        project = db.Project.objects.get(pk=proj_id)
        assert project.name == "Launch Alpha"
        assert project.identifier == "LAL"
        assert project.network == 0
        assert project.cycle_view is True
        assert project.module_view is False
        assert project.intake_view is True
        assert project.is_time_tracking_enabled is True
        assert project.is_issue_type_enabled is True

        # Exact custom states (no duplicate DEFAULT_STATES), plus Triage state for intake_view
        states = list(db.State.objects.filter(project=project).order_by("sequence"))
        assert [s.name for s in states] == ["Backlog", "In Progress", "Done"]
        assert project.default_state.name == "Backlog"
        assert db.Intake.objects.filter(project=project, is_default=True).exists()

        # Labels & IssueTypes
        assert set(db.Label.objects.filter(project=project).values_list("name", flat=True)) == {"Launch", "Risk"}
        assert db.ProjectIssueType.objects.filter(project=project).count() == 2

        # Starter work items with sequential sequence_id and labels
        issues = list(db.Issue.objects.filter(project=project).order_by("sequence_id"))
        assert [(i.sequence_id, i.name, i.state.name, i.priority) for i in issues] == [
            (1, "Draft announcement", "In Progress", "urgent"),
            (2, "Legal signoff", "Backlog", "medium"),
        ]
        assert list(issues[0].label_issue.values_list("label__name", flat=True)) == ["Launch"]

        # Creator is Project Admin
        assert db.ProjectMember.objects.get(project=project, member=lead_user).role == 20

        # Idempotent replay returns same project without creating duplicate
        inst_replay = ws_member.post(
            _ws_proj_tpl_url(workspace.slug, tpl_id, "instantiate"),
            {"name": "Launch Alpha", "identifier": "LAL", "project_lead": str(lead_user.id)},
            format="json",
            **headers,
        )
        assert inst_replay.status_code == 200
        assert inst_replay.json()["id"] == proj_id
        assert db.Project.objects.filter(workspace=workspace).count() == 1

        # Reusing key with different payload returns 409
        inst_conflict_key = ws_member.post(
            _ws_proj_tpl_url(workspace.slug, tpl_id, "instantiate"),
            {"name": "Launch Beta", "identifier": "LBT"},
            format="json",
            **headers,
        )
        assert inst_conflict_key.status_code == 409

        # Duplicate identifier returns 400 and rolls back completely (zero partial project)
        dup_id = session_client.post(
            _ws_proj_tpl_url(workspace.slug, tpl_id, "instantiate"),
            {"name": "Another Name", "identifier": "LAL"},
            format="json",
        )
        assert dup_id.status_code == 400
        assert db.Project.objects.filter(workspace=workspace).count() == 1
        assert db.Project.objects.filter(name="Another Name").count() == 0

        # Mid-transaction failure (missing referenced issue_type_id) rolls back entire project
        ws_type = db.IssueType.objects.create(workspace=workspace, name="Incident", is_active=True)
        tpl_with_type = session_client.post(
            _ws_proj_tpl_url(workspace.slug),
            {
                "name": "Incident Template",
                "is_issue_type_enabled": True,
                "states_config": _valid_states(),
                "issue_types_config": [{"issue_type_id": str(ws_type.id), "is_default": True}],
            },
            format="json",
        ).json()
        ws_type.is_active = False
        ws_type.save(update_fields=["is_active"])
        failed_inst = session_client.post(
            _ws_proj_tpl_url(workspace.slug, tpl_with_type["id"], "instantiate"),
            {"name": "Rolled Back Project", "identifier": "RBP"},
            format="json",
        )
        assert failed_inst.status_code == 409
        assert not db.Project.objects.filter(identifier="RBP").exists()
        assert not db.ProjectIdentifier.objects.filter(name="RBP").exists()

    def test_project_template_idempotency_replay_rechecks_private_project_acl(self, session_client, workspace):
        creator, creator_client = _make_user_client(workspace, 20)
        tpl = db.ProjectTemplate.objects.create(
            workspace=workspace,
            name="Secret Replay Tpl",
            network=0,
            states_config=_valid_states(),
            created_by=creator,
        )

        headers = {"HTTP_IDEMPOTENCY_KEY": "secret-replay-key-1"}
        created = creator_client.post(
            _ws_proj_tpl_url(workspace.slug, tpl.id, "instantiate"),
            {"name": "Private Alpha", "identifier": "PVA", "network": 0},
            format="json",
            **headers,
        )
        assert created.status_code == 201, created.data
        proj_id = created.json()["id"]

        # Active member can replay idempotently
        replay_ok = creator_client.post(
            _ws_proj_tpl_url(workspace.slug, tpl.id, "instantiate"),
            {"name": "Private Alpha", "identifier": "PVA", "network": 0},
            format="json",
            **headers,
        )
        assert replay_ok.status_code == 200
        assert replay_ok.json()["id"] == proj_id

        # Downgrading ProjectMember to Guest (5) on the private project rejects replay
        pm = db.ProjectMember.objects.get(project_id=proj_id, member=creator)
        pm.role = 5
        pm.save(update_fields=["role"])
        downgraded_pm = creator_client.post(
            _ws_proj_tpl_url(workspace.slug, tpl.id, "instantiate"),
            {"name": "Private Alpha", "identifier": "PVA", "network": 0},
            format="json",
            **headers,
        )
        assert downgraded_pm.status_code == 403
        assert "members" not in downgraded_pm.json()

        # Deactivating user from private project (even while workspace admin) rejects replay
        pm.is_active = False
        pm.save(update_fields=["is_active"])
        deactivated_pm = creator_client.post(
            _ws_proj_tpl_url(workspace.slug, tpl.id, "instantiate"),
            {"name": "Private Alpha", "identifier": "PVA", "network": 0},
            format="json",
            **headers,
        )
        assert deactivated_pm.status_code == 403
        assert "members" not in deactivated_pm.json()

        # Restoring active ProjectMember restores access unless WorkspaceMember is downgraded to Guest (5)
        pm.role = 20
        pm.is_active = True
        pm.save(update_fields=["role", "is_active"])
        db.WorkspaceMember.objects.filter(workspace=workspace, member=creator).update(role=5)
        downgraded_ws = creator_client.post(
            _ws_proj_tpl_url(workspace.slug, tpl.id, "instantiate"),
            {"name": "Private Alpha", "identifier": "PVA", "network": 0},
            format="json",
            **headers,
        )
        assert downgraded_ws.status_code == 403

        # Deleting ProjectMember completely while WorkspaceMember is active Admin still rejects private project replay
        db.WorkspaceMember.objects.filter(workspace=workspace, member=creator).update(role=20)
        pm.delete()
        deleted_pm = creator_client.post(
            _ws_proj_tpl_url(workspace.slug, tpl.id, "instantiate"),
            {"name": "Private Alpha", "identifier": "PVA", "network": 0},
            format="json",
            **headers,
        )
        assert deleted_pm.status_code == 403
        assert "members" not in deleted_pm.json()

    def test_template_serializers_reject_non_standard_json_types(self, session_client, workspace):
        page_tpl = db.PageTemplate.objects.create(
            workspace=workspace,
            name="Valid Tpl",
            description_html="<p>Body</p>",
        )
        proj_tpl = db.ProjectTemplate.objects.create(
            workspace=workspace,
            name="Valid Proj Tpl",
            states_config=_valid_states(),
        )

        # Non-dict root JSON types must fail with 400 (never 500)
        for bad_root in ([1, 2], 123, True, None):
            assert session_client.post(_ws_page_tpl_url(workspace.slug), bad_root, format="json").status_code == 400
            assert (
                session_client.post(
                    _ws_page_tpl_url(workspace.slug, page_tpl.id, "instantiate"), bad_root, format="json"
                ).status_code
                == 400
            )
            assert session_client.post(_ws_proj_tpl_url(workspace.slug), bad_root, format="json").status_code == 400
            assert (
                session_client.post(
                    _ws_proj_tpl_url(workspace.slug, proj_tpl.id, "instantiate"), bad_root, format="json"
                ).status_code
                == 400
            )

        # Unhashable / mistyped nested fields in ProjectTemplate must return 400 (never TypeError 500)
        bad_nested_payloads = [
            {
                "name": "Bad State Group List",
                "states_config": [{"name": "Todo", "group": ["unstarted"], "default": True}],
            },
            {
                "name": "Bad State Group Dict",
                "states_config": [{"name": 123, "group": {"g": "unstarted"}, "default": True}],
            },
            {
                "name": "Bad State Default Flag",
                "states_config": [{"name": "Todo", "group": "unstarted", "default": "yes"}],
            },
            {
                "name": "Bad Starter Priority List",
                "states_config": _valid_states(),
                "starter_items_config": [{"name": "Item 1", "priority": ["high"]}],
            },
            {
                "name": "Bad Starter Priority Dict & Labels Bool",
                "states_config": _valid_states(),
                "starter_items_config": [
                    {"name": "Item 1", "priority": {"level": "high"}, "label_names": False}
                ],
            },
            {
                "name": "Bad Issue Type List Id",
                "states_config": _valid_states(),
                "is_issue_type_enabled": True,
                "issue_types_config": [{"issue_type_id": [1], "is_default": "true"}],
            },
            {
                "name": "Bad Starter Both Html And Non-String Description Dict",
                "states_config": _valid_states(),
                "starter_items_config": [
                    {"name": "Item 1", "description_html": "<p>Valid HTML</p>", "description": {"bad": 1}}
                ],
            },
            {
                "name": "Bad Starter Both Html And List Description",
                "states_config": _valid_states(),
                "starter_items_config": [
                    {"name": "Item 1", "description_html": "<p>Valid HTML</p>", "description": ["bad"]}
                ],
            },
            {
                "name": "Bad Starter Both Html And Int Description",
                "states_config": _valid_states(),
                "starter_items_config": [
                    {"name": "Item 1", "description_html": "<p>Valid HTML</p>", "description": 123}
                ],
            },
            {
                "name": "Bad Starter Both Html And Bool Description",
                "states_config": _valid_states(),
                "starter_items_config": [
                    {"name": "Item 1", "description_html": "<p>Valid HTML</p>", "description": False}
                ],
            },
            {
                "name": "Bad Starter Both Non-String Html And String Description",
                "states_config": _valid_states(),
                "starter_items_config": [
                    {"name": "Item 1", "description_html": ["<p>bad</p>"], "description": "Valid description"}
                ],
            },
        ]
        for payload in bad_nested_payloads:
            res = session_client.post(_ws_proj_tpl_url(workspace.slug), payload, format="json")
            assert res.status_code == 400, (payload["name"], res.status_code, res.data)

        # Bool false on instantiate network must be rejected (not coerced to SECRET=0)
        bad_inst_net = session_client.post(
            _ws_proj_tpl_url(workspace.slug, proj_tpl.id, "instantiate"),
            {"name": "NetBool", "identifier": "NBL", "network": False},
            format="json",
        )
        assert bad_inst_net.status_code == 400

    def test_project_template_issue_type_double_reference_preserves_default_without_drift(
        self, session_client, workspace
    ):
        bug_type = db.IssueType.objects.create(workspace=workspace, name="Bug", is_active=True)
        task_type = db.IssueType.objects.create(workspace=workspace, name="Task", is_active=True)

        # Serializer must reject referencing same workspace IssueType by both issue_type_id and name
        dup_ref = session_client.post(
            _ws_proj_tpl_url(workspace.slug),
            {
                "name": "Dup Type Ref",
                "is_issue_type_enabled": True,
                "states_config": _valid_states(),
                "issue_types_config": [
                    {"issue_type_id": str(bug_type.id), "is_default": False},
                    {"name": "bug", "is_default": True},
                ],
            },
            format="json",
        )
        assert dup_ref.status_code == 400

        # Pre-existing / legacy template with double reference to same IssueType (is_default=True on second ref)
        # must preserve is_default=True cleanly on ProjectIssueType AND match starter Issue.type without drift
        legacy_double_tpl = db.ProjectTemplate.objects.create(
            workspace=workspace,
            name="Double Ref Instantiation",
            is_issue_type_enabled=True,
            states_config=_valid_states(),
            issue_types_config=[
                {"issue_type_id": str(bug_type.id), "is_default": False},
                {"name": "bug", "is_default": True, "level": 0},
                {"issue_type_id": str(task_type.id), "is_default": False},
            ],
            starter_items_config=[{"name": "Fix bug first", "priority": "high"}],
        )
        inst = session_client.post(
            _ws_proj_tpl_url(workspace.slug, legacy_double_tpl.id, "instantiate"),
            {"name": "Double Ref Project", "identifier": "DRP"},
            format="json",
        )
        assert inst.status_code == 201, inst.data
        project = db.Project.objects.get(pk=inst.json()["id"])

        pits = list(db.ProjectIssueType.objects.filter(project=project))
        assert len(pits) == 2
        default_pits = [p for p in pits if p.is_default]
        assert len(default_pits) == 1
        assert default_pits[0].issue_type_id == bug_type.id
        starter = db.Issue.objects.get(project=project, name="Fix bug first")
        assert starter.type_id == bug_type.id
