# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.db.models import Count, F, Q
from rest_framework.exceptions import PermissionDenied

from plane.app.permissions import ROLE
from plane.db.models import Issue, ProjectMember, StateGroup

PROGRESS_GROUPS = (
    StateGroup.BACKLOG,
    StateGroup.UNSTARTED,
    StateGroup.STARTED,
    StateGroup.COMPLETED,
    StateGroup.CANCELLED,
)


def project_membership(user, slug, project_id):
    membership = (
        ProjectMember.objects.filter(
            member=user,
            project_id=project_id,
            is_active=True,
            role__in=[role.value for role in ROLE],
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
    if include_archived:
        issues = Issue.objects.filter(is_draft=False).exclude(state__group=StateGroup.TRIAGE)
    else:
        issues = Issue.issue_objects.all()
    issues = issues.filter(project_id=membership.project_id, workspace_id=membership.workspace_id)
    if restricted_guest(membership):
        issues = issues.filter(created_by_id=membership.member_id)
    return issues


def progress_counts():
    return {
        "total_issues": Count("id"),
        **{f"{group}_issues": Count("id", filter=Q(state__group=group)) for group in PROGRESS_GROUPS},
    }
