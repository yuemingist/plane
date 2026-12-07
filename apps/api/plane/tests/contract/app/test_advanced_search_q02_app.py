# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from uuid import uuid4

import pytest
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APIClient

from plane.app.permissions import ROLE
from plane.db.models import (
    Cycle,
    CycleIssue,
    Intake,
    IntakeIssue,
    Issue,
    IssueComment,
    IssueView,
    Module,
    Page,
    PageAccessFence,
    PageCollection,
    PageCollectionMember,
    Project,
    ProjectMember,
    ProjectPage,
    State,
    StateGroup,
    User,
    Workspace,
    WorkspaceMember,
)
from plane.db.models.intake import IntakeIssueStatus
from plane.utils.search_projection import sync_search_projection

pytestmark = [pytest.mark.contract, pytest.mark.django_db]


def _make_user(prefix: str) -> tuple[User, APIClient]:
    uid = uuid4().hex[:8]
    user = User.objects.create(email=f"{prefix}-{uid}@plane.so", username=f"{prefix}_{uid}")
    client = APIClient()
    client.force_authenticate(user=user)
    return user, client


def _url(slug: str) -> str:
    return f"/api/workspaces/{slug}/search/results/"


def test_advanced_search_auth_validation_and_empty_query(api_client, workspace, create_user):
    # Unauthenticated -> 401/403
    res_unauth = api_client.get(_url(workspace.slug), {"q": "hello"})
    assert res_unauth.status_code in (status.HTTP_401_UNAUTHORIZED, status.HTTP_403_FORBIDDEN)

    # Non-workspace member -> 403
    _, outsider_client = _make_user("outsider")
    res_outsider = outsider_client.get(_url(workspace.slug), {"q": "hello"})
    assert res_outsider.status_code == status.HTTP_403_FORBIDDEN

    # Active workspace member
    member, member_client = _make_user("member")
    WorkspaceMember.objects.create(workspace=workspace, member=member, role=ROLE.MEMBER.value)
    project = Project.objects.create(name="Test Project", identifier="TST", workspace=workspace)
    ProjectMember.objects.create(project=project, member=member, workspace=workspace, role=ROLE.MEMBER.value)
    Issue.objects.create(project=project, workspace=workspace, name="Secret Enum Check")

    # Empty q -> 200 with empty results, zero counts, no enumeration, Cache-Control: private, no-store
    res_empty = member_client.get(_url(workspace.slug), {"q": "   \u3000  "})
    assert res_empty.status_code == status.HTTP_200_OK
    assert res_empty["Cache-Control"] == "private, no-store"
    assert res_empty.data["results"] == []
    assert res_empty.data["counts"]["all"] == 0
    assert res_empty.data["next_page_results"] is False

    # Invalid entity / projects / per_page / >200 chars -> 400
    assert member_client.get(_url(workspace.slug), {"q": "a", "entity": "teamspace"}).status_code == 400
    assert member_client.get(_url(workspace.slug), {"q": "a", "projects": "not-a-uuid"}).status_code == 400
    assert member_client.get(_url(workspace.slug), {"q": "a", "per_page": "0"}).status_code == 400
    assert member_client.get(_url(workspace.slug), {"q": "x" * 201}).status_code == 400


def test_advanced_search_acl_isolation_across_workspaces_secret_projects_and_roles(workspace, create_user):
    admin_user = create_user
    admin_client = APIClient()
    admin_client.force_authenticate(user=admin_user)

    member, member_client = _make_user("member")
    guest, guest_client = _make_user("guest")
    WorkspaceMember.objects.create(workspace=workspace, member=member, role=ROLE.MEMBER.value)
    WorkspaceMember.objects.create(workspace=workspace, member=guest, role=ROLE.GUEST.value)

    # Open project where admin, member, guest are members (guest_view_all_features=False)
    open_proj = Project.objects.create(name="OpenProj", identifier="OPN", workspace=workspace, network=2)
    ProjectMember.objects.create(project=open_proj, member=admin_user, workspace=workspace, role=ROLE.ADMIN.value)
    ProjectMember.objects.create(project=open_proj, member=member, workspace=workspace, role=ROLE.MEMBER.value)
    ProjectMember.objects.create(project=open_proj, member=guest, workspace=workspace, role=ROLE.GUEST.value)

    # Secret project where admin_user is NOT a ProjectMember (only Workspace Admin!)
    secret_proj = Project.objects.create(name="SecretProj", identifier="SEC", workspace=workspace, network=0)
    ProjectMember.objects.create(project=secret_proj, member=member, workspace=workspace, role=ROLE.MEMBER.value)

    # Archived project where everyone is a member
    archived_proj = Project.objects.create(
        name="ArchivedProj", identifier="ARC", workspace=workspace, archived_at=timezone.now()
    )
    ProjectMember.objects.create(project=archived_proj, member=admin_user, workspace=workspace, role=ROLE.ADMIN.value)

    # Foreign workspace
    other_ws = Workspace.objects.create(name="Other WS", slug=f"other-{uuid4().hex[:6]}", owner=member)
    WorkspaceMember.objects.create(workspace=other_ws, member=member, role=ROLE.ADMIN.value)
    other_proj = Project.objects.create(name="OtherProj", identifier="OTH", workspace=other_ws)
    ProjectMember.objects.create(project=other_proj, member=member, workspace=other_ws, role=ROLE.ADMIN.value)

    state_open = State.objects.create(
        project=open_proj, workspace=workspace, name="Todo", group=StateGroup.UNSTARTED.value
    )
    triage_open = State.objects.create(
        project=open_proj, workspace=workspace, name="Triage", group=StateGroup.TRIAGE.value
    )
    intake_open = Intake.objects.create(project=open_proj, workspace=workspace, name="Default", is_default=True)

    # Guest's own entities vs foreign entities in open_proj
    guest_issue = Issue(project=open_proj, workspace=workspace, state=state_open, name="调研 Guest Own")
    guest_issue.save(created_by_id=guest.id)
    foreign_issue = Issue(project=open_proj, workspace=workspace, state=state_open, name="调研 Foreign Item")
    foreign_issue.save(created_by_id=member.id)
    draft_issue = Issue(project=open_proj, workspace=workspace, state=state_open, name="调研 Draft Item", is_draft=True)
    draft_issue.save(created_by_id=guest.id)
    archived_issue = Issue(
        project=open_proj,
        workspace=workspace,
        state=state_open,
        name="调研 Archived Item",
        archived_at=timezone.now().date(),
    )
    archived_issue.save(created_by_id=guest.id)

    # Intake issues (pending & snoozed valid; rejected excluded from intake search)
    guest_intake_issue = Issue(project=open_proj, workspace=workspace, state=triage_open, name="调研 Guest Intake")
    guest_intake_issue.save(created_by_id=guest.id)
    IntakeIssue.objects.create(
        intake=intake_open,
        project=open_proj,
        workspace=workspace,
        issue=guest_intake_issue,
        status=IntakeIssueStatus.PENDING.value,
    )
    foreign_intake_issue = Issue(project=open_proj, workspace=workspace, state=triage_open, name="调研 Foreign Intake")
    foreign_intake_issue.save(created_by_id=member.id)
    IntakeIssue.objects.create(
        intake=intake_open,
        project=open_proj,
        workspace=workspace,
        issue=foreign_intake_issue,
        status=IntakeIssueStatus.SNOOZED.value,
    )

    # Comments on guest_issue vs foreign_issue vs mismatched project comment
    guest_comment = IssueComment.objects.create(
        project=open_proj, workspace=workspace, issue=guest_issue, actor=member, comment_html="<p>调研 评论可见</p>"
    )
    sync_search_projection(guest_comment, trusted=True)
    foreign_comment = IssueComment.objects.create(
        project=open_proj, workspace=workspace, issue=foreign_issue, actor=member, comment_html="<p>调研 评论不可见</p>"
    )
    sync_search_projection(foreign_comment, trusted=True)
    # Mismatched parent project comment (stored under secret_proj while pointing to open_proj issue)
    mismatched_comment = IssueComment.objects.create(
        project=secret_proj, workspace=workspace, issue=foreign_issue, actor=member, comment_html="<p>调研 错配评论</p>"
    )
    sync_search_projection(mismatched_comment, trusted=True)

    # Cycles: cycle_with_guest vs cycle_foreign_only vs cycle_draft_only vs archived_cycle
    cycle_with_guest = Cycle.objects.create(
        project=open_proj, workspace=workspace, owned_by=member, name="调研 Cycle Guest"
    )
    CycleIssue.objects.create(project=open_proj, workspace=workspace, cycle=cycle_with_guest, issue=guest_issue)
    cycle_foreign = Cycle.objects.create(
        project=open_proj, workspace=workspace, owned_by=member, name="调研 Cycle Foreign"
    )
    CycleIssue.objects.create(project=open_proj, workspace=workspace, cycle=cycle_foreign, issue=foreign_issue)
    cycle_draft = Cycle.objects.create(
        project=open_proj, workspace=workspace, owned_by=member, name="调研 Cycle Draft"
    )
    CycleIssue.objects.create(project=open_proj, workspace=workspace, cycle=cycle_draft, issue=draft_issue)
    archived_cycle = Cycle.objects.create(
        project=open_proj, workspace=workspace, owned_by=member, name="调研 Cycle Archived", archived_at=timezone.now()
    )
    CycleIssue.objects.create(project=open_proj, workspace=workspace, cycle=archived_cycle, issue=guest_issue)

    # Modules: guest cannot search modules; non-member workspace admin cannot search secret_proj module
    open_module = Module.objects.create(project=open_proj, workspace=workspace, name="调研 Open Module")
    secret_module = Module.objects.create(project=secret_proj, workspace=workspace, name="调研 Secret Module")
    Module.objects.create(
        project=open_proj, workspace=workspace, name="调研 Archived Module", archived_at=timezone.now()
    )

    # Pages & Views
    guest_page = Page.objects.create(
        workspace=workspace, owned_by=guest, name="调研 Guest Page", access=Page.PUBLIC_ACCESS
    )
    ProjectPage.objects.create(workspace=workspace, project=open_proj, page=guest_page)
    foreign_priv_page = Page.objects.create(
        workspace=workspace, owned_by=member, name="调研 Private Page", access=Page.PRIVATE_ACCESS
    )
    ProjectPage.objects.create(workspace=workspace, project=open_proj, page=foreign_priv_page)
    archived_page = Page.objects.create(
        workspace=workspace, owned_by=guest, name="调研 Archived Page", archived_at=timezone.now().date()
    )
    ProjectPage.objects.create(workspace=workspace, project=open_proj, page=archived_page)

    guest_view = IssueView.objects.create(
        workspace=workspace, project=open_proj, owned_by=guest, name="调研 Guest View"
    )
    foreign_priv_view = IssueView.objects.create(
        workspace=workspace,
        project=open_proj,
        owned_by=member,
        name="调研 Private View",
        access=IssueView.Access.PRIVATE,
    )

    # Secret project & Archived project & Foreign workspace entities
    secret_issue = Issue(project=secret_proj, workspace=workspace, name="调研 Secret Issue")
    secret_issue.save(created_by_id=member.id)
    Issue.objects.create(project=archived_proj, workspace=workspace, name="调研 Archived Proj Issue")
    Issue.objects.create(project=other_proj, workspace=other_ws, name="调研 Foreign WS Issue")

    # 1. Restricted Guest: own issue/intake/comment/page/view + cycle_with_guest; 0 modules
    res_guest = guest_client.get(_url(workspace.slug), {"q": "调研", "per_page": 50})
    assert res_guest.status_code == status.HTTP_200_OK
    guest_ids = {(r["kind"], r["id"]) for r in res_guest.data["results"]}
    assert ("issue", str(guest_issue.id)) in guest_ids
    assert ("intake", str(guest_intake_issue.id)) in guest_ids
    assert ("comment", str(guest_comment.id)) in guest_ids
    assert ("cycle", str(cycle_with_guest.id)) in guest_ids
    assert ("page", str(guest_page.id)) in guest_ids
    assert ("issue_view", str(guest_view.id)) in guest_ids

    for forbidden in (
        ("issue", str(foreign_issue.id)),
        ("issue", str(draft_issue.id)),
        ("issue", str(archived_issue.id)),
        ("issue", str(secret_issue.id)),
        ("intake", str(foreign_intake_issue.id)),
        ("comment", str(foreign_comment.id)),
        ("comment", str(mismatched_comment.id)),
        ("cycle", str(cycle_foreign.id)),
        ("cycle", str(cycle_draft.id)),
        ("cycle", str(archived_cycle.id)),
        ("module", str(open_module.id)),
        ("module", str(secret_module.id)),
        ("page", str(foreign_priv_page.id)),
        ("page", str(archived_page.id)),
        ("issue_view", str(foreign_priv_view.id)),
    ):
        assert forbidden not in guest_ids
    assert res_guest.data["counts"]["module"] == 0
    assert res_guest.data["counts"]["all"] == len(res_guest.data["results"])

    # 2. Non-member Workspace Admin cannot see secret_proj entities & counts do NOT leak
    res_admin = admin_client.get(_url(workspace.slug), {"q": "调研", "per_page": 50})
    assert res_admin.status_code == status.HTTP_200_OK
    admin_ids = {(r["kind"], r["id"]) for r in res_admin.data["results"]}
    assert ("issue", str(secret_issue.id)) not in admin_ids
    assert ("module", str(secret_module.id)) not in admin_ids
    assert ("comment", str(mismatched_comment.id)) not in admin_ids

    # Forged projects=<secret_proj.id> silently returns 0 results & 0 counts (no existence leak)
    res_forged = admin_client.get(_url(workspace.slug), {"q": "调研", "projects": str(secret_proj.id)})
    assert res_forged.status_code == status.HTTP_200_OK
    assert res_forged.data["results"] == []
    assert res_forged.data["counts"]["all"] == 0

    # 3. Member in secret_proj DOES see secret_proj entities, NEVER foreign workspace or mismatched comment
    res_member = member_client.get(_url(workspace.slug), {"q": "调研", "per_page": 50})
    assert res_member.status_code == status.HTTP_200_OK
    member_ids = {(r["kind"], r["id"]) for r in res_member.data["results"]}
    assert ("issue", str(secret_issue.id)) in member_ids
    assert ("module", str(secret_module.id)) in member_ids
    assert ("comment", str(mismatched_comment.id)) not in member_ids


def test_advanced_search_restricted_wiki_revocation_and_pending_fence(workspace, create_user):
    admin = create_user
    member, member_client = _make_user("wikimem")
    WorkspaceMember.objects.create(workspace=workspace, member=member, role=ROLE.MEMBER.value)
    project = Project.objects.create(name="WikiProj", identifier="WIK", workspace=workspace)
    ProjectMember.objects.create(project=project, member=admin, workspace=workspace, role=ROLE.ADMIN.value)
    pm_member = ProjectMember.objects.create(
        project=project, member=member, workspace=workspace, role=ROLE.MEMBER.value
    )

    fence = PageAccessFence.objects.create(workspace=workspace, protocol_enabled=True, restricted_enabled=True)
    collection = PageCollection.objects.create(
        workspace=workspace, project=project, name="Restricted Col", visibility=PageCollection.RESTRICTED, position=0
    )
    grant = PageCollectionMember.objects.create(collection=collection, project_member=pm_member, role="viewer")
    page = Page.objects.create(
        workspace=workspace,
        owned_by=admin,
        name="调研 Restricted Wiki",
        collection=collection,
        position=0,
        is_global=False,
        access=Page.PUBLIC_ACCESS,
        description_html="<p>机密 Wiki 正文 调研</p>",
        content_schema_version=2,
    )
    ProjectPage.objects.create(workspace=workspace, project=project, page=page)
    sync_search_projection(page, trusted=True)

    # Granted viewer sees page
    res_granted = member_client.get(_url(workspace.slug), {"q": "调研", "entity": "page"})
    assert res_granted.status_code == status.HTTP_200_OK
    assert [r["id"] for r in res_granted.data["results"]] == [str(page.id)]
    assert res_granted.data["counts"]["page"] == 1

    # Pending fence -> fail-closed (0 results)
    fence.pending_operation = uuid4()
    fence.save(update_fields=["pending_operation"])
    res_pending = member_client.get(_url(workspace.slug), {"q": "调研", "entity": "page"})
    assert res_pending.data["results"] == []
    assert res_pending.data["counts"]["page"] == 0

    # Clear pending & revoke collection grant -> immediately excluded
    fence.pending_operation = None
    fence.save(update_fields=["pending_operation"])
    grant.delete(soft=False)
    res_revoked = member_client.get(_url(workspace.slug), {"q": "调研", "entity": "page"})
    assert res_revoked.data["results"] == []
    assert res_revoked.data["counts"]["page"] == 0


def test_advanced_search_cjk_ranking_fingerprint_and_cursor_binding(workspace, create_user):
    client = APIClient()
    client.force_authenticate(user=create_user)
    project = Project.objects.create(name="Web App", identifier="WEB", workspace=workspace)
    ProjectMember.objects.create(project=project, member=create_user, workspace=workspace, role=ROLE.ADMIN.value)
    state = State.objects.create(project=project, workspace=workspace, name="Todo", group=StateGroup.UNSTARTED.value)

    # Create issues to test ranking: exact > prefix > title substring > body
    body_only = Issue.objects.create(
        project=project,
        workspace=workspace,
        state=state,
        name="其他工作项",
        description_html=(
            '<p>这里只有正文包含 调研 进度，'
            '<script>alert("xss")</script>'
            '<mention-component>OnlyInRefToken</mention-component>'
            "以及很长的上下文用于验证摘要截取长度上限不超过一百二十个字符的限制测试"
            "继续填充一些文字确保总长度超过一百二十个字符边界</p>"
        ),
    )
    sync_search_projection(body_only, trusted=True)

    title_sub = Issue.objects.create(project=project, workspace=workspace, state=state, name="年度调研-进度汇总")
    sync_search_projection(title_sub, trusted=True)

    title_prefix = Issue.objects.create(project=project, workspace=workspace, state=state, name="调研进度第一阶段")
    sync_search_projection(title_prefix, trusted=True)

    title_exact = Issue.objects.create(project=project, workspace=workspace, state=state, name="调研")
    sync_search_projection(title_exact, trusted=True)

    # Untrusted projection (safe_text == "") -> body must NOT match
    untrusted_issue = Issue.objects.create(
        project=project,
        workspace=workspace,
        state=state,
        name="未投影标题",
        description_html="<p>调研 进度</p>",
    )
    sync_search_projection(untrusted_issue, trusted=False)

    # Multi-token AND + full-width space
    res_multi = client.get(_url(workspace.slug), {"q": "调研\u3000进度", "entity": "issue"})
    assert res_multi.status_code == status.HTTP_200_OK
    multi_ids = [r["id"] for r in res_multi.data["results"]]
    assert str(title_prefix.id) in multi_ids
    assert str(title_sub.id) in multi_ids
    assert str(body_only.id) in multi_ids
    assert str(title_exact.id) not in multi_ids  # missing "进度"
    assert str(untrusted_issue.id) not in multi_ids
    assert (
        multi_ids.index(str(title_prefix.id))
        < multi_ids.index(str(title_sub.id))
        < multi_ids.index(str(body_only.id))
    )

    body_card = next(r for r in res_multi.data["results"] if r["id"] == str(body_only.id))
    assert body_card["excerpt"] is not None
    assert len(body_card["excerpt"]) <= 120
    assert "调研" in body_card["excerpt"]
    assert "<script>" not in body_card["excerpt"]

    # Reference-only token never matches
    res_ref = client.get(_url(workspace.slug), {"q": "OnlyInRefToken"})
    assert res_ref.data["results"] == []

    # Exact 2-char CJK ranking: exact > prefix > substring > body
    res_cjk = client.get(_url(workspace.slug), {"q": "调研", "entity": "issue"})
    cjk_ids = [r["id"] for r in res_cjk.data["results"]]
    assert cjk_ids == [str(title_exact.id), str(title_prefix.id), str(title_sub.id), str(body_only.id)]

    # Case-insensitive <IDENT>-<SEQ> exact match ranks first
    target_seq = body_only.sequence_id
    res_ident = client.get(_url(workspace.slug), {"q": f"web-{target_seq}"})
    assert res_ident.status_code == status.HTTP_200_OK
    assert res_ident.data["results"][0]["id"] == str(body_only.id)
    assert res_ident.data["results"][0]["match_source"] == "exact"

    # Stale projection (HTML modified in DB without updating SearchTextProjection) -> body match stops working!
    Issue.objects.filter(pk=body_only.pk).update(description_html="<p>已变更未投影 调研 进度</p>")
    res_stale = client.get(_url(workspace.slug), {"q": "调研 进度", "entity": "issue"})
    stale_ids = [r["id"] for r in res_stale.data["results"]]
    assert str(body_only.id) not in stale_ids

    # Equal-rank & equal-timestamp pagination without duplicates or omissions + cursor tampering/binding check
    fixed_ts = timezone.now()
    same_rank_issues = []
    for i in range(5):
        item = Issue.objects.create(project=project, workspace=workspace, state=state, name=f"分页测试 {i}")
        same_rank_issues.append(item)
    Issue.objects.filter(pk__in=[x.id for x in same_rank_issues]).update(updated_at=fixed_ts)

    page1 = client.get(_url(workspace.slug), {"q": "分页测试", "per_page": 2})
    assert page1.status_code == 200
    assert len(page1.data["results"]) == 2
    assert page1.data["next_page_results"] is True
    cursor1 = page1.data["next_cursor"]
    assert cursor1

    # Tampered cursor -> 400
    assert (
        client.get(_url(workspace.slug), {"q": "分页测试", "per_page": 2, "cursor": cursor1 + "x"}).status_code
        == 400
    )
    # Context-mismatched cursor (different q / entity / projects / user) -> 400
    assert client.get(_url(workspace.slug), {"q": "分页", "per_page": 2, "cursor": cursor1}).status_code == 400
    assert (
        client.get(
            _url(workspace.slug),
            {"q": "分页测试", "entity": "issue", "per_page": 2, "cursor": cursor1},
        ).status_code
        == 400
    )
    assert (
        client.get(
            _url(workspace.slug),
            {"q": "分页测试", "projects": str(project.id), "per_page": 2, "cursor": cursor1},
        ).status_code
        == 400
    )

    other_user, other_client = _make_user("othercursor")
    WorkspaceMember.objects.create(workspace=workspace, member=other_user, role=ROLE.MEMBER.value)
    assert (
        other_client.get(_url(workspace.slug), {"q": "分页测试", "per_page": 2, "cursor": cursor1}).status_code == 400
    )

    page2 = client.get(_url(workspace.slug), {"q": "分页测试", "per_page": 2, "cursor": cursor1})
    page3 = client.get(_url(workspace.slug), {"q": "分页测试", "per_page": 2, "cursor": page2.data["next_cursor"]})
    assert len(page2.data["results"]) == 2
    assert len(page3.data["results"]) == 1
    assert page3.data["next_page_results"] is False
    all_returned_ids = [r["id"] for p in (page1, page2, page3) for r in p.data["results"]]
    assert len(all_returned_ids) == 5
    assert len(set(all_returned_ids)) == 5
    assert set(all_returned_ids) == {str(x.id) for x in same_rank_issues}


def test_advanced_search_workspace_guest_caps_stale_project_member_role_on_cycle_and_module(workspace, create_user):
    admin = create_user
    ws_guest, guest_client = _make_user("wsguestcap")
    WorkspaceMember.objects.create(workspace=workspace, member=ws_guest, role=ROLE.GUEST.value)

    project = Project.objects.create(
        name="CappedProj", identifier="CAP", workspace=workspace, guest_view_all_features=False
    )
    ProjectMember.objects.create(project=project, member=admin, workspace=workspace, role=ROLE.ADMIN.value)
    # Stale elevated ADMIN role on ProjectMember while WorkspaceMember is downgraded to GUEST (5)
    ProjectMember.objects.create(project=project, member=ws_guest, workspace=workspace, role=ROLE.ADMIN.value)

    state = State.objects.create(project=project, workspace=workspace, name="Todo", group=StateGroup.UNSTARTED.value)
    guest_issue = Issue(project=project, workspace=workspace, state=state, name="Guest Cap Own Issue")
    guest_issue.save(created_by_id=ws_guest.id)
    foreign_issue = Issue(project=project, workspace=workspace, state=state, name="Guest Cap Foreign Issue")
    foreign_issue.save(created_by_id=admin.id)

    cycle_own = Cycle.objects.create(
        project=project, workspace=workspace, owned_by=admin, name="CapTest Cycle Own"
    )
    CycleIssue.objects.create(project=project, workspace=workspace, cycle=cycle_own, issue=guest_issue)

    cycle_foreign = Cycle.objects.create(
        project=project, workspace=workspace, owned_by=admin, name="CapTest Cycle Foreign"
    )
    CycleIssue.objects.create(project=project, workspace=workspace, cycle=cycle_foreign, issue=foreign_issue)

    module_hidden = Module.objects.create(project=project, workspace=workspace, name="CapTest Module Hidden")

    res_cycles = guest_client.get(_url(workspace.slug), {"q": "CapTest", "entity": "cycle"})
    assert res_cycles.status_code == status.HTTP_200_OK
    assert [r["id"] for r in res_cycles.data["results"]] == [str(cycle_own.id)]
    assert res_cycles.data["counts"]["cycle"] == 1
    assert res_cycles.data["counts"]["module"] == 0

    res_modules = guest_client.get(_url(workspace.slug), {"q": "CapTest", "entity": "module"})
    assert res_modules.status_code == status.HTTP_200_OK
    assert res_modules.data["results"] == []
    assert str(module_hidden.id) not in {r["id"] for r in res_modules.data["results"]}
