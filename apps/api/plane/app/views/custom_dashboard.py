# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

import io
from uuid import uuid4

from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import ParseError, PermissionDenied
from rest_framework.parsers import JSONParser
from rest_framework.response import Response

from plane.app.views.base import BaseAPIView
from plane.db.models import (
    CustomDashboard,
    DashboardProject,
    DashboardShare,
    DashboardVisibility,
    DashboardWidget,
    Workspace,
)
from plane.utils.dashboard_access import (
    board_missing,
    locked_share_recipients,
    my_access,
    source_ids,
    visible_board,
    visible_boards,
    with_cards,
)
from plane.utils.dashboard_config import (
    BOARD_FIELDS,
    MAX_BOARDS,
    MAX_WIDGETS,
    assert_filter_sources,
    board_input,
    grid_items,
    pack_grid,
    share_input,
    text_value,
    widget_input,
)
from plane.utils.dashboard_data import widget_data
from plane.utils.reporting import (
    PAGE_FIELDS,
    Keyset,
    ReportError,
    ReportErrorsMixin,
    choice,
    limit_reporting,
    params_object,
    projects_for,
    query_budget,
    workspace_membership,
)


class DashboardJSONParser(JSONParser):
    def parse(self, stream, media_type=None, parser_context=None):
        size = 32 * 1024
        payload = stream.read(size + 1)
        if len(payload) > size:
            raise ParseError("Dashboard request exceeds 32 KiB.")
        try:
            return super().parse(io.BytesIO(payload), media_type, parser_context)
        except RecursionError as exc:
            raise ParseError("Dashboard request is nested too deeply.") from exc


class DashboardAPIView(ReportErrorsMixin, BaseAPIView):
    parser_classes = [DashboardJSONParser]

    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        response["Cache-Control"] = "private, no-store"
        return response


def etag_response(board, data=None, *, status=200):
    return Response(data, status=status, headers={"ETag": f'"{board.revision}"'})


def _card(board, member):
    owner = board.owner_membership
    return {
        "id": board.pk,
        "name": board.name,
        "description": board.description,
        "visibility": board.visibility,
        "owner_id": owner.member_id if owner and owner.workspace_id == board.workspace_id else None,
        "project_ids": source_ids(board),
        "my_access": my_access(board, member),
        "revision": board.revision,
        "created_at": board.created_at,
        "updated_at": board.updated_at,
    }


def _widget_payload(widget):
    return {
        "id": widget.pk,
        "type": widget.type,
        "title": widget.title,
        "config": widget.config,
        "filters": widget.filters,
    }


def _detail(board, member):
    widgets = {str(widget.pk): _widget_payload(widget) for widget in DashboardWidget.objects.filter(dashboard=board)}
    ordered = [widgets[row["widget_id"]] for row in board.layout["items"] if row["widget_id"] in widgets]
    return _card(board, member) | {"filters": board.filters, "layout": board.layout, "widgets": ordered}


def _require(board, member, roles):
    if my_access(board, member) not in roles:
        raise PermissionDenied("You cannot modify or administer this dashboard.")


def _require_match(request, board):
    value = request.headers.get("If-Match")
    if value is None:
        raise ReportError(428, "revision_required", "Provide the dashboard revision in If-Match.")
    if value != f'"{board.revision}"':
        raise ReportError(409, "revision_conflict", "The dashboard changed; reload and retry.")


def _mutate(board, member, **updates):
    for field, value in updates.items():
        setattr(board, field, value)
    board.revision += 1
    board.updated_by_id = member.member_id
    board.save(update_fields=[*updates, "revision", "updated_by", "updated_at"], disable_auto_set_user=True)


def _remove(queryset, member):
    now = timezone.now()
    queryset.update(deleted_at=now, updated_at=now, updated_by_id=member.member_id)


def _widget(board, widget_id):
    found = DashboardWidget.objects.filter(dashboard=board, pk=widget_id).first()
    if found is None:
        raise board_missing()
    return found


def _lock_board(request, slug, board_id, *, delete=False):
    member = workspace_membership(request.user, slug)
    locked = CustomDashboard.objects.filter(workspace_id=member.workspace_id, pk=board_id).select_for_update().first()
    if locked is None:
        raise board_missing()
    # Re-read the actor after waiting on a contended dashboard write lock.
    member = workspace_membership(request.user, slug)
    # Owner deletion is the only operation not requiring current access to
    # every source. It returns no configuration, data, or project metadata.
    if delete and locked.owner_membership_id == member.pk:
        return member, locked
    return member, visible_board(member, board_id)


def _recheck(request, slug, board):
    try:
        member = workspace_membership(request.user, slug)
    except PermissionDenied as exc:
        raise board_missing() from exc
    current = (
        visible_boards(member).filter(pk=board.pk).values("revision", "granted_role", "owner_membership_id").first()
    )
    if current is None:
        raise board_missing()
    if current["revision"] != board.revision:
        raise ReportError(409, "revision_conflict", "The dashboard changed; reload and retry.")
    return current


def _allocate_board(member):
    # Serialize count+create across the workspace, including clones.
    Workspace.objects.select_for_update().only("pk").get(pk=member.workspace_id)
    if CustomDashboard.objects.filter(owner_membership=member, workspace_id=member.workspace_id).count() >= MAX_BOARDS:
        raise ReportError(409, "resource_limit", "Dashboard limit reached.")


def _add_sources(board, member, ids):
    DashboardProject.objects.bulk_create(
        [
            DashboardProject(dashboard=board, project_id=pid, position=index, created_by_id=member.member_id)
            for index, pid in enumerate(ids)
        ]
    )


def _create_board(member, params, sources):
    board = CustomDashboard(
        workspace_id=member.workspace_id, owner_membership=member, created_by_id=member.member_id, **params
    )
    board.save(disable_auto_set_user=True)
    _add_sources(board, member, sources)
    return board


def _share_payload(board, member):
    shares = DashboardShare.objects.filter(dashboard=board, workspace_membership__workspace_id=member.workspace_id)
    return {
        "shares": [
            {"user_id": user, "role": role}
            for user, role in shares.order_by("workspace_membership__member_id").values_list(
                "workspace_membership__member_id", "role"
            )
        ],
        "revision": board.revision,
    }


class DashboardCollection(DashboardAPIView):
    def get(self, request, slug):
        member = workspace_membership(request.user, slug)
        params = params_object(request.query_params, PAGE_FIELDS | {"scope", "q"})
        scope = choice(params.get("scope", "all"), ("all", "workspace", "private", "shared"), "scope")
        query = text_value(params["q"], "q", 80) if "q" in params else None
        page = Keyset(params, [request.path, member.member_id, member.workspace_id, scope, query])
        with query_budget():
            boards = visible_boards(member)
            if scope == "workspace":
                boards = boards.filter(visibility=DashboardVisibility.WORKSPACE)
            elif scope == "private":
                boards = boards.filter(visibility=DashboardVisibility.PRIVATE, owner_membership_id=member.pk)
            elif scope == "shared":
                boards = boards.filter(granted_role__isnull=False).exclude(owner_membership_id=member.pk)
            if query is not None:
                boards = boards.filter(name__icontains=query)
            boards = with_cards(boards).defer("filters", "layout")
            return Response(
                page.queryset(
                    boards,
                    [("updated_at", True), ("id", True)],
                    lambda board: (board.updated_at, board.pk),
                    lambda board: _card(board, member),
                )
            )

    @transaction.atomic
    def post(self, request, slug):
        member = workspace_membership(request.user, slug)
        params_object(request.query_params, set())
        params = board_input(request.data)
        projects = params.pop("project_ids")
        _allocate_board(member)
        projects_for(member, projects)
        assert_filter_sources(params.get("filters", {}), projects)
        board = _create_board(member, params, projects)
        board = visible_board(member, board.pk)
        return etag_response(board, _detail(board, member), status=201)


class DashboardDetail(DashboardAPIView):
    def get(self, request, slug, dashboard_id):
        member = workspace_membership(request.user, slug)
        board = visible_board(member, dashboard_id)
        params_object(request.query_params, set())
        detail = _detail(board, member)
        current = _recheck(request, slug, board)
        detail["my_access"] = (
            "owner" if current["owner_membership_id"] == member.pk else current["granted_role"] or "viewer"
        )
        return etag_response(board, detail)

    @transaction.atomic
    def patch(self, request, slug, dashboard_id):
        member, board = _lock_board(request, slug, dashboard_id)
        _require(board, member, {"owner", "editor"})
        _require_match(request, board)
        params_object(request.query_params, set())
        raw = params_object(request.data, BOARD_FIELDS)
        if raw.keys() & {"project_ids", "visibility"}:
            _require(board, member, {"owner"})
        changes = board_input(raw, partial=True)
        new_sources = changes.pop("project_ids", None)
        projects = new_sources if new_sources is not None else source_ids(board)
        assert_filter_sources(changes.get("filters", board.filters), projects)
        if new_sources is not None:
            projects_for(member, new_sources)
            for filters in DashboardWidget.objects.filter(dashboard=board).values_list("filters", flat=True):
                assert_filter_sources(filters, new_sources)
            if new_sources != source_ids(board):
                _remove(DashboardProject.objects.filter(dashboard=board), member)
                _add_sources(board, member, new_sources)
        _mutate(board, member, **changes)
        board = visible_board(member, board.pk)
        return etag_response(board, _detail(board, member))

    @transaction.atomic
    def delete(self, request, slug, dashboard_id):
        member, board = _lock_board(request, slug, dashboard_id, delete=True)
        _require(board, member, {"owner"})
        _require_match(request, board)
        params_object(request.query_params, set())
        for model in (DashboardProject, DashboardWidget, DashboardShare):
            _remove(model.objects.filter(dashboard=board), member)
        _mutate(board, member, deleted_at=timezone.now())
        return etag_response(board, status=204)


class DashboardClone(DashboardAPIView):
    @transaction.atomic
    def post(self, request, slug, dashboard_id):
        member, board = _lock_board(request, slug, dashboard_id)
        _require(board, member, {"owner"})
        params_object(request.query_params, set())
        data = params_object(request.data, {"name"})
        name = text_value(data["name"], "name", 120) if "name" in data else f"{board.name[:113]} (copy)"
        _allocate_board(member)
        ids = {}
        widgets = []
        for widget in DashboardWidget.objects.filter(dashboard=board):
            new_id = uuid4()
            ids[str(widget.pk)] = str(new_id)
            widgets.append(
                DashboardWidget(
                    pk=new_id,
                    type=widget.type,
                    title=widget.title,
                    config=widget.config,
                    filters=widget.filters,
                    created_by_id=member.member_id,
                )
            )
        layout = pack_grid(row | {"widget_id": ids[row["widget_id"]]} for row in board.layout["items"])
        copy = _create_board(
            member,
            {"name": name, "description": board.description, "filters": board.filters, "layout": layout},
            source_ids(board),
        )
        for widget in widgets:
            widget.dashboard_id = copy.pk
        DashboardWidget.objects.bulk_create(widgets)
        copy = visible_board(member, copy.pk)
        return etag_response(copy, _detail(copy, member), status=201)


class DashboardLayout(DashboardAPIView):
    @transaction.atomic
    def put(self, request, slug, dashboard_id):
        member, board = _lock_board(request, slug, dashboard_id)
        _require(board, member, {"owner", "editor"})
        _require_match(request, board)
        params_object(request.query_params, set())
        ids = [str(pk) for pk in DashboardWidget.objects.filter(dashboard=board).values_list("pk", flat=True)]
        layout = pack_grid(grid_items(request.data, ids))
        _mutate(board, member, layout=layout)
        return etag_response(board, {"layout": layout, "revision": board.revision})


class DashboardShares(DashboardAPIView):
    def get(self, request, slug, dashboard_id):
        member = workspace_membership(request.user, slug)
        board = visible_board(member, dashboard_id)
        _require(board, member, {"owner"})
        params_object(request.query_params, set())
        payload = _share_payload(board, member)
        _recheck(request, slug, board)
        return etag_response(board, payload)

    @transaction.atomic
    def put(self, request, slug, dashboard_id):
        member, board = _lock_board(request, slug, dashboard_id)
        _require(board, member, {"owner"})
        _require_match(request, board)
        params_object(request.query_params, set())
        shares = share_input(request.data)
        recipients = locked_share_recipients(member, shares, source_ids(board))
        _remove(DashboardShare.objects.filter(dashboard=board), member)
        DashboardShare.objects.bulk_create(
            [
                DashboardShare(
                    dashboard=board,
                    workspace_membership=target,
                    role=shares[str(target.member_id)],
                    created_by_id=member.member_id,
                )
                for target in recipients
            ]
        )
        _mutate(board, member)
        return etag_response(board, _share_payload(board, member))


class DashboardWidgetCollection(DashboardAPIView):
    @transaction.atomic
    def post(self, request, slug, dashboard_id):
        member, board = _lock_board(request, slug, dashboard_id)
        _require(board, member, {"owner", "editor"})
        _require_match(request, board)
        params_object(request.query_params, set())
        if DashboardWidget.objects.filter(dashboard=board).count() >= MAX_WIDGETS:
            raise ReportError(409, "resource_limit", "Widget limit reached.")
        params = widget_input(request.data)
        assert_filter_sources(params.get("filters", {}), source_ids(board))
        widget = DashboardWidget(dashboard=board, created_by_id=member.member_id, **params)
        widget.save(disable_auto_set_user=True)
        layout = pack_grid([*board.layout["items"], {"widget_id": str(widget.pk), "col_span": 6, "row_span": 1}])
        _mutate(board, member, layout=layout)
        return etag_response(
            board, {"widget": _widget_payload(widget), "layout": layout, "revision": board.revision}, status=201
        )


class DashboardWidgetDetail(DashboardAPIView):
    @transaction.atomic
    def patch(self, request, slug, dashboard_id, widget_id):
        member, board = _lock_board(request, slug, dashboard_id)
        widget = _widget(board, widget_id)
        _require(board, member, {"owner", "editor"})
        _require_match(request, board)
        params_object(request.query_params, set())
        changes = widget_input(request.data, existing_type=widget.type)
        assert_filter_sources(changes.get("filters", widget.filters), source_ids(board))
        for field, value in changes.items():
            setattr(widget, field, value)
        widget.updated_by_id = member.member_id
        widget.save(update_fields=[*changes, "updated_by", "updated_at"], disable_auto_set_user=True)
        _mutate(board, member)
        return etag_response(board, {"widget": _widget_payload(widget), "revision": board.revision})

    @transaction.atomic
    def delete(self, request, slug, dashboard_id, widget_id):
        member, board = _lock_board(request, slug, dashboard_id)
        widget = _widget(board, widget_id)
        _require(board, member, {"owner", "editor"})
        _require_match(request, board)
        params_object(request.query_params, set())
        _remove(DashboardWidget.objects.filter(pk=widget.pk, dashboard=board), member)
        _mutate(
            board, member, layout=pack_grid(row for row in board.layout["items"] if row["widget_id"] != str(widget.pk))
        )
        return etag_response(board, status=204)


class DashboardWidgetData(DashboardAPIView):
    def post(self, request, slug, dashboard_id, widget_id):
        member = workspace_membership(request.user, slug)
        with query_budget():
            board = visible_board(member, dashboard_id)
            widget = _widget(board, widget_id)
            params_object(request.query_params, set())
            limit_reporting(member)
            data = widget_data(request, member, board, widget, source_ids(board))
            _recheck(request, slug, board)
        return etag_response(
            board, {"widget_id": widget.pk, "type": widget.type, "revision": board.revision, "data": data}
        )
