# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from uuid import uuid4

import pytest
from django.db import IntegrityError, connection, transaction

from plane.app.serializers import IssueCreateSerializer, PageSerializer
from plane.db.models import (
    Issue,
    IssueComment,
    Page,
    Project,
    SearchProjectionEntityType,
    SearchTextProjection,
    State,
    StateGroup,
)
from plane.utils.page_document_schema import inspect_page_document
from plane.utils.search_projection import (
    SEARCH_PROJECTION_VERSION,
    compute_html_sha256,
    extract_safe_text,
    is_persisted_html_projection_safe,
    sync_search_projection,
)

pytestmark = [pytest.mark.unit, pytest.mark.django_db]


def test_extract_safe_text_strips_references_mentions_links_hidden_and_unknown_nodes():
    html = """
    <h1>项目总结</h1>
    <p>第一段正文 <strong>重点说明</strong></p>
    <p>第二段正文</p>
    <issue-embed-component data-ref-id="11111111-1111-1111-1111-111111111111"
        data-kind="issue">Secret Issue Ref</issue-embed-component>
    <page-embed-component data-ref-id="22222222-2222-2222-2222-222222222222"
        data-kind="page">Secret Page Ref</page-embed-component>
    <issue-embed>Legacy Issue Secret</issue-embed>
    <work-item-embed>Legacy WorkItem Secret</work-item-embed>
    <page-embed>Legacy Page Secret</page-embed>
    <mention-component entity_name="issue" entity_identifier="abc">PROJ-42 Secret</mention-component>
    <a href="https://internal.example/secret?token=xyz">Secret Link Label</a>
    <img src="https://internal.example/pic.png" alt="Secret Alt Text" />
    <image-component src="https://internal.example/img.png">Asset Fallback</image-component>
    <div data-type="attachment" data-asset-id="33333333-3333-3333-3333-333333333333">Secret Attachment</div>
    <div data-type="mermaid" data-code="graph TD; SecretNode-->Other;">Mermaid Secret</div>
    <div hidden><p>Hidden Flag Secret</p></div>
    <span aria-hidden="true">Aria Hidden Secret</span>
    <div style="display: none"><p>CSS Hidden Secret</p></div>
    <unknown-widget><p>Unknown Subtree Secret</p></unknown-widget>
    <script>alert("xss")</script>
    <p>包含裸链接 https://secret.example.com/private?k=1 的末尾段落</p>
    """
    extracted = extract_safe_text(html)
    assert extracted == "项目总结\n第一段正文 重点说明\n第二段正文\n包含裸链接 的末尾段落"
    # Verify idempotence and block boundary separation (no accidental cross-paragraph concatenation)
    assert extract_safe_text(html) == extracted
    assert "重点说明第二段正文" not in extracted
    for forbidden in (
        "Secret Issue Ref",
        "Secret Page Ref",
        "Legacy Issue Secret",
        "Legacy WorkItem Secret",
        "Legacy Page Secret",
        "PROJ-42 Secret",
        "Secret Link Label",
        "Secret Alt Text",
        "Asset Fallback",
        "Secret Attachment",
        "Mermaid Secret",
        "Hidden Flag Secret",
        "Aria Hidden Secret",
        "CSS Hidden Secret",
        "Unknown Subtree Secret",
        "alert",
        "secret.example.com",
    ):
        assert forbidden not in extracted


def test_sync_search_projection_for_page_issue_and_comment_matches_pg15_sha256(workspace, create_user):
    project = Project.objects.create(name="SearchProj", identifier="SRCH", workspace=workspace)
    page = Page.objects.create(
        workspace=workspace,
        owned_by=create_user,
        name="中文页面",
        description_html="<p>页面正文 调研进度</p><mention-component>HiddenRef</mention-component>",
    )
    issue = Issue.objects.create(
        project=project,
        workspace=workspace,
        name="工作项",
        description_html="<p>工作项正文 自动化测试</p>",
    )
    comment = IssueComment.objects.create(
        project=project,
        workspace=workspace,
        issue=issue,
        actor=create_user,
        comment_html="<p>评论内容 验收通过</p>",
    )

    p_proj = sync_search_projection(page, trusted=True)
    i_proj = sync_search_projection(issue, trusted=True)
    c_proj = sync_search_projection(comment, trusted=True)

    assert p_proj.entity_type == SearchProjectionEntityType.PAGE
    assert p_proj.safe_text == "页面正文 调研进度"
    assert p_proj.projection_version == SEARCH_PROJECTION_VERSION
    assert p_proj.source_sha256 == compute_html_sha256(page.description_html)

    assert i_proj.entity_type == SearchProjectionEntityType.ISSUE
    assert i_proj.safe_text == "工作项正文 自动化测试"

    assert c_proj.entity_type == SearchProjectionEntityType.ISSUE_COMMENT
    assert c_proj.safe_text == "评论内容 验收通过"

    # Verify Python SHA-256 matches PostgreSQL 15 encode(sha256(convert_to(html, 'UTF8')), 'hex')
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT encode(sha256(convert_to(description_html, 'UTF8')), 'hex') FROM pages WHERE id = %s",
            [page.id],
        )
        pg_sha = cursor.fetchone()[0]
    assert pg_sha == p_proj.source_sha256

    # Repeated sync is idempotent and updates when source HTML changes
    p_proj_again = sync_search_projection(page, trusted=True)
    assert p_proj_again.id == p_proj.id

    page.description_html = "<p>更新后的正文</p>"
    page.save(update_fields=["description_html"])
    p_proj_updated = sync_search_projection(page, trusted=True)
    assert p_proj_updated.id == p_proj.id
    assert p_proj_updated.safe_text == "更新后的正文"
    assert p_proj_updated.source_sha256 == compute_html_sha256(page.description_html)

    # DB CheckConstraint rejects mismatched target FK
    with pytest.raises(IntegrityError), transaction.atomic():
        SearchTextProjection.objects.create(
            workspace=workspace,
            entity_type=SearchProjectionEntityType.PAGE,
            issue=issue,
            safe_text="bad",
            source_sha256="0" * 64,
        )


def test_extract_safe_text_css_cascade_and_bare_url_stripping():
    html = """
    <p>可见首段</p>
    <p style="display:none; display:block">层叠覆写可见</p>
    <p style="display:none; display:block flex">双关键字覆写可见</p>
    <p style="display: none; display: none block">InvalidNoneBlockHidden</p>
    <p style="display: none; display: block inline">InvalidBlockInlineHidden</p>
    <p style="display: none; display: flex grid">InvalidFlexGridHidden</p>
    <p style="display: none; display: bogus">InvalidDisplayKeepsHidden</p>
    <p style="visibility: hidden; visibility: invalid">InvalidVisibilityKeepsHidden</p>
    <p style="opacity: 0; opacity: notanumber">InvalidOpacityKeepsHidden</p>
    <p style="opacity: +0">PlusZeroOpacityHidden</p>
    <p style="opacity: +0%">PlusZeroPercentOpacityHidden</p>
    <p style="font-size: 0; font-size: nope">InvalidFontSizeKeepsHidden</p>
    <p style="display:none !important; display:block">ImportantHidden</p>
    <div style="color: red; /*comment*/ display: none !important; font-size: 12px">HiddenDisplay</div>
    <div style="margin: 4px; visibility: collapse">HiddenCollapse</div>
    <div style="opacity: 0 !important">HiddenOpacity</div>
    <span style="font-size: 0px">HiddenFontZero</span>
    <p>访问 https://secret.example.com/a/b?t=1 或 //cdn.secret.local/x/y 或 www.private-site.org/path 结束</p>
    <p>内网 internal.example.com/secret/token 与 localhost:8000/private 及 mailto:ops@secret.org tel:12345 结束</p>
    <p>无路径 example.com?token=secret 与 example.com#secret 与 localhost:8000?a=1 结束</p>
    <p>无路径前缀 //internal.test?a=1 与 www.example.com#hash 结束</p>
    <p>IP地址 127.0.0.1:8000/secret 与 192.168.1.1?token=1 与 //10.0.0.1/x 与 [::1]:8000/secret 版本 v1.5.1 保留</p>
    <p>映射IPv6 [::ffff:192.0.2.128]:8080/secret 与 //[::ffff:127.0.0.1]?k=v 结束</p>
    <p>嵌套IPv6 [2001:db8::192.0.2.1]?token=1 非法 [::ffff:999.0.0.1]:80/keep 保留</p>
    <p>中文紧邻www.adjacent-url.com/secret/item 结束</p>
    <p>中文路径 https://secret-cjk.example.com/机密文档 结束</p>
    """
    extracted = extract_safe_text(html)
    assert extracted == (
        "可见首段\n"
        "层叠覆写可见\n"
        "双关键字覆写可见\n"
        "访问 或 或 结束\n"
        "内网 与 及 结束\n"
        "无路径 与 与 结束\n"
        "无路径前缀 与 结束\n"
        "IP地址 与 与 与 版本 v1.5.1 保留\n"
        "映射IPv6 与 结束\n"
        "嵌套IPv6 非法 [::ffff:999.0.0.1]:80/keep 保留\n"
        "中文紧邻 结束\n"
        "中文路径 结束"
    )
    for forbidden in (
        "InvalidNoneBlockHidden",
        "InvalidBlockInlineHidden",
        "InvalidFlexGridHidden",
        "InvalidDisplayKeepsHidden",
        "InvalidVisibilityKeepsHidden",
        "InvalidOpacityKeepsHidden",
        "PlusZeroOpacityHidden",
        "PlusZeroPercentOpacityHidden",
        "InvalidFontSizeKeepsHidden",
        "ImportantHidden",
        "HiddenDisplay",
        "HiddenCollapse",
        "HiddenOpacity",
        "HiddenFontZero",
        "secret.example.com",
        "cdn.secret.local",
        "private-site.org",
        "internal.example.com",
        "localhost:8000",
        "ops@secret.org",
        "12345",
        "example.com",
        "token=secret",
        "internal.test",
        "127.0.0.1",
        "192.168.1.1",
        "10.0.0.1",
        "::1",
        "::ffff:192.0.2.128",
        "2001:db8::192.0.2.1",
        "adjacent-url.com",
        "secret-cjk.example.com",
        "机密文档",
    ):
        assert forbidden not in extracted


def test_serializer_preserves_css_override_and_fails_closed_when_markers_stripped(workspace, create_user):
    project = Project.objects.create(name="SerializerProj", identifier="SER", workspace=workspace)
    state = State.objects.create(project=project, workspace=workspace, name="Todo", group=StateGroup.UNSTARTED.value)

    # 1. CSS cascade override (display:none; display:block) is NOT modified on write and indexes visible text
    override_html = '<p style="display:none; display:block">保留可见正文</p>'
    issue_ser = IssueCreateSerializer(
        data={"name": "Override Issue", "state_id": str(state.id), "description_html": override_html},
        context={"project_id": project.id, "workspace_id": workspace.id, "default_assignee_id": None},
    )
    assert issue_ser.is_valid(), issue_ser.errors
    saved_issue = issue_ser.save()
    assert "display:none; display:block" in saved_issue.description_html
    assert "保留可见正文" in saved_issue.description_html
    trusted_flag = is_persisted_html_projection_safe(override_html, saved_issue.description_html)
    assert trusted_flag is True
    assert sync_search_projection(saved_issue, trusted=trusted_flag).safe_text == "保留可见正文"

    page_ser = PageSerializer(
        data={"name": "Override Page"},
        context={
            "project_id": project.id,
            "owned_by_id": create_user.id,
            "description_json": {},
            "description_binary": None,
            "description_html": override_html,
        },
    )
    assert page_ser.is_valid(), page_ser.errors
    saved_page = page_ser.save()
    assert "保留可见正文" in saved_page.description_html
    assert sync_search_projection(
        saved_page,
        trusted=is_persisted_html_projection_safe(override_html, saved_page.description_html),
    ).safe_text == "保留可见正文"

    # 2. Hidden / embed / ref markers stripped by shared validate_html_content -> fail-closed safe_text == ""
    unsafe_raw_html = (
        '<p>普通前缀</p>'
        '<span hidden>Secret Hidden</span>'
        '<div style="color:red;display:none">Hidden2</div>'
        '<issue-embed data-ref-id="11111111-1111-1111-1111-111111111111">Secret Issue</issue-embed>'
    )
    unsafe_issue_ser = IssueCreateSerializer(
        data={"name": "Unsafe Issue", "state_id": str(state.id), "description_html": unsafe_raw_html},
        context={"project_id": project.id, "workspace_id": workspace.id, "default_assignee_id": None},
    )
    assert unsafe_issue_ser.is_valid(), unsafe_issue_ser.errors
    unsafe_issue = unsafe_issue_ser.save()
    trusted_issue = is_persisted_html_projection_safe(unsafe_raw_html, unsafe_issue.description_html)
    assert trusted_issue is False
    issue_proj = sync_search_projection(unsafe_issue, trusted=trusted_issue)
    assert issue_proj.safe_text == ""
    assert issue_proj.source_sha256 == compute_html_sha256(unsafe_issue.description_html)

    unsafe_page_ser = PageSerializer(
        data={"name": "Unsafe Page"},
        context={
            "project_id": project.id,
            "owned_by_id": create_user.id,
            "description_json": {},
            "description_binary": None,
            "description_html": unsafe_raw_html,
        },
    )
    assert unsafe_page_ser.is_valid(), unsafe_page_ser.errors
    unsafe_page = unsafe_page_ser.save()
    trusted_page = is_persisted_html_projection_safe(unsafe_raw_html, unsafe_page.description_html)
    assert trusted_page is False
    page_proj = sync_search_projection(unsafe_page, trusted=trusted_page)
    assert page_proj.safe_text == ""
    assert page_proj.source_sha256 == compute_html_sha256(unsafe_page.description_html)


def test_live_v2_inspect_page_document_and_untrusted_backfill(workspace, create_user):
    issue_ref = str(uuid4())
    page_ref = str(uuid4())
    doc = {
        "type": "doc",
        "content": [
            {
                "type": "paragraph",
                "content": [{"type": "text", "text": "中文协作段落 internal.example.com/secret/token"}],
            },
            {"type": "issue-embed-component", "attrs": {"ref_id": issue_ref, "kind": "issue"}},
            {"type": "page-embed-component", "attrs": {"ref_id": page_ref, "kind": "page"}},
        ],
    }
    html = (
        '<p>中文协作段落 internal.example.com/secret/token mailto:bob@secret.example.com</p>'
        f'<issue-embed-component data-ref-id="{issue_ref}" data-kind="issue">'
        "Work item reference</issue-embed-component>"
        f'<page-embed-component data-ref-id="{page_ref}" data-kind="page">Page reference</page-embed-component>'
    )
    cleaned_html, refs, _ = inspect_page_document(doc, html, 2)
    assert str(issue_ref) in {str(k) for k in refs}

    page = Page.objects.create(
        workspace=workspace,
        owned_by=create_user,
        name="Live V2 Page",
        description_html=cleaned_html,
        content_schema_version=2,
    )
    # Omitting trusted defaults to fail-closed (safe_text == "")
    default_proj = sync_search_projection(page)
    assert default_proj.safe_text == ""
    assert default_proj.source_sha256 == compute_html_sha256(page.description_html)

    # Bidirectional trust transitions under the same fingerprint: False -> True -> False
    proj = sync_search_projection(page, trusted=True)
    assert proj.id == default_proj.id
    assert proj.safe_text == "中文协作段落"
    for forbidden in ("Work item reference", "Page reference", "internal.example.com", "bob@secret.example.com"):
        assert forbidden not in proj.safe_text

    untrusted_proj = sync_search_projection(page, trusted=False)
    assert untrusted_proj.id == default_proj.id
    assert untrusted_proj.safe_text == ""
    assert untrusted_proj.source_sha256 == compute_html_sha256(page.description_html)
