# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import base64
from datetime import timedelta
from io import StringIO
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
    PageAccessFence,
    PageLiveSession,
    Project,
    ProjectMember,
    ProjectPage,
    SearchProjectionEntityType,
    SearchTextProjection,
    State,
    StateGroup,
)
from plane.utils.page_document_schema import inspect_page_document
from plane.utils.search_projection import compute_html_sha256, sync_search_projection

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

    # Clean v2 Page created via inspect_page_document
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
        description_html=cleaned_html,
        content_schema_version=2,
    )

    # First bounded run (max_batches=1, batch_size=1) only processes 1 row per entity
    out1 = StringIO()
    call_command(
        "backfill_search_projections",
        batch_size=1,
        max_batches=1,
        workspace_slug=workspace.slug,
        stdout=out1,
    )
    # Run full backfill to finish remaining rows
    out2 = StringIO()
    call_command(
        "backfill_search_projections",
        batch_size=2,
        workspace_slug=workspace.slug,
        stdout=out2,
    )

    # Trusted issue preserved
    assert SearchTextProjection.objects.get(issue=trusted_issue).safe_text == "保留已同步正文"
    # Legacy rows fail-closed (safe_text == "")
    legacy_issue_proj = SearchTextProjection.objects.get(issue=legacy_issue)
    assert legacy_issue_proj.safe_text == ""
    assert legacy_issue_proj.source_sha256 == compute_html_sha256(legacy_issue.description_html)
    assert SearchTextProjection.objects.get(issue_comment=legacy_comment).safe_text == ""
    assert SearchTextProjection.objects.get(page=legacy_page).safe_text == ""

    # Clean v2 page projected with trusted=True
    v2_proj = SearchTextProjection.objects.get(page=v2_page)
    assert v2_proj.entity_type == SearchProjectionEntityType.PAGE.value
    assert v2_proj.safe_text == "新版文档安全正文"

    # Re-running backfill is a complete no-op (skipped all)
    out3 = StringIO()
    call_command(
        "backfill_search_projections",
        batch_size=50,
        workspace_slug=workspace.slug,
        stdout=out3,
    )
    assert "synced=0" in out3.getvalue()

    # Mutating legacy_issue HTML makes existing projection stale; re-running updates sha256 with trusted=False
    Issue.objects.filter(pk=legacy_issue.pk).update(description_html="<p>新旧变更</p>")
    legacy_issue.refresh_from_db()
    out4 = StringIO()
    call_command(
        "backfill_search_projections",
        entity="issue",
        workspace_slug=workspace.slug,
        stdout=out4,
    )
    legacy_issue_proj.refresh_from_db()
    assert legacy_issue_proj.safe_text == ""
    assert legacy_issue_proj.source_sha256 == compute_html_sha256("<p>新旧变更</p>")

    # Passing --no-trust-page-v2 projects stale/new v2 pages with trusted=False
    v2_proj.delete()
    sync_search_projection(v2_page, trusted=False)
    v2_proj = SearchTextProjection.objects.get(page=v2_page)
    v2_proj.delete()
    call_command(
        "backfill_search_projections",
        entity="page",
        workspace_slug=workspace.slug,
        no_trust_page_v2=True,
        stdout=StringIO(),
    )
    assert SearchTextProjection.objects.get(page=v2_page).safe_text == ""
