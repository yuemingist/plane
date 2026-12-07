# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import pytest
from django.db import IntegrityError, connection, transaction

from plane.db.models import (
    Issue,
    IssueComment,
    Page,
    Project,
    SearchProjectionEntityType,
    SearchTextProjection,
)
from plane.utils.content_validator import validate_html_content
from plane.utils.search_projection import (
    SEARCH_PROJECTION_VERSION,
    compute_html_sha256,
    extract_safe_text,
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

    p_proj = sync_search_projection(page)
    i_proj = sync_search_projection(issue)
    c_proj = sync_search_projection(comment)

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
    p_proj_again = sync_search_projection(page)
    assert p_proj_again.id == p_proj.id

    page.description_html = "<p>更新后的正文</p>"
    page.save(update_fields=["description_html"])
    p_proj_updated = sync_search_projection(page)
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


def test_extract_safe_text_strips_complex_hidden_styles_and_bare_urls():
    html = """
    <p>可见首段</p>
    <div style="color: red; /*comment*/ display: none !important; font-size: 12px">HiddenDisplay</div>
    <div style="margin: 4px; visibility: collapse">HiddenCollapse</div>
    <div style="opacity: 0 !important">HiddenOpacity</div>
    <span style="font-size: 0px">HiddenFontZero</span>
    <p>访问 https://secret.example.com/a/b?t=1 或 //cdn.secret.local/x/y 或 www.private-site.org/path 结束</p>
    <p>中文紧邻www.adjacent-url.com/secret/item 结束</p>
    <p>中文路径 https://secret-cjk.example.com/机密文档 结束</p>
    """
    extracted = extract_safe_text(html)
    assert extracted == "可见首段\n访问 或 或 结束\n中文紧邻 结束\n中文路径 结束"
    for forbidden in (
        "HiddenDisplay",
        "HiddenCollapse",
        "HiddenOpacity",
        "HiddenFontZero",
        "secret.example.com",
        "cdn.secret.local",
        "private-site.org",
        "adjacent-url.com",
        "secret-cjk.example.com",
        "机密文档",
    ):
        assert forbidden not in extracted


def test_write_to_projection_fail_closed_pipeline(workspace, create_user):
    project = Project.objects.create(name="WriteProj", identifier="WRP", workspace=workspace)
    raw_html = (
        '<p>合法业务正文</p>'
        '<span hidden>Secret Hidden</span>'
        '<div style="color:red;display:none">Hidden2</div>'
        '<issue-embed data-ref-id="11111111-1111-1111-1111-111111111111">Secret Issue</issue-embed>'
        '<page-embed-component data-ref-id="22222222-2222-2222-2222-222222222222">'
        "Secret Page</page-embed-component>"
        '<mention-component id="1" entity_identifier="u1" entity_name="user_mention">@Alice</mention-component>'
    )
    ok, err, clean_html = validate_html_content(raw_html)
    assert ok and err is None
    for forbidden in ("Secret Hidden", "Hidden2", "Secret Issue", "Secret Page"):
        assert forbidden not in clean_html

    page = Page.objects.create(workspace=workspace, owned_by=create_user, name="SafePage", description_html=clean_html)
    issue = Issue.objects.create(project=project, workspace=workspace, name="SafeIssue", description_html=clean_html)
    comment = IssueComment.objects.create(
        project=project, workspace=workspace, issue=issue, actor=create_user, comment_html=clean_html
    )

    for obj in (page, issue, comment):
        proj = sync_search_projection(obj)
        assert proj.safe_text == "合法业务正文"
        for forbidden in ("Secret Hidden", "Hidden2", "Secret Issue", "Secret Page", "@Alice"):
            assert forbidden not in proj.safe_text

    # Also verify optional raw_html path keeps fingerprint aligned with persisted HTML
    proj_raw = sync_search_projection(issue, raw_html=raw_html)
    assert proj_raw.safe_text == "合法业务正文"
    assert proj_raw.source_sha256 == compute_html_sha256(issue.description_html)
