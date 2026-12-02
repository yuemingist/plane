# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from collections import Counter, defaultdict

from django.db.models import Case, Count, Exists, F, OuterRef, Sum, When
from django.utils import timezone
from rest_framework.response import Response

from plane.app.views.base import BaseAPIView
from plane.db.models import IssueProperty, IssuePropertyType, IssuePropertyValue, IssueTypeIssueProperty
from plane.utils.reporting import (
    AXES,
    GROUPS,
    ISSUE_FIELDS,
    ISSUE_LISTS,
    PAGE_FIELDS,
    PRIORITIES,
    Keyset,
    ReportErrorsMixin,
    apply_issue_filters,
    axis_condition,
    choice,
    identifier,
    invalid,
    issue_base,
    issue_filters,
    limit_reporting,
    params_object,
    projects_for,
    query_budget,
    time_bounds,
    time_log_scope,
    with_issue_dimensions,
    workspace_membership,
)
from plane.utils.reporting_groups import bucket_resolver, grouped_rows, issue_page


def dropdown_breakdown(issues, projects):
    definitions = {}
    properties = IssueProperty.objects.filter(
        project_id__in=projects,
        workspace_id=F("project__workspace_id"),
        project__is_issue_type_enabled=True,
        property_type=IssuePropertyType.OPTION,
        is_active=True,
    ).order_by("name", "id")
    for prop in properties.values("id", "name", "settings"):
        options = {
            str(option["id"]): option["name"]
            for option in (prop["settings"] or {}).get("options", [])
            if isinstance(option, dict) and option.get("id") is not None and option.get("name")
        }
        if options:
            definitions[prop["id"]] = (prop["name"], options)
    if not definitions:
        return []

    binding = IssueTypeIssueProperty.objects.filter(
        issue_type_id=OuterRef("issue__type_id"),
        issue_property_id=OuterRef("issue_property_id"),
        issue_type__workspace_id=OuterRef("issue__workspace_id"),
        issue_type__deleted_at__isnull=True,
    )
    option_counts = (
        IssuePropertyValue.objects.filter(
            issue_id__in=issues.values("pk"),
            issue_property_id__in=definitions,
            issue_property__project_id=F("issue__project_id"),
            issue_property__workspace_id=F("issue__workspace_id"),
        )
        .filter(Exists(binding))
        .order_by()
        .values("issue_property_id", "value")
        .annotate(count=Count("id"))
    )
    counts_by_property = defaultdict(Counter)
    # Aggregate equal JSON values in SQL first. Expand a multi-select only here,
    # checking each known option once per issue (duplicate array values are possible).
    for row in option_counts.iterator(chunk_size=500):
        prop_id, value = row["issue_property_id"], row["value"]
        known = definitions[prop_id][1]
        selected = value if isinstance(value, list) else [value]
        for option_id in {str(option) for option in selected if type(option) in (str, int)} & known.keys():
            counts_by_property[prop_id][option_id] += row["count"]

    return [
        {
            "property_id": prop_id,
            "property_name": name,
            "options": [
                {"option_name": option, "count": counts_by_property[prop_id][key]} for key, option in options.items()
            ],
        }
        for prop_id, (name, options) in definitions.items()
    ]


class M2ReportSummary(BaseAPIView):
    def get(self, request, slug):
        member = workspace_membership(request.user, slug)
        params = params_object(request.query_params, ISSUE_FIELDS | {"project_id"})
        filters = issue_filters(params, legacy=True)
        projects = projects_for(member, filters.get("project_ids"), legacy=bool(params.get("project_id")))
        with query_budget():
            return self.summary(member, projects.values("pk"), filters)

    def summary(self, member, project_ids, filters):
        scoped_issues = apply_issue_filters(
            with_issue_dimensions(issue_base(member.workspace_id, project_ids)), filters
        )
        issues = scoped_issues.filter(**time_bounds(filters, "created_at", timezone.get_current_timezone()))
        log_type = {"issue__type__deleted_at__isnull": True, "issue__type__workspace_id": member.workspace_id}
        timelogs = time_log_scope(member.workspace_id, scoped_issues).filter(**time_bounds(filters, "date"))

        return Response(
            {
                "issues_by_type": [
                    {"type_id": pk, "type_name": name, "count": count}
                    for pk, name, count in issues.values_list("scoped_type", "scoped_type_name")
                    .annotate(count=Count("pk"))
                    .order_by("scoped_type_name", "scoped_type")
                ],
                "issues_by_state_group": list(
                    issues.values(group=F("scoped_group")).annotate(count=Count("pk")).order_by("group")
                ),
                "property_breakdown": dropdown_breakdown(issues, project_ids),
                "timelog_by_type": list(
                    timelogs.values(
                        type_id=Case(When(**log_type, then=F("issue__type_id"))),
                        type_name=Case(When(**log_type, then=F("issue__type__name"))),
                    )
                    .annotate(total_minutes=Sum("duration_minutes"))
                    .order_by("type_name", "type_id")
                ),
                "timelog_by_day": list(
                    timelogs.values("date").annotate(total_minutes=Sum("duration_minutes")).order_by("date")
                ),
            }
        )


def axes_for(params, drill=False):
    axes = [choice(params.get("group_by"), AXES, "group_by")]
    if "group_by2" in params:
        axes.append(choice(params["group_by2"], AXES, "group_by2"))
    if len(set(axes)) != len(axes):
        invalid("group_by2", "The second axis must differ from the first.")
    if drill and ("bucket2" in params) != (len(axes) == 2):
        invalid("bucket2", "The second axis and bucket must be specified together.")
    return axes


class M2ReportDetails(ReportErrorsMixin, BaseAPIView):
    drill = False

    def get(self, request, slug):
        member = workspace_membership(request.user, slug)
        axes_fields = {"group_by", "group_by2"} | ({"bucket", "bucket2"} if self.drill else set())
        params = params_object(request.query_params, ISSUE_FIELDS | PAGE_FIELDS | axes_fields)
        axes = axes_for(params, self.drill)
        filters = issue_filters(params)
        page = Keyset(
            params,
            [
                request.path,
                member.member_id,
                member.workspace_id,
                request.user.user_timezone,
                filters,
                {key: params[key] for key in sorted(axes_fields) if key in params},
            ],
        )
        limit_reporting(member)
        with query_budget():
            projects = projects_for(member, filters.get("project_ids"))
            issues = apply_issue_filters(
                with_issue_dimensions(issue_base(member.workspace_id, projects.values("pk"))), filters
            )
            issues = issues.filter(**time_bounds(filters, "created_at", timezone.get_current_timezone()))
            if self.drill:
                selected = {axis: filters.get(key) for key, axis in ISSUE_LISTS.items()}
                for axis, field in zip(axes, ("bucket", "bucket2")):
                    value = params.get(field)
                    if value == "__none__":
                        value = None
                    elif axis in ("priority", "state_group"):
                        value = choice(value, PRIORITIES if axis == "priority" else GROUPS, field)
                    else:
                        value = identifier(value, field)
                    if selected.get(axis) and value not in selected[axis]:
                        return Response({"results": [], "next_cursor": None})
                    issues = issues.filter(axis_condition(axis, None if value is None else [value]))
                return Response(issue_page(issues, page))
            total, rows = grouped_rows(issues, axes, filters, limit=page.size + 1, after=page.after)
            buckets = [
                bucket_resolver(member, axis, (row[col] for row in rows[: page.size]))
                for col, axis in enumerate(axes, start=1)
            ]

            def render(row):
                payload = {"count": row[0], "bucket": buckets[0](row[1])}
                if len(axes) == 2:
                    payload["bucket2"] = buckets[1](row[2])
                return payload

            return Response(
                page.result(rows, lambda row: row, render)
                | {
                    "group_by": axes[0],
                    "group_by2": axes[1] if len(axes) == 2 else None,
                    "total_count": total,
                }
            )
