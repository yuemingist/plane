# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import base64
from datetime import timedelta
from io import StringIO
from unittest.mock import patch
from uuid import uuid4

import pytest
from django.core.management import call_command
from django.utils import timezone
from rest_framework.test import APIClient

from plane.app.permissions import ROLE
from plane.app.serializers import (
    IssueCommentSerializer,
    IssueCreateSerializer,
    PageBinaryUpdateSerializer,
    PageDetailSerializer,
    PageSerializer,
)
from plane.app.views.page.protocol import InternalPageLiveEndpoint
from plane.db.models import (
    Issue,
    IssueComment,
    LiveNodeRegistration,
    Page,
    PageAccessChange,
    PageAccessFence,
    PageLiveSession,
    PageVersion,
    Project,
    ProjectMember,
    ProjectPage,
    SearchProjectionEntityType,
    SearchTextProjection,
    State,
    StateGroup,
)
from plane.utils.page_access_fence import apply_intent
from plane.utils.page_document_schema import inspect_page_document
from plane.utils.search_projection import (
    compute_html_sha256,
    is_page_v2_projection_safe,
    sync_search_projection,
)

pytestmark = [pytest.mark.unit, pytest.mark.django_db]


def test_serializer_write_hooks_sync_search_projection_for_issue_comment_and_page(workspace, create_user):
    project = Project.objects.create(name="WireProj", identifier="WIR", workspace=workspace)
    state = State.objects.create(project=project, workspace=workspace, name="Todo", group=StateGroup.UNSTARTED.value)

    # 1. IssueCreateSerializer create + update
    issue_ser = IssueCreateSerializer(
        data={
            "name": "Wiring Issue",
            "state_id": str(state.id),
            "description_html": '<p style="display:none; display:block">工作项安全正文 调研</p>',
        },
        context={"project_id": project.id, "workspace_id": workspace.id, "default_assignee_id": None},
    )
    assert issue_ser.is_valid(), issue_ser.errors
    issue = issue_ser.save()
    proj = SearchTextProjection.objects.get(issue=issue)
    assert proj.safe_text == "工作项安全正文 调研"
    assert proj.source_sha256 == compute_html_sha256(issue.description_html)

    # Non-description update must preserve existing safe_text
    name_patch = IssueCreateSerializer(
        issue,
        data={"name": "Wiring Issue Updated"},
        partial=True,
        context={"project_id": project.id},
    )
    assert name_patch.is_valid(), name_patch.errors
    issue = name_patch.save()
    proj.refresh_from_db()
    assert proj.safe_text == "工作项安全正文 调研"

    # Unsafe description update fails closed to safe_text == ""
    unsafe_patch = IssueCreateSerializer(
        issue,
        data={"description_html": '<p>前缀</p><span hidden>HiddenSecret</span>'},
        partial=True,
        context={"project_id": project.id},
    )
    assert unsafe_patch.is_valid(), unsafe_patch.errors
    issue = unsafe_patch.save()
    proj.refresh_from_db()
    assert proj.safe_text == ""
    assert proj.source_sha256 == compute_html_sha256(issue.description_html)

    # 2. IssueCommentSerializer create + update
    c_ser = IssueCommentSerializer(data={"comment_html": "<p>第一条评论 自动化</p>"})
    assert c_ser.is_valid(), c_ser.errors
    comment = c_ser.save(project_id=project.id, issue_id=issue.id, actor=create_user)
    c_proj = SearchTextProjection.objects.get(issue_comment=comment)
    assert c_proj.safe_text == "第一条评论 自动化"

    c_unsafe = IssueCommentSerializer(
        comment,
        data={"comment_html": '<p>改写</p><div hidden>Secret</div>'},
        partial=True,
    )
    assert c_unsafe.is_valid(), c_unsafe.errors
    comment = c_unsafe.save()
    c_proj.refresh_from_db()
    assert c_proj.safe_text == ""
    assert c_proj.source_sha256 == compute_html_sha256(comment.comment_html)

    # 3. PageSerializer create + PageDetailSerializer / PageBinaryUpdateSerializer update
    p_ser = PageSerializer(
        data={"name": "Wire Page"},
        context={
            "project_id": project.id,
            "owned_by_id": create_user.id,
            "description_json": {},
            "description_binary": None,
            "description_html": "<p>初始页面正文</p>",
        },
    )
    assert p_ser.is_valid(), p_ser.errors
    page = p_ser.save()
    p_proj = SearchTextProjection.objects.get(page=page)
    assert p_proj.safe_text == "初始页面正文"

    p_detail = PageDetailSerializer(page, data={"description_html": "<p>详情更新正文</p>"}, partial=True)
    assert p_detail.is_valid(), p_detail.errors
    page = p_detail.save()
    p_proj.refresh_from_db()
    assert p_proj.safe_text == "详情更新正文"

    p_bin = PageBinaryUpdateSerializer(page, data={"description_html": "<p>二进制路径正文</p>"}, partial=True)
    assert p_bin.is_valid(), p_bin.errors
    page = p_bin.save()
    p_proj.refresh_from_db()
    assert p_proj.safe_text == "二进制路径正文"


def test_live_v2_commit_syncs_trusted_search_projection(workspace, create_user, settings):
    project = Project.objects.create(name="LiveWireProj", identifier="LWP", workspace=workspace)
    ProjectMember.objects.create(project=project, member=create_user, workspace=workspace, role=ROLE.ADMIN.value)
    PageAccessFence.objects.create(
        workspace=workspace, protocol_enabled=True, restricted_enabled=True, schema_v2_write_enabled=True
    )
    page = Page.objects.create(workspace=workspace, owned_by=create_user, name="Live Page")
    ProjectPage.objects.create(workspace=workspace, project=project, page=page)

    browser = APIClient()
    browser.force_login(create_user)
    node = LiveNodeRegistration.objects.create(
        boot_id=uuid4(), deployment=settings.PAGE_LIVE_DEPLOYMENT, schema_version=2
    )
    session = PageLiveSession.objects.create(
        page=page,
        actor=create_user,
        session_id=browser.session.session_key,
        node=node,
        project=project,
        epoch=1,
        mode="editor",
        expires_at=timezone.now() + timedelta(minutes=2),
        schema_version=2,
    )

    ref_issue = Issue.objects.create(project=project, workspace=workspace, name="Secret Ref Title")
    registered = browser.post(
        f"/api/workspaces/{workspace.slug}/pages/{page.id}/embed-refs/",
        {"kind": "issue", "target_id": str(ref_issue.id)},
        format="json",
    )
    assert registered.status_code == 201, registered.data
    ref_id = registered.data["ref_id"]
    doc = {
        "type": "doc",
        "content": [
            {"type": "paragraph", "content": [{"type": "text", "text": "Live协同安全正文 调研"}]},
            {"type": "issue-embed-component", "attrs": {"ref_id": str(ref_id), "kind": "issue"}},
        ],
    }
    html = (
        "<p>Live协同安全正文 调研</p>"
        f'<issue-embed-component data-ref-id="{ref_id}" data-kind="issue">'
        "Work item reference</issue-embed-component>"
    )
    res = InternalPageLiveEndpoint().commit(
        node,
        page.id,
        {
            "session_handle": str(session.pk),
            "epoch": "1",
            "base_revision": "0",
            "update_id": str(uuid4()),
            "schema_version": 2,
            "description_binary": base64.b64encode(uuid4().bytes).decode(),
            "description_json": doc,
            "description_html": html,
            "title": "Live Page Updated",
        },
    )
    assert res.status_code == 200
    page.refresh_from_db()
    proj = SearchTextProjection.objects.get(page=page)
    assert proj.safe_text == "Live协同安全正文 调研"
    assert "Work item reference" not in proj.safe_text
    assert proj.source_sha256 == compute_html_sha256(page.description_html)

    # Negative check: even for schema_version == 2 commit, if projection check fails it fails closed
    with patch("plane.app.views.page.protocol.is_persisted_html_projection_safe", return_value=False):
        res_fail = InternalPageLiveEndpoint().commit(
            node,
            page.id,
            {
                "session_handle": str(session.pk),
                "epoch": "1",
                "base_revision": str(page.content_revision),
                "update_id": str(uuid4()),
                "schema_version": 2,
                "description_binary": base64.b64encode(uuid4().bytes).decode(),
                "description_json": doc,
                "description_html": html,
                "title": "Live Page FailClosed",
            },
        )
        assert res_fail.status_code == 200
    proj.refresh_from_db()
    assert proj.safe_text == ""


def test_version_restore_enforces_strict_v2_safety_and_fails_closed(workspace, create_user):
    project = Project.objects.create(name="RestoreProj", identifier="RST", workspace=workspace)
    ProjectMember.objects.create(project=project, member=create_user, workspace=workspace, role=ROLE.ADMIN.value)
    page = Page.objects.create(
        workspace=workspace,
        owned_by=create_user,
        name="Restore Target",
        content_schema_version=2,
        description_html="<p>初始</p>",
    )
    ProjectPage.objects.create(workspace=workspace, project=project, page=page)

    valid_doc = {
        "type": "doc",
        "content": [{"type": "paragraph", "content": [{"type": "text", "text": "有效版本恢复正文"}]}],
    }
    valid_html, _, _ = inspect_page_document(valid_doc, "<p>有效版本恢复正文</p>", 2)
    valid_ver = PageVersion.objects.create(
        workspace=workspace,
        page=page,
        owned_by=create_user,
        last_saved_at=timezone.now(),
        title="Restore Valid",
        description_binary=b"bin-valid",
        description_json=valid_doc,
        description_html=valid_html,
        schema_version=2,
    )
    op_valid = PageAccessChange.objects.create(
        workspace=workspace,
        initiated_by=create_user,
        epoch=1,
        kind="version_restore",
        intent={"page_id": str(page.id), "version_id": str(valid_ver.id)},
        expected_boot_ids=[],
    )
    apply_intent(op_valid)
    PageAccessChange.objects.filter(pk=op_valid.pk).update(applied_at=timezone.now())
    proj = SearchTextProjection.objects.get(page=page)
    assert proj.safe_text == "有效版本恢复正文"

    # Tampered v2 snapshot where description_json passes inspect_body()
    # but HTML contains untrusted legacy embed/mention -> fail-closed
    spoofed_ver = PageVersion.objects.create(
        workspace=workspace,
        page=page,
        owned_by=create_user,
        last_saved_at=timezone.now(),
        title="Restore Spoofed",
        description_binary=b"bin-spoof",
        description_json=valid_doc,
        description_html='<p>伪造v2快照正文</p><mention-component entity_name="issue">SecretRef</mention-component>',
        schema_version=2,
    )
    op_spoof = PageAccessChange.objects.create(
        workspace=workspace,
        initiated_by=create_user,
        epoch=2,
        kind="version_restore",
        intent={"page_id": str(page.id), "version_id": str(spoofed_ver.id)},
        expected_boot_ids=[],
    )
    apply_intent(op_spoof)
    PageAccessChange.objects.filter(pk=op_spoof.pk).update(applied_at=timezone.now())
    proj.refresh_from_db()
    assert proj.safe_text == ""

    # Tampered v2 snapshot where description_json plain text differs from HTML -> fail-closed
    mismatch_ver = PageVersion.objects.create(
        workspace=workspace,
        page=page,
        owned_by=create_user,
        last_saved_at=timezone.now(),
        title="Restore Mismatch",
        description_binary=b"bin-mismatch",
        description_json=valid_doc,
        description_html="<p>完全不一致的篡改HTML正文</p>",
        schema_version=2,
    )
    op_mismatch = PageAccessChange.objects.create(
        workspace=workspace,
        initiated_by=create_user,
        epoch=3,
        kind="version_restore",
        intent={"page_id": str(page.id), "version_id": str(mismatch_ver.id)},
        expected_boot_ids=[],
    )
    apply_intent(op_mismatch)
    PageAccessChange.objects.filter(pk=op_mismatch.pk).update(applied_at=timezone.now())
    proj.refresh_from_db()
    assert proj.safe_text == ""

    # Snapshot containing an unknown ProseMirror node type -> fail-closed
    unknown_node_doc = {
        "type": "doc",
        "content": [{"type": "evilUnknownNode", "content": [{"type": "text", "text": "未知节点正文"}]}],
    }
    unknown_ver = PageVersion.objects.create(
        workspace=workspace,
        page=page,
        owned_by=create_user,
        last_saved_at=timezone.now(),
        title="Restore Unknown Node",
        description_binary=b"bin-unknown",
        description_json=unknown_node_doc,
        description_html="<p>未知节点正文</p>",
        schema_version=2,
    )
    op_unknown = PageAccessChange.objects.create(
        workspace=workspace,
        initiated_by=create_user,
        epoch=4,
        kind="version_restore",
        intent={"page_id": str(page.id), "version_id": str(unknown_ver.id)},
        expected_boot_ids=[],
    )
    apply_intent(op_unknown)
    PageAccessChange.objects.filter(pk=op_unknown.pk).update(applied_at=timezone.now())
    proj.refresh_from_db()
    assert proj.safe_text == ""

    # Legacy v1 snapshot restore also fails closed
    v1_ver = PageVersion.objects.create(
        workspace=workspace,
        page=page,
        owned_by=create_user,
        last_saved_at=timezone.now(),
        title="Restore V1",
        description_binary=b"bin-v1",
        description_json=valid_doc,
        description_html="<p>历史v1正文</p>",
        schema_version=1,
    )
    op_v1 = PageAccessChange.objects.create(
        workspace=workspace,
        initiated_by=create_user,
        epoch=5,
        kind="version_restore",
        intent={"page_id": str(page.id), "version_id": str(v1_ver.id)},
        expected_boot_ids=[],
    )
    apply_intent(op_v1)
    proj.refresh_from_db()
    assert proj.safe_text == ""


def test_backfill_search_projections_is_bounded_reentrant_and_fail_closed(workspace, create_user):
    project = Project.objects.create(name="BackfillProj", identifier="BKF", workspace=workspace)
    state = State.objects.create(project=project, workspace=workspace, name="Todo", group=StateGroup.UNSTARTED.value)

    # Pre-existing trusted issue created via serializer should NOT be overwritten by backfill
    trusted_ser = IssueCreateSerializer(
        data={"name": "Trusted Issue", "state_id": str(state.id), "description_html": "<p>保留已同步正文</p>"},
        context={"project_id": project.id, "workspace_id": workspace.id, "default_assignee_id": None},
    )
    assert trusted_ser.is_valid()
    trusted_issue = trusted_ser.save()

    # Legacy unverified Issue / IssueComment / Page v1 rows without projections
    legacy_issue = Issue.objects.create(
        project=project,
        workspace=workspace,
        name="Legacy Issue",
        description_html="<p>旧正文</p><issue-embed>SecretRef</issue-embed>",
    )
    legacy_comment = IssueComment.objects.create(
        project=project,
        workspace=workspace,
        issue=legacy_issue,
        actor=create_user,
        comment_html="<p>旧评论</p><mention-component>SecretMention</mention-component>",
    )
    legacy_page = Page.objects.create(
        workspace=workspace,
        owned_by=create_user,
        name="Legacy Page",
        description_html="<p>旧页面</p><page-embed>SecretPage</page-embed>",
        content_schema_version=1,
    )

    # Clean v2 Page with verified description_json + description_html
    ref_id = str(uuid4())
    doc = {
        "type": "doc",
        "content": [
            {"type": "paragraph", "content": [{"type": "text", "text": "新版文档安全正文"}]},
            {"type": "issue-embed-component", "attrs": {"ref_id": ref_id, "kind": "issue"}},
        ],
    }
    html = (
        "<p>新版文档安全正文</p>"
        f'<issue-embed-component data-ref-id="{ref_id}" data-kind="issue">Work item reference</issue-embed-component>'
    )
    cleaned_html, _, _ = inspect_page_document(doc, html, 2)
    v2_page = Page.objects.create(
        workspace=workspace,
        owned_by=create_user,
        name="V2 Page",
        description_json=doc,
        description_html=cleaned_html,
        content_schema_version=2,
    )

    # Negative historical v2 Pages that pass weak checks but stay fail-closed even with --trust-page-v2
    spoofed_v2_empty_json = Page.objects.create(
        workspace=workspace,
        owned_by=create_user,
        name="Spoofed V2 Empty JSON",
        description_json={},
        description_html="<p>看似无害的旧HTML</p>",
        content_schema_version=2,
    )
    spoofed_v2_mention = Page.objects.create(
        workspace=workspace,
        owned_by=create_user,
        name="Spoofed V2 Mention",
        description_json={
            "type": "doc",
            "content": [{"type": "paragraph", "content": [{"type": "text", "text": "看似无害"}]}],
        },
        description_html='<p>看似无害</p><mention-component entity_name="issue">SecretMention</mention-component>',
        content_schema_version=2,
    )
    spoofed_v2_legacy_tag = Page.objects.create(
        workspace=workspace,
        owned_by=create_user,
        name="Spoofed V2 Legacy Tag",
        description_json={
            "type": "doc",
            "content": [{"type": "paragraph", "content": [{"type": "text", "text": "带旧标签"}]}],
        },
        description_html="<p>带旧标签</p><issue-embed>SecretEmbed</issue-embed>",
        content_schema_version=2,
    )
    spoofed_v2_text_mismatch = Page.objects.create(
        workspace=workspace,
        owned_by=create_user,
        name="Spoofed V2 Text Mismatch",
        description_json={
            "type": "doc",
            "content": [{"type": "paragraph", "content": [{"type": "text", "text": "JSON纯净文本"}]}],
        },
        description_html="<p>与JSON不一致的HTML正文</p>",
        content_schema_version=2,
    )
    spoofed_v2_unknown_node = Page.objects.create(
        workspace=workspace,
        owned_by=create_user,
        name="Spoofed V2 Unknown Node",
        description_json={
            "type": "doc",
            "content": [{"type": "mysteryNode", "content": [{"type": "text", "text": "未知节点"}]}],
        },
        description_html="<p>未知节点</p>",
        content_schema_version=2,
    )
    spoofed_v2_emoji_child = Page.objects.create(
        workspace=workspace,
        owned_by=create_user,
        name="Spoofed V2 Emoji Child",
        description_json={
            "type": "doc",
            "content": [
                {"type": "paragraph", "content": [{"type": "text", "text": "表情下挂未知子节点"}]},
                {"type": "emoji", "attrs": {"name": "smile"}, "content": [{"type": "evilChild"}]},
            ],
        },
        description_html="<p>表情下挂未知子节点</p>",
        content_schema_version=2,
    )
    bad_mark_doc_list = {
        "type": "doc",
        "content": [
            {
                "type": "paragraph",
                "content": [{"type": "text", "text": "畸形list标记", "marks": [{"type": ["bold"]}]}],
            }
        ],
    }
    bad_mark_doc_dict = {
        "type": "doc",
        "content": [
            {
                "type": "paragraph",
                "content": [{"type": "text", "text": "畸形dict标记", "marks": [{"type": {"k": "v"}}]}],
            }
        ],
    }
    pk_a, pk_b = sorted((uuid4(), uuid4()))
    spoofed_v2_bad_mark = Page.objects.create(
        id=pk_a,
        workspace=workspace,
        owned_by=create_user,
        name="Spoofed V2 Bad Mark",
        description_json=bad_mark_doc_list,
        description_html="<p>畸形list标记</p>",
        content_schema_version=2,
    )
    spoofed_v2_after_bad_mark = Page.objects.create(
        id=pk_b,
        workspace=workspace,
        owned_by=create_user,
        name="Spoofed V2 After Bad Mark",
        description_json=bad_mark_doc_dict,
        description_html="<p>畸形dict标记</p>",
        content_schema_version=2,
    )
    assert is_page_v2_projection_safe(doc, cleaned_html) is True
    assert is_page_v2_projection_safe({}, "<p>看似无害的旧HTML</p>") is False
    assert is_page_v2_projection_safe(spoofed_v2_mention.description_json, spoofed_v2_mention.description_html) is False
    assert (
        is_page_v2_projection_safe(spoofed_v2_legacy_tag.description_json, spoofed_v2_legacy_tag.description_html)
        is False
    )
    assert (
        is_page_v2_projection_safe(
            spoofed_v2_text_mismatch.description_json, spoofed_v2_text_mismatch.description_html
        )
        is False
    )
    assert (
        is_page_v2_projection_safe(spoofed_v2_unknown_node.description_json, spoofed_v2_unknown_node.description_html)
        is False
    )
    assert (
        is_page_v2_projection_safe(spoofed_v2_emoji_child.description_json, spoofed_v2_emoji_child.description_html)
        is False
    )
    assert is_page_v2_projection_safe(bad_mark_doc_list, "<p>畸形list标记</p>") is False
    assert is_page_v2_projection_safe(bad_mark_doc_dict, "<p>畸形dict标记</p>") is False

    # Default run (no flags): fail-closed by default for ALL historical rows INCLUDING clean v2_page
    call_command(
        "backfill_search_projections",
        batch_size=1,
        max_batches=1,
        workspace_slug=workspace.slug,
        stdout=StringIO(),
    )
    call_command(
        "backfill_search_projections",
        batch_size=3,
        workspace_slug=workspace.slug,
        stdout=StringIO(),
    )

    # Trusted issue created at write-time is preserved
    assert SearchTextProjection.objects.get(issue=trusted_issue).safe_text == "保留已同步正文"
    # Legacy rows fail-closed (safe_text == "")
    legacy_issue_proj = SearchTextProjection.objects.get(issue=legacy_issue)
    assert legacy_issue_proj.safe_text == ""
    assert legacy_issue_proj.source_sha256 == compute_html_sha256(legacy_issue.description_html)
    assert SearchTextProjection.objects.get(issue_comment=legacy_comment).safe_text == ""
    assert SearchTextProjection.objects.get(page=legacy_page).safe_text == ""
    # Historical v2 page ALSO defaults to fail-closed (safe_text == "") without --trust-page-v2
    assert SearchTextProjection.objects.get(page=v2_page).safe_text == ""

    # Re-running default backfill is a complete no-op
    out_noop = StringIO()
    call_command(
        "backfill_search_projections",
        batch_size=50,
        workspace_slug=workspace.slug,
        stdout=out_noop,
    )
    assert "synced=0" in out_noop.getvalue()

    # Opt-in --trust-page-v2: ONLY strictly verified v2_page is indexed; spoofed/unverified v2 & v1 remain fail-closed
    call_command(
        "backfill_search_projections",
        entity="page",
        workspace_slug=workspace.slug,
        trust_page_v2=True,
        stdout=StringIO(),
    )
    v2_proj = SearchTextProjection.objects.get(page=v2_page)
    assert v2_proj.entity_type == SearchProjectionEntityType.PAGE.value
    assert v2_proj.safe_text == "新版文档安全正文"
    assert SearchTextProjection.objects.get(page=legacy_page).safe_text == ""
    assert SearchTextProjection.objects.get(page=spoofed_v2_empty_json).safe_text == ""
    assert SearchTextProjection.objects.get(page=spoofed_v2_mention).safe_text == ""
    assert SearchTextProjection.objects.get(page=spoofed_v2_legacy_tag).safe_text == ""
    assert SearchTextProjection.objects.get(page=spoofed_v2_text_mismatch).safe_text == ""
    assert SearchTextProjection.objects.get(page=spoofed_v2_unknown_node).safe_text == ""
    assert SearchTextProjection.objects.get(page=spoofed_v2_emoji_child).safe_text == ""
    assert SearchTextProjection.objects.get(page=spoofed_v2_bad_mark).safe_text == ""
    assert SearchTextProjection.objects.get(page=spoofed_v2_after_bad_mark).safe_text == ""

    # Pre-existing matching-sha256 non-empty wrongly-trusted Page projections MUST be downgraded (not skipped),
    # and unhashable mark.type (list/dict) must not crash the loop before subsequent pages are cleaned
    sync_search_projection(legacy_page, trusted=True)
    sync_search_projection(spoofed_v2_text_mismatch, trusted=True)
    sync_search_projection(spoofed_v2_unknown_node, trusted=True)
    sync_search_projection(spoofed_v2_emoji_child, trusted=True)
    sync_search_projection(spoofed_v2_bad_mark, trusted=True)
    sync_search_projection(spoofed_v2_after_bad_mark, trusted=True)
    assert SearchTextProjection.objects.get(page=legacy_page).safe_text != ""
    assert SearchTextProjection.objects.get(page=spoofed_v2_text_mismatch).safe_text != ""
    assert SearchTextProjection.objects.get(page=spoofed_v2_unknown_node).safe_text != ""
    assert SearchTextProjection.objects.get(page=spoofed_v2_emoji_child).safe_text != ""
    assert SearchTextProjection.objects.get(page=spoofed_v2_bad_mark).safe_text != ""
    assert SearchTextProjection.objects.get(page=spoofed_v2_after_bad_mark).safe_text != ""

    call_command(
        "backfill_search_projections",
        entity="page",
        workspace_slug=workspace.slug,
        stdout=StringIO(),
    )
    assert SearchTextProjection.objects.get(page=legacy_page).safe_text == ""
    assert SearchTextProjection.objects.get(page=spoofed_v2_text_mismatch).safe_text == ""
    assert SearchTextProjection.objects.get(page=spoofed_v2_unknown_node).safe_text == ""
    assert SearchTextProjection.objects.get(page=spoofed_v2_emoji_child).safe_text == ""
    assert SearchTextProjection.objects.get(page=spoofed_v2_bad_mark).safe_text == ""
    assert SearchTextProjection.objects.get(page=spoofed_v2_after_bad_mark).safe_text == ""
    # Strictly valid v2 page that already passed verification remains intact
    assert SearchTextProjection.objects.get(page=v2_page).safe_text == "新版文档安全正文"

    # Second run is once again a complete no-op
    out_reentrant = StringIO()
    call_command(
        "backfill_search_projections",
        entity="page",
        workspace_slug=workspace.slug,
        stdout=out_reentrant,
    )
    assert "synced=0" in out_reentrant.getvalue()

    # Mutating legacy_issue HTML makes existing projection stale; re-running updates sha256 with trusted=False
    Issue.objects.filter(pk=legacy_issue.pk).update(description_html="<p>新旧变更</p>")
    legacy_issue.refresh_from_db()
    call_command(
        "backfill_search_projections",
        entity="issue",
        workspace_slug=workspace.slug,
        stdout=StringIO(),
    )
    legacy_issue_proj.refresh_from_db()
    assert legacy_issue_proj.safe_text == ""
    assert legacy_issue_proj.source_sha256 == compute_html_sha256("<p>新旧变更</p>")
