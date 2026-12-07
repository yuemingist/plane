# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.db.models import Count, Exists, F, OuterRef, Q
from rest_framework.exceptions import PermissionDenied

from plane.app.permissions import ROLE
from plane.db.models import IntakeIssue, Issue, ProjectMember, StateGroup, WorkspaceMember
from plane.db.models.intake import IntakeIssueStatus

PROGRESS_GROUPS = (
    StateGroup.BACKLOG,
    StateGroup.UNSTARTED,
    StateGroup.STARTED,
    StateGroup.COMPLETED,
    StateGroup.CANCELLED,
)
ALL_PROJECT_ROLES = tuple(role.value for role in ROLE)


def _user_id(user):
    return getattr(user, "id", user)


def _is_eligible_actor(user):
    if user is None:
        return False
    if hasattr(user, "is_active") and not user.is_active:
        return False
    if hasattr(user, "is_bot") and user.is_bot:
        return False
    return True


def active_issue_workspace_members(user, *, slug=None, workspace_id=None):
    user_id = _user_id(user)
    if not user_id or not _is_eligible_actor(user):
        return WorkspaceMember.objects.using("default").none()
    members = WorkspaceMember.objects.using("default").filter(
        member_id=user_id,
        member__is_active=True,
        member__is_bot=False,
        is_active=True,
        deleted_at__isnull=True,
        role__in=ALL_PROJECT_ROLES,
        workspace__deleted_at__isnull=True,
    )
    if slug is not None:
        members = members.filter(workspace__slug=slug)
    if workspace_id is not None:
        members = members.filter(workspace_id=workspace_id)
    return members


def active_issue_project_members(
    user,
    *,
    slug=None,
    workspace_id=None,
    project_id=None,
    project_ids=None,
    roles=ALL_PROJECT_ROLES,
):
    user_id = _user_id(user)
    if not user_id or not _is_eligible_actor(user):
        return ProjectMember.objects.using("default").none()
    ws_members = active_issue_workspace_members(user, slug=slug, workspace_id=workspace_id).filter(
        workspace_id=OuterRef("workspace_id")
    )
    if ROLE.GUEST.value not in roles:
        ws_members = ws_members.exclude(role=ROLE.GUEST.value)
    members = (
        ProjectMember.objects.using("default")
        .filter(
            member_id=user_id,
            member__is_active=True,
            member__is_bot=False,
            is_active=True,
            deleted_at__isnull=True,
            role__in=roles,
            workspace__deleted_at__isnull=True,
            project__workspace_id=F("workspace_id"),
            project__archived_at__isnull=True,
            project__deleted_at__isnull=True,
        )
        .filter(Exists(ws_members))
    )
    if slug is not None:
        members = members.filter(workspace__slug=slug)
    if workspace_id is not None:
        members = members.filter(workspace_id=workspace_id)
    if project_id is not None:
        members = members.filter(project_id=project_id)
    if project_ids is not None:
        members = members.filter(project_id__in=project_ids)
    return members


def base_issue_queryset(*, queryset=None, include_archived=False, include_intake=False):
    if queryset is not None:
        issues = queryset.filter(deleted_at__isnull=True)
    elif include_archived or include_intake:
        issues = Issue.objects.all()
    else:
        issues = Issue.issue_objects.all()

    issues = issues.filter(
        is_draft=False,
        workspace__deleted_at__isnull=True,
        project__workspace_id=F("workspace_id"),
        project__deleted_at__isnull=True,
        project__archived_at__isnull=True,
    )
    if not include_archived:
        issues = issues.filter(archived_at__isnull=True)

    pending_intake = IntakeIssue.objects.filter(
        issue_id=OuterRef("pk"),
        project_id=OuterRef("project_id"),
        deleted_at__isnull=True,
        status=IntakeIssueStatus.PENDING.value,
    )
    if include_intake:
        valid_intake = IntakeIssue.objects.filter(
            issue_id=OuterRef("pk"),
            project_id=OuterRef("project_id"),
            deleted_at__isnull=True,
        )
        issues = issues.filter(~Q(state__group=StateGroup.TRIAGE.value) | Exists(valid_intake))
    else:
        issues = issues.exclude(state__group=StateGroup.TRIAGE.value).filter(~Exists(pending_intake))
    return issues


def accessible_issues(
    user,
    *,
    queryset=None,
    slug=None,
    workspace_id=None,
    project_id=None,
    project_ids=None,
    include_archived=False,
    include_intake=False,
):
    """Cross-project Exists-based Issue ACL policy evaluated against primary DB."""
    user_id = _user_id(user)
    if not user_id or not _is_eligible_actor(user):
        base = queryset if queryset is not None else Issue.objects.all()
        return base.using("default").none()

    issues = base_issue_queryset(
        queryset=queryset,
        include_archived=include_archived,
        include_intake=include_intake,
    ).using("default")
    if slug is not None:
        issues = issues.filter(workspace__slug=slug)
    if workspace_id is not None:
        issues = issues.filter(workspace_id=workspace_id)
    if project_id is not None:
        issues = issues.filter(project_id=project_id)
    if project_ids is not None:
        issues = issues.filter(project_id__in=project_ids)

    non_guest_members = active_issue_project_members(
        user,
        slug=slug,
        workspace_id=workspace_id,
        project_id=project_id,
        project_ids=project_ids,
        roles=(ROLE.ADMIN.value, ROLE.MEMBER.value),
    ).filter(
        project_id=OuterRef("project_id"),
        workspace_id=OuterRef("workspace_id"),
    )
    all_members = active_issue_project_members(
        user,
        slug=slug,
        workspace_id=workspace_id,
        project_id=project_id,
        project_ids=project_ids,
    ).filter(
        project_id=OuterRef("project_id"),
        workspace_id=OuterRef("workspace_id"),
    )
    return issues.filter(
        Exists(non_guest_members)
        | Exists(all_members.filter(project__guest_view_all_features=True))
        | (Q(created_by_id=user_id) & Exists(all_members.filter(project__guest_view_all_features=False)))
    )


def project_membership(user, slug, project_id):
    membership = (
        ProjectMember.objects.filter(
            member=user,
            project_id=project_id,
            is_active=True,
            role__in=ALL_PROJECT_ROLES,
            workspace__slug=slug,
            workspace__deleted_at__isnull=True,
            project__workspace_id=F("workspace_id"),
            project__archived_at__isnull=True,
            project__deleted_at__isnull=True,
        )
        .select_related("project")
        .first()
    )
    if not membership:
        raise PermissionDenied("An active project membership is required.")
    return membership


def restricted_guest(membership):
    return membership.role == ROLE.GUEST.value and not membership.project.guest_view_all_features


def visible_project_issues(membership, *, include_archived=False):
    issues = base_issue_queryset(include_archived=include_archived).filter(
        project_id=membership.project_id,
        workspace_id=membership.workspace_id,
    )
    if restricted_guest(membership):
        issues = issues.filter(created_by_id=membership.member_id)
    return issues


def progress_counts():
    return {
        "total_issues": Count("id"),
        **{f"{group}_issues": Count("id", filter=Q(state__group=group)) for group in PROGRESS_GROUPS},
    }
