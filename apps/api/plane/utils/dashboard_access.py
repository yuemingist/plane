# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.contrib.postgres.expressions import ArraySubquery
from django.db.models import Exists, OuterRef, Q, Subquery

from plane.db.models import CustomDashboard, DashboardProject, DashboardShare, DashboardVisibility, WorkspaceMember
from plane.utils.reporting import MEMBER_ROLES, ReportError, project_memberships


def board_missing():
    return ReportError(404, "scope_not_found", "Dashboard or widget not found.")


def visible_boards(member):
    sources = DashboardProject.objects.filter(dashboard_id=OuterRef("pk")).order_by()
    active_actor = WorkspaceMember.objects.filter(
        pk=member.pk,
        workspace_id=member.workspace_id,
        workspace__deleted_at__isnull=True,
        member_id=member.member_id,
        member__is_active=True,
        role__in=MEMBER_ROLES,
        is_active=True,
    )
    eligible_projects = project_memberships(member.workspace_id, member.member_id).order_by().values("project_id")
    grant = DashboardShare.objects.filter(
        dashboard_id=OuterRef("pk"),
        workspace_membership_id=member.pk,
        workspace_membership__workspace_id=member.workspace_id,
    ).order_by()
    # This anti-join rejects a whole dashboard when any one source is missing,
    # archived or inaccessible. Index filters/search cannot widen this scope.
    return (
        CustomDashboard.objects.filter(workspace_id=member.workspace_id)
        .annotate(granted_role=Subquery(grant.values("role")[:1]))
        .filter(Exists(active_actor), Exists(sources), ~Exists(sources.exclude(project_id__in=eligible_projects)))
        .filter(Q(owner_membership_id=member.pk) | Q(visibility=DashboardVisibility.WORKSPACE) | Q(Exists(grant)))
    )


def with_cards(queryset):
    # Fetch authorized metadata and its project IDs in the same statement so a
    # source replacement cannot race a later prefetch and leak the new IDs.
    sources = DashboardProject.objects.filter(dashboard_id=OuterRef("pk")).order_by("position").values("project_id")
    return queryset.select_related("owner_membership").annotate(source_project_ids=ArraySubquery(sources))


def visible_board(member, board_id):
    board = with_cards(visible_boards(member).filter(pk=board_id)).first()
    if board is None:
        raise board_missing()
    return board


def my_access(board, member):
    if board.owner_membership_id == member.pk:
        return "owner"
    return board.granted_role or "viewer"


def source_ids(board):
    return [str(project) for project in board.source_project_ids]


def locked_share_recipients(member, shares, sources):
    def rejected():
        return ReportError(400, "invalid_share_target", "One or more selected members cannot receive this share.")

    if str(member.member_id) in shares:
        raise rejected()
    # Lock matching target memberships (workspace, then project). Membership
    # revocations and reactivations follow with their transactional cleanup
    # triggers once these locks release. No grant can slip behind a revoke.
    recipients = list(
        WorkspaceMember.objects.filter(
            workspace_id=member.workspace_id,
            member_id__in=shares,
            role__in=MEMBER_ROLES,
            is_active=True,
            member__is_active=True,
            member__is_bot=False,
        )
        .select_for_update(of=("self",))
        .order_by("id")
    )
    if len(recipients) != len(shares):
        raise rejected()
    memberships = project_memberships(member.workspace_id, [row.member_id for row in recipients], many=True)
    pairs = set(
        memberships.filter(project_id__in=sources)
        .select_for_update(of=("self",))
        .order_by("id")
        .values_list("member_id", "project_id")
    )
    if len(pairs) != len(recipients) * len(sources):
        raise rejected()
    return recipients
