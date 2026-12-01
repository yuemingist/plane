# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.core.exceptions import FieldError, ValidationError as DjangoValidationError
from django.db.models import F, Q
from rest_framework.exceptions import APIException, ValidationError

from plane.db.models import Issue, IssueView, PublishedProjectView, PublishedProjectViewItem, StateGroup
from plane.utils.filters import IssueComplexFilterBackend
from plane.utils.issue_filters import issue_filters
from plane.utils.order_queryset import sanitize_order_by

MAX_SNAPSHOT_ITEMS = 1000
PUBLIC_COLUMNS = ("key", "state", "priority", "start_date", "due_date")
PUBLIC_ORDER_BY = frozenset(
    {
        "created_at",
        "updated_at",
        "sequence_id",
        "sort_order",
        "start_date",
        "target_date",
        "completed_at",
        "priority",
        "state__group",
    }
)
STATE_GROUPS = frozenset(StateGroup.values) - {StateGroup.TRIAGE}
PRIORITIES = frozenset(dict(Issue.PRIORITY_CHOICES))
PUBLIC_FILTERS = {"state_group": STATE_GROUPS, "priority": PRIORITIES}


class PublicationConflict(APIException):
    status_code = 409


def active_publications():
    # Token is valid only while its view and project are both eligible. Read from primary.
    return PublishedProjectView.objects.filter(
        view__access=IssueView.Access.PROJECT,
        view__deleted_at__isnull=True,
        view__archived_at__isnull=True,
        view__workspace__deleted_at__isnull=True,
        view__project__workspace_id=F("view__workspace_id"),
        view__project__archived_at__isnull=True,
        view__project__deleted_at__isnull=True,
    )


def revoke_view_publication(view):
    # Call with an IssueView row lock. The anchor is never reused (even on republish).
    publications = PublishedProjectView.objects.filter(view=view)
    PublishedProjectViewItem.objects.filter(publication__in=publications).delete()
    publications.delete()


def valid_filter_values(value, choices):
    if isinstance(value, str):
        values = value.split(",")
    elif isinstance(value, list):
        values = value
    else:
        return False
    return bool(values) and all(isinstance(item, str) and item in choices for item in values)


def public_rich_filters(node):
    if not isinstance(node, dict):
        return False
    for key, value in node.items():
        if key in ("and", "or"):
            if not isinstance(value, list) or not all(public_rich_filters(child) for child in value):
                return False
        elif key == "not":
            if not public_rich_filters(value):
                return False
        else:
            field, _, operator = key.partition("__")
            if operator not in ("", "exact", "in") or field not in PUBLIC_FILTERS:
                return False
            if not valid_filter_values(value, PUBLIC_FILTERS[field]):
                return False
    return True


def snapshot_metadata(view):
    display_filters = view.display_filters if isinstance(view.display_filters, dict) else {}
    properties = view.display_properties if isinstance(view.display_properties, dict) else {}
    layout = display_filters.get("layout", "list")
    group = display_filters.get("group_by")
    order = display_filters.get("order_by")
    order_by = sanitize_order_by(order if isinstance(order, str) else None, PUBLIC_ORDER_BY, "-created_at")
    # Keep all predicates for the server-side results, but only emit non-sensitive enums.
    legacy = {key: value for key, value in view.filters.items() if value not in (None, [], "")}
    filters = {
        key: value
        for key, value in legacy.items()
        if key in PUBLIC_FILTERS and valid_filter_values(value, PUBLIC_FILTERS[key])
    }
    rich_is_public = public_rich_filters(view.rich_filters)
    return {
        "name": view.name,
        "project_identifier": view.project.identifier,
        "filters": filters,
        "rich_filters": view.rich_filters if rich_is_public else {},
        "filters_redacted": len(legacy) != len(filters) or (bool(view.rich_filters) and not rich_is_public),
        "display_filters": {
            "layout": layout if layout in ("list", "spreadsheet", "kanban") else "list",
            "group_by": group if group in ("state__group", "priority") else None,
            "order_by": order_by,
            "sub_issue": display_filters.get("sub_issue") is not False,
        },
        "display_properties": {key: properties.get(key, True) is True for key in PUBLIC_COLUMNS},
    }


def create_publication(view, request, endpoint):
    if not isinstance(view.filters, dict) or not isinstance(view.rich_filters, dict):
        raise ValidationError({"code": "invalid_saved_filters", "detail": "The saved filters must be objects."})
    issues = Issue.issue_objects.filter(project_id=view.project_id, workspace_id=view.workspace_id)
    try:
        if view.filters:
            issues = issues.filter(**issue_filters(view.filters, "POST"))
        if view.rich_filters:
            issues = IssueComplexFilterBackend().filter_queryset(
                request, issues, endpoint, filter_data=view.rich_filters
            )
        metadata = snapshot_metadata(view)
        if not metadata["display_filters"]["sub_issue"]:
            issues = issues.filter(parent_id__isnull=True)
        rows = list(
            issues.order_by(metadata["display_filters"]["order_by"], "id")
            .distinct()
            .values_list("id", "name", "sequence_id", "priority", "state__group", "start_date", "target_date")[
                : MAX_SNAPSHOT_ITEMS + 1
            ]
        )
    except (DjangoValidationError, FieldError, TypeError, ValueError, OverflowError) as exc:
        raise ValidationError(
            {"code": "invalid_saved_filters", "detail": "The saved filters cannot be applied."}
        ) from exc
    if len(rows) > MAX_SNAPSHOT_ITEMS:
        raise PublicationConflict(
            {"code": "snapshot_too_large", "detail": "Narrow this view to 1,000 work items or fewer."}
        )
    publication = PublishedProjectView.objects.create(view=view, metadata=metadata, created_by_id=request.user.id)
    PublishedProjectViewItem.objects.bulk_create(
        [
            PublishedProjectViewItem(
                publication=publication,
                issue_id=issue_id,
                position=position,
                snapshot={
                    "id": str(issue_id),
                    "name": name,
                    "sequence_id": sequence_id,
                    "priority": priority if priority in PRIORITIES else "none",
                    "state_group": state_group if state_group in STATE_GROUPS else None,
                    "start_date": start.isoformat() if start else None,
                    "target_date": target.isoformat() if target else None,
                },
            )
            for position, (issue_id, name, sequence_id, priority, state_group, start, target) in enumerate(rows)
        ]
    )
    return publication


def public_snapshot_items(publication):
    # Removed, archived, draft, triage or moved work items never remain externally visible.
    return (
        PublishedProjectViewItem.objects.filter(
            publication_id__in=active_publications().filter(pk=publication.id).values("id"),
            issue__workspace_id=publication.view.workspace_id,
            issue__project_id=publication.view.project_id,
            issue__deleted_at__isnull=True,
            issue__archived_at__isnull=True,
            issue__is_draft=False,
        )
        .exclude(Q(issue__state__group=StateGroup.TRIAGE))
        .order_by("position")
    )
