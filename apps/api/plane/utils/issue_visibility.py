# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.db.models import Q

from plane.app.permissions import ROLE
from plane.db.models import Issue


def visible_issue_q(user):
    """Issue filter for work items `user` may view, across projects: every
    issue in a project where they are an active member above GUEST or a GUEST
    with `guest_view_all_features`, otherwise only the issues they created."""
    return (
        Q(
            project__project_projectmember__member=user,
            project__project_projectmember__is_active=True,
            project__project_projectmember__role__gt=ROLE.GUEST.value,
        )
        | Q(
            project__project_projectmember__member=user,
            project__project_projectmember__is_active=True,
            project__project_projectmember__role=ROLE.GUEST.value,
            project__guest_view_all_features=True,
        )
        | Q(
            project__project_projectmember__member=user,
            project__project_projectmember__is_active=True,
            project__project_projectmember__role=ROLE.GUEST.value,
            project__guest_view_all_features=False,
            created_by=user,
        )
    )


def lock_visible_relation_items(user, slug, issue_ids):
    # Lock the candidate rows before resolving their current project permissions.
    # A relation may originate in a third project not locked by transfer.
    candidates = Issue.issue_objects.filter(workspace__slug=slug, pk__in=issue_ids)
    locked_ids = list(candidates.select_for_update(of=("self",)).order_by("id").values_list("id", flat=True))
    return list(
        candidates.filter(pk__in=locked_ids).filter(visible_issue_q(user)).distinct().values_list("id", flat=True)
    )
