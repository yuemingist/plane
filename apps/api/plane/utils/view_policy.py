# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.db.models import Exists, F, OuterRef, Q

from plane.app.permissions import ROLE
from plane.db.models import IssueView, ProjectMember, ViewMember


def active_project_members():
    return ProjectMember.objects.filter(
        is_active=True,
        role__in=[role.value for role in ROLE],
        project__archived_at__isnull=True,
        project__deleted_at__isnull=True,
        project__workspace_id=F("workspace_id"),
    )


def visible_project_views(user_id):
    members = active_project_members().filter(
        project_id=OuterRef("project_id"), workspace_id=OuterRef("workspace_id"), member_id=user_id
    )
    allowed_guest = ~Exists(members.filter(role=ROLE.GUEST.value, project__guest_view_all_features=False))
    grants = ViewMember.objects.filter(
        view_id=OuterRef("pk"),
        member__project_id=OuterRef("project_id"),
        member__workspace_id=OuterRef("workspace_id"),
        member__member_id=user_id,
        member__deleted_at__isnull=True,
        member__is_active=True,
        role=ViewMember.Role.VIEWER,
    )
    return IssueView.objects.filter(Exists(members), archived_at__isnull=True).filter(
        Q(owned_by_id=user_id)
        | (allowed_guest & (Q(access=IssueView.Access.PROJECT) | Exists(grants)))
        | Exists(members.filter(role=ROLE.ADMIN.value))
    )


def eligible_view_recipients(view):
    return (
        active_project_members()
        .filter(project_id=view.project_id, workspace_id=view.workspace_id, member_id__isnull=False)
        .exclude(role=ROLE.GUEST.value, project__guest_view_all_features=False)
        .exclude(member_id=view.owned_by_id)
    )
