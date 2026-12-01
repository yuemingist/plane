# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.db.models import Exists, F, OuterRef, Q

from plane.db.models import Page, PageCollection, ProjectMember, ProjectPage
from plane.db.models.project import ROLE

ROLE_EDITOR = (ROLE.ADMIN.value, ROLE.MEMBER.value)
PAGE_ROLES = (*ROLE_EDITOR, ROLE.GUEST.value)


def active_page_project_members(user, *, slug=None, project_id=None):
    members = ProjectMember.objects.filter(
        member_id=getattr(user, "id", user),
        is_active=True,
        role__in=PAGE_ROLES,
        project__workspace_id=F("workspace_id"),
        project__archived_at__isnull=True,
        project__deleted_at__isnull=True,
        workspace__deleted_at__isnull=True,
    )
    if slug is not None:
        members = members.filter(workspace__slug=slug)
    if project_id is not None:
        members = members.filter(project_id=project_id)
    return members


def page_links(*, slug=None, workspace_id=None, project_id=None):
    """Valid active links, including the canonical Wiki placement when one exists."""
    links = ProjectPage.objects.filter(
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
    conflicting_link = ProjectPage.objects.filter(page_id=OuterRef("page_id")).exclude(pk=OuterRef("pk"))
    return links.filter(
        Q(page__collection_id__isnull=True)
        | (
            Q(
                page__collection__project_id=F("project_id"),
                page__collection__workspace_id=F("workspace_id"),
                page__collection__deleted_at__isnull=True,
                page__collection__visibility=PageCollection.PROJECT,
                page__is_global=False,
                page__position__isnull=False,
            )
            & ~Exists(conflicting_link)
        )
    )


def accessible_page_links(user, *, intent="view", **scope):
    """Page ACL shared by lists, individual reads, collaboration and associated assets."""
    links = page_links(**scope)
    members = active_page_project_members(user).filter(
        project_id=OuterRef("project_id"), workspace_id=OuterRef("workspace_id")
    )
    owner = Q(page__owned_by_id=getattr(user, "id", user))
    links = links.filter(owner | Q(page__access=Page.PUBLIC_ACCESS))
    if intent == "view":
        can_view_others = members.filter(Q(role__in=ROLE_EDITOR) | Q(project__guest_view_all_features=True))
        return links.filter((owner & Exists(members)) | Exists(can_view_others))
    if intent in ("edit", "delete"):
        other_roles = ROLE_EDITOR if intent == "edit" else (ROLE.ADMIN.value,)
        # Existing Pages let their owner act (including legacy guest owners).
        # A Wiki Guest is read-only even on their own pages.
        return links.filter(
            Exists(members.filter(role__in=other_roles))
            | (owner & Exists(members.filter(role__in=ROLE_EDITOR)))
            | (owner & Q(page__collection_id__isnull=True) & Exists(members))
        )
    raise ValueError("Unknown page access intent")


def accessible_pages(user, *, queryset=None, intent="view", **scope):
    if queryset is None:
        queryset = Page.objects.all()
    links = accessible_page_links(user, intent=intent, **scope).filter(page_id=OuterRef("pk"))
    return queryset.filter(Exists(links))
