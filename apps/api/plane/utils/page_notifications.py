# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from collections import defaultdict
from datetime import timedelta

from django.db.models import Exists, OuterRef, Q, Subquery
from django.utils import timezone

from plane.db.models import (
    Notification,
    Page,
    PageEventOutbox,
    PageNoticeBucket,
    PageNoticeDelivery,
    PageSubscription,
    ProjectMember,
    WorkspaceMember,
)
from plane.utils.page_access_fence import page_write_guard
from plane.utils.page_policy import accessible_page_links, accessible_pages, active_page_project_members
from plane.utils.page_versions import window_end
from plane.utils.project_issue_summary import accessible_issues, active_issue_workspace_members


EDITED = "page.edited"
COMMENTED = "page.comment_changed"
COLLABORATORS = "page.collaborator_changed"


def page_event(page, kind, actor_id, source, *, recipient=None, now=None):
    """Call in the mutation transaction; the primary outbox, not a broker send, commits with the change."""
    if page.archived_at:
        return
    now = now or timezone.now()
    PageEventOutbox.objects.get_or_create(
        page=page,
        kind=kind,
        source=str(source),
        defaults={
            "workspace_id": page.workspace_id,
            "actor_id": actor_id,
            "recipient_id": recipient,
            "occurred_at": now,
            "window_end": window_end(now, 60 if kind == COMMENTED else 300),
        },
    )


def notice_queryset(user, slug, entity=None):
    user_id = getattr(user, "id", user)
    if not user_id or not getattr(user, "is_active", True) or getattr(user, "is_bot", False):
        return Notification.objects.using("default").none()

    active_workspace = active_issue_workspace_members(user, slug=slug).filter(workspace_id=OuterRef("workspace_id"))
    visible_pages = accessible_pages(user, slug=slug).filter(pk=OuterRef("entity_identifier"))
    visible_issues = accessible_issues(user, slug=slug, include_intake=True).filter(
        pk=OuterRef("entity_identifier"),
        project_id=OuterRef("project_id"),
    )
    qs = (
        Notification.objects.using("default")
        .filter(
            workspace__slug=slug,
            workspace__deleted_at__isnull=True,
            receiver_id=user_id,
            receiver__is_active=True,
            receiver__is_bot=False,
        )
        .filter(Exists(active_workspace))
        .filter(
            (Q(entity_name="page") & Exists(visible_pages))
            | (Q(entity_name="issue") & Exists(visible_issues))
            | ~Q(entity_name__in=("page", "issue"))
        )
    )
    qs = qs.annotate(live_page_title=Subquery(visible_pages.order_by().values("name")[:1]))
    return qs.filter(entity_name=entity) if entity in ("page", "issue") else qs


def subscription_scope(user, workspace_id):
    members = (
        active_page_project_members(user).filter(workspace_id=workspace_id, role__in=(15, 20)).values("project_id")
    )
    links = accessible_page_links(user, workspace_id=workspace_id).filter(project_id__in=members)
    return links.values("page_id")


def _eligible(page, user):
    return (
        user.is_active
        and not user.is_bot
        and subscription_scope(user, page.workspace_id).filter(page_id=page.pk).exists()
    )


def deliver_group(page_id, kind, cutoff):
    """One transactional group serializes deliveries, receipt allocation and the per-hour cap."""
    page = Page.objects.filter(pk=page_id).only("workspace_id").first()
    if not page:
        PageEventOutbox.objects.filter(page_id=page_id, kind=kind, window_end=cutoff, processed_at__isnull=True).update(
            processed_at=timezone.now()
        )
        return
    with page_write_guard(page.workspace_id):
        page = Page.objects.select_for_update().get(pk=page_id)
        pending = PageEventOutbox.objects.filter(page=page, kind=kind, window_end=cutoff, processed_at__isnull=True)
        events = list(pending.order_by("occurred_at", "pk")[:100])
        if not events:
            return
        now = timezone.now()
        if page.archived_at:
            pending.update(processed_at=now)
            return
        members = list(
            PageSubscription.objects.filter(page=page, workspace_id=page.workspace_id)
            .select_related("user")
            .order_by("pk")
        )
        subs = {entry.user_id: entry for entry in members}
        recipients = {entry.user_id: entry.user for entry in members}
        direct = PageEventOutbox.objects.filter(
            pk__in=[e.pk for e in events], recipient_id__isnull=False
        ).select_related("recipient")
        recipients.update({item.recipient_id: item.recipient for item in direct})
        eligible = {uid: actor for uid, actor in recipients.items() if _eligible(page, actor)}
        # Group users who are currently authorized; only include events after their opt-in.
        seen = defaultdict(set)
        for eid, receiver in PageNoticeDelivery.objects.filter(event__in=events).values_list("event_id", "receiver_id"):
            seen[receiver].add(eid)
        for receiver_id in eligible:
            sub = subs.get(receiver_id)
            selected = [
                e
                for e in events
                if e.pk not in seen[receiver_id]
                and e.actor_id != receiver_id
                and (e.recipient_id == receiver_id or (sub and sub.created_at <= e.occurred_at))
            ]
            if not selected:
                continue
            bucket = (
                PageNoticeBucket.objects.filter(page=page, receiver_id=receiver_id, kind=kind, window_end=cutoff)
                .select_related("notification")
                .first()
            )
            if bucket is None:
                if (
                    PageNoticeBucket.objects.filter(
                        page=page,
                        receiver_id=receiver_id,
                        notification__created_at__gt=now - timedelta(hours=1),
                    ).count()
                    >= 12
                ):
                    continue
                notification = Notification.objects.create(
                    workspace_id=page.workspace_id,
                    receiver_id=receiver_id,
                    entity_name="page",
                    entity_identifier=page.pk,
                    title="",
                    sender="page",
                    message_stripped="",
                    data={"kind": kind, "count": 0},
                    triggered_by_id=None,
                )
                bucket = PageNoticeBucket.objects.create(
                    page=page, receiver_id=receiver_id, kind=kind, window_end=cutoff, notification=notification
                )
            note = bucket.notification
            note.data = {
                "kind": kind,
                "count": int(note.data.get("count", 0)) + len(selected),
                "latest_at": selected[-1].occurred_at.isoformat(),
            }
            note.save(update_fields=["data", "updated_at"])
            PageNoticeDelivery.objects.bulk_create(
                [PageNoticeDelivery(event=e, receiver_id=receiver_id) for e in selected], ignore_conflicts=True
            )
        pending.filter(pk__in=[e.pk for e in events]).update(processed_at=now)


def acl_events(operation):
    """Called after opening the workspace fence in the same T2 transaction."""
    intent = operation.intent
    kind = operation.kind
    if kind == "version_restore":
        return
    pages = Page.objects.filter(workspace_id=operation.workspace_id)
    if kind in ("page_flags", "page_delete", "wiki_move", "page_share_enable"):
        pages = pages.filter(pk=intent["page_id"])
    elif kind == "page_grant":
        pages = pages.filter(pk=intent["target_id"])
    elif kind == "collection_grant":
        pages = pages.filter(collection_id=intent["target_id"])
    elif kind == "project_flags":
        pages = pages.filter(project_pages__project_id=intent["project_id"], project_pages__deleted_at__isnull=True)
    elif kind == "project_member":
        project = ProjectMember.all_objects.filter(pk=intent["member_id"]).values_list("project_id", flat=True).first()
        pages = pages.filter(project_pages__project_id=project, project_pages__deleted_at__isnull=True)
    elif kind not in ("workspace_member", "workspace_delete"):
        return
    subs = PageSubscription.objects.filter(workspace_id=operation.workspace_id)
    if kind == "page_delete":
        subs.filter(page_id=intent["page_id"]).delete()
        return
    if kind == "workspace_delete":
        subs.delete()
        return
    affected_user = None
    if kind in ("page_grant", "collection_grant", "project_member"):
        affected_user = (
            ProjectMember.all_objects.filter(pk=intent["member_id"]).values_list("member_id", flat=True).first()
        )
    if kind == "workspace_member":
        affected_user = (
            WorkspaceMember.all_objects.filter(pk=intent["member_id"]).values_list("member_id", flat=True).first()
        )
    if kind == "workspace_member" and affected_user:
        projects = ProjectMember.all_objects.filter(
            workspace_id=operation.workspace_id, member_id=affected_user
        ).values("project_id")
        pages = pages.filter(project_pages__project_id__in=projects, project_pages__deleted_at__isnull=True).distinct()
    scoped = subs.filter(page__in=pages)
    if affected_user:
        scoped = scoped.filter(user_id=affected_user)
    for user_id in scoped.order_by().values_list("user_id", flat=True).distinct().iterator(chunk_size=100):
        allowed = subscription_scope(user_id, operation.workspace_id)
        scoped.filter(user_id=user_id).exclude(page_id__in=allowed).delete()
    if kind in (
        "page_share_enable",
        "page_grant",
        "collection_grant",
        "project_member",
        "workspace_member",
        "wiki_move",
    ):
        eligible = pages.filter(Exists(subs.filter(page_id=OuterRef("pk"))))
        for page in eligible.iterator(chunk_size=100):
            page_event(page, COLLABORATORS, operation.initiated_by_id, operation.pk)
