# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.db.models import Exists, F, OuterRef, Q, Value

from plane.db.models import (
    Page,
    PageAccessFence,
    PageCollection,
    PageCollectionMember,
    ProjectMember,
    ProjectPage,
    PageShareMember,
    WorkspaceMember,
)
from plane.db.models.project import ROLE

ROLE_EDITOR = (ROLE.ADMIN.value, ROLE.MEMBER.value)
PAGE_ROLES = (*ROLE_EDITOR, ROLE.GUEST.value)


def active_page_project_members(user, *, slug=None, project_id=None):
    members = ProjectMember.objects.using("default").filter(
        member_id=getattr(user, "id", user),
        member__is_active=True,
        is_active=True,
        role__in=PAGE_ROLES,
        project__workspace_id=F("workspace_id"),
        project__archived_at__isnull=True,
        project__deleted_at__isnull=True,
        workspace__deleted_at__isnull=True,
    )
    # Migrated workspaces require both memberships; keep historical CE memberships in untouched workspaces compatible.
    ws_member = WorkspaceMember.objects.filter(
        member_id=getattr(user, "id", user), workspace_id=OuterRef("workspace_id"), is_active=True
    )
    enabled = PageAccessFence.objects.filter(workspace_id=OuterRef("workspace_id"), protocol_enabled=True)
    members = members.filter(
        ~Exists(enabled)
        | (Exists(ws_member) & (Q(role=ROLE.GUEST.value) | Exists(ws_member.exclude(role=ROLE.GUEST.value))))
    )
    if slug is not None:
        members = members.filter(workspace__slug=slug)
    if project_id is not None:
        members = members.filter(project_id=project_id)
    return members


def page_links(*, slug=None, workspace_id=None, project_id=None):
    """Valid active links, including the canonical Wiki placement when one exists."""
    links = ProjectPage.objects.using("default").filter(
        page__deleted_at__isnull=True,
        page__workspace_id=F("workspace_id"),
        project__workspace_id=F("workspace_id"),
        project__archived_at__isnull=True,
        project__deleted_at__isnull=True,
        workspace__deleted_at__isnull=True,
    )
    if slug is not None:
        links = links.filter(workspace__slug=slug)
    if workspace_id is not None:
        links = links.filter(workspace_id=workspace_id)
    if project_id is not None:
        links = links.filter(project_id=project_id)
    pending = PageAccessFence.objects.filter(workspace_id=OuterRef("workspace_id"), pending_operation__isnull=False)
    wiki_enabled = PageAccessFence.objects.filter(workspace_id=OuterRef("workspace_id"), restricted_enabled=True)
    conflicting_link = ProjectPage.objects.filter(page_id=OuterRef("page_id")).exclude(pk=OuterRef("pk"))
    links = links.filter(~Exists(pending)).filter(
        Q(page__collection_id__isnull=True)
        | (
            Q(
                page__collection__project_id=F("project_id"),
                page__collection__workspace_id=F("workspace_id"),
                page__collection__deleted_at__isnull=True,
                page__is_global=False,
                page__position__isnull=False,
            )
            & (
                Q(page__collection__visibility=PageCollection.PROJECT)
                | (Q(page__collection__visibility=PageCollection.RESTRICTED) & Exists(wiki_enabled))
            )
            & ~Exists(conflicting_link)
        )
    )
    return links.filter(
        Q(page__sharing_mode="inherit")
        | (
            Q(
                page__sharing_mode="members",
                page__collection__isnull=True,
                page__is_global=False,
                page__parent__isnull=True,
                page__access=Page.PUBLIC_ACCESS,
            )
            & Exists(wiki_enabled)
            & ~Exists(conflicting_link)
        )
    )


def accessible_page_links(user, *, intent="view", effective_guest=False, **scope):
    """One SQL policy for page lists, individual reads, collaboration and assets."""
    links = page_links(**scope)
    user_id = getattr(user, "id", user)
    members = active_page_project_members(user).filter(
        project_id=OuterRef("project_id"), workspace_id=OuterRef("workspace_id")
    )
    # Asset callers already resolved the active workspace membership. Cap stale
    # project roles without changing page ACLs or granting Guest an admin bypass.
    members = members.alias(effective_role=Value(ROLE.GUEST.value) if effective_guest else F("role"))
    admin = Exists(members.filter(effective_role=ROLE.ADMIN.value))
    owner = Q(page__owned_by_id=user_id)
    links = links.filter(owner | Q(page__access=Page.PUBLIC_ACCESS))
    grant_common = {
        "project_member__member_id": user_id,
        "project_member__project_id": OuterRef("project_id"),
        "project_member__workspace_id": OuterRef("workspace_id"),
        "project_member__is_active": True,
        "project_member__deleted_at__isnull": True,
    }
    collection_grant = PageCollectionMember.objects.filter(
        collection_id=OuterRef("page__collection_id"), **grant_common
    )
    share_grant = PageShareMember.objects.filter(page_id=OuterRef("page_id"), **grant_common)
    links = links.filter(
        Q(page__collection_id__isnull=True)
        | Q(page__collection__visibility=PageCollection.PROJECT)
        | admin
        | Exists(collection_grant.filter(role__in=("editor", "viewer")))
    ).filter(
        Q(page__sharing_mode="inherit") | owner | admin | Exists(share_grant.filter(role__in=("editor", "viewer")))
    )
    if intent == "view":
        can_view_others = members.filter(Q(effective_role__in=ROLE_EDITOR) | Q(project__guest_view_all_features=True))
        return links.filter((owner & Exists(members)) | Exists(can_view_others))
    if intent in ("edit", "delete"):
        other_roles = ROLE_EDITOR if intent == "edit" else (ROLE.ADMIN.value,)
        links = links.filter(
            Q(page__collection_id__isnull=True)
            | Q(page__collection__visibility=PageCollection.PROJECT)
            | admin
            | Exists(collection_grant.filter(role="editor"))
        ).filter(Q(page__sharing_mode="inherit") | owner | admin | Exists(share_grant.filter(role="editor")))
        return links.filter(
            Exists(members.filter(effective_role__in=other_roles))
            | (owner & Exists(members.filter(effective_role__in=ROLE_EDITOR)))
            | (owner & Q(page__collection_id__isnull=True, page__sharing_mode="inherit") & Exists(members))
        )
    raise ValueError("Unknown page access intent")


def accessible_pages(user, *, queryset=None, intent="view", **scope):
    if queryset is None:
        queryset = Page.objects.all()
    links = accessible_page_links(user, intent=intent, **scope).filter(page_id=OuterRef("pk"))
    return queryset.using("default").filter(Exists(links))
