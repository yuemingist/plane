# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

# Django imports
from django.core.exceptions import ValidationError as DjangoValidationError
from django.db import IntegrityError, transaction
from django.db.models import (
    BooleanField,
    Case,
    CharField,
    Exists,
    F,
    Func,
    IntegerField,
    OuterRef,
    Q,
    Subquery,
    Value,
    When,
)
from django.db.models.functions import Cast, Coalesce, Concat
from django.utils import timezone

# Third party imports
from django.shortcuts import get_object_or_404
from rest_framework import status
from rest_framework.response import Response

from plane.app.serializers import (
    NotificationInboxPreferenceSerializer,
    NotificationSerializer,
    UserNotificationPreferenceSerializer,
)
from plane.app.serializers.notification import merge_inbox_filters
from plane.db.models import (
    Issue,
    IssueAssignee,
    IssueSubscriber,
    Notification,
    NotificationInboxPreference,
    PageSubscription,
    SearchProjectionEntityType,
    SearchTextProjection,
    UserNotificationPreference,
    Workspace,
    WorkspaceMember,
)
from plane.db.models.notification import INBOX_ALLOWED_ORDER_BY, default_inbox_filters
from plane.db.models.search_projection import SEARCH_PROJECTION_VERSION
from plane.utils.paginator import BasePaginator
from plane.utils.page_notifications import notice_queryset
from plane.utils.project_issue_summary import accessible_issues
from plane.app.permissions import allow_permission, ROLE

# Module imports
from ..base import BaseAPIView, BaseViewSet


PAGE_EVENT_SEARCH_KINDS = {
    "page.edited": ("page", "edited", "edit", "页面", "编辑"),
    "page.comment_changed": ("page", "comment", "commented", "页面", "评论"),
    "page.collaborator_changed": ("page", "collaborator", "shared", "access", "页面", "协作", "协作者", "共享"),
    "page.access_granted": ("page", "access", "granted", "页面", "访问", "授权"),
}

ISSUE_SENDER_SEARCH_KINDS = {
    "assigned": ("assigned", "指派", "分配"),
    "created": ("created", "创建"),
    "subscribed": ("subscribed", "订阅"),
    "mentioned": ("mentioned", "提及"),
    "overdue": ("overdue", "逾期"),
    "due_today": ("due_today", "今日截止"),
    "due_soon": ("due_soon", "即将截止"),
    "comment": ("comment", "评论"),
}


def _pg_html_sha256(field_name):
    """PostgreSQL expression matching plane.utils.search_projection.compute_html_sha256."""
    return Func(
        Func(
            Func(Coalesce(F(field_name), Value("")), Value("UTF8"), function="convert_to"),
            function="sha256",
        ),
        Value("hex"),
        function="encode",
        output_field=CharField(),
    )


def _apply_notification_type_filter(queryset, user, slug, type_param, *, legacy_watching=False):
    """Apply assigned/created/subscribed notification filters scoped by workspace."""
    types = [item.strip() for item in str(type_param or "all").split(",") if item.strip()]
    if not types or "all" in types:
        return queryset

    q_filters = Q()
    has_supported_type = False

    if "subscribed" in types or (legacy_watching and "watching" in types):
        has_supported_type = True
        if legacy_watching and "watching" in types and "subscribed" not in types:
            issue_ids = IssueSubscriber.objects.filter(workspace__slug=slug, subscriber_id=user.id).values_list(
                "issue_id", flat=True
            )
        else:
            issue_ids = (
                IssueSubscriber.objects.filter(workspace__slug=slug, subscriber_id=user.id)
                .annotate(created=Exists(Issue.objects.filter(created_by=user, pk=OuterRef("issue_id"))))
                .annotate(assigned=Exists(IssueAssignee.objects.filter(pk=OuterRef("issue_id"), assignee=user)))
                .filter(created=False, assigned=False)
                .values_list("issue_id", flat=True)
            )
        pages = PageSubscription.objects.filter(workspace__slug=slug, user=user).values("page_id")
        q_filters |= Q(entity_name="issue", entity_identifier__in=issue_ids) | Q(
            entity_name="page", entity_identifier__in=pages
        )

    if "assigned" in types:
        has_supported_type = True
        issue_ids = IssueAssignee.objects.filter(workspace__slug=slug, assignee_id=user.id).values_list(
            "issue_id", flat=True
        )
        q_filters |= Q(entity_name="issue", entity_identifier__in=issue_ids)

    if "created" in types:
        has_supported_type = True
        if WorkspaceMember.objects.filter(
            workspace__slug=slug, member=user, role__lt=15, is_active=True
        ).exists():
            return queryset.none()
        issue_ids = Issue.objects.filter(workspace__slug=slug, created_by=user).values_list("pk", flat=True)
        q_filters |= Q(entity_name="issue", entity_identifier__in=issue_ids)

    return queryset.filter(q_filters) if has_supported_type else queryset


def _apply_notification_search(queryset, user, slug, search_keyword):
    """Filter authorized notifications by safe plain-text and live entity fields."""
    normalized = search_keyword.replace("\u3000", " ").strip()
    terms = [term for term in normalized.split() if term][:5]
    if not terms:
        return queryset

    visible_issues = accessible_issues(user, slug=slug, include_intake=True).filter(
        pk=OuterRef("entity_identifier"),
        project_id=OuterRef("project_id"),
    )
    queryset = queryset.annotate(
        live_issue_name=Subquery(visible_issues.order_by().values("name")[:1]),
        live_issue_identifier=Subquery(visible_issues.order_by().values("project__identifier")[:1]),
        live_issue_sequence_id=Subquery(visible_issues.order_by().values("sequence_id")[:1]),
    ).annotate(
        live_issue_key=Concat(
            F("live_issue_identifier"),
            Value("-"),
            Cast(F("live_issue_sequence_id"), CharField()),
            output_field=CharField(),
        )
    )

    for term in terms:
        lowered = term.lower()
        matching_page_kinds = [
            kind for kind, keywords in PAGE_EVENT_SEARCH_KINDS.items() if any(lowered in kw for kw in keywords)
        ]
        matching_issue_senders = [
            sender_token
            for sender_token, keywords in ISSUE_SENDER_SEARCH_KINDS.items()
            if any(lowered in kw for kw in keywords)
        ]
        actor_q = (
            Q(triggered_by__display_name__icontains=term)
            | Q(triggered_by__first_name__icontains=term)
            | Q(triggered_by__last_name__icontains=term)
        )
        trusted_page_proj = (
            SearchTextProjection.objects.using("default")
            .filter(
                entity_type=SearchProjectionEntityType.PAGE,
                workspace_id=OuterRef("workspace_id"),
                page_id=OuterRef("entity_identifier"),
                projection_version=SEARCH_PROJECTION_VERSION,
                safe_text__icontains=term,
            )
            .exclude(safe_text="")
            .annotate(live_sha256=_pg_html_sha256("page__description_html"))
            .filter(source_sha256=F("live_sha256"))
        )
        trusted_issue_proj = (
            SearchTextProjection.objects.using("default")
            .filter(
                entity_type=SearchProjectionEntityType.ISSUE,
                workspace_id=OuterRef("workspace_id"),
                issue_id=OuterRef("entity_identifier"),
                issue__project_id=OuterRef("project_id"),
                projection_version=SEARCH_PROJECTION_VERSION,
                safe_text__icontains=term,
            )
            .exclude(safe_text="")
            .annotate(live_sha256=_pg_html_sha256("issue__description_html"))
            .filter(source_sha256=F("live_sha256"))
        )
        issue_sender_q = Q(pk__in=[])
        for sender_token in matching_issue_senders:
            issue_sender_q |= Q(sender__icontains=sender_token)

        page_q = Q(entity_name="page") & (
            Q(live_page_title__icontains=term)
            | Exists(trusted_page_proj)
            | actor_q
            | (Q(data__kind__in=matching_page_kinds) if matching_page_kinds else Q(pk__in=[]))
        )
        issue_q = Q(entity_name="issue") & (
            Q(live_issue_name__icontains=term)
            | Q(live_issue_key__icontains=term)
            | Exists(trusted_issue_proj)
            | actor_q
            | issue_sender_q
        )
        queryset = queryset.filter(page_q | issue_q)

    return queryset


def _apply_notification_ordering(queryset, order_by_value):
    """Apply deterministic ordering for allowlisted notification order_by values."""
    if order_by_value == "unread":
        return queryset.annotate(
            unread_rank=Case(
                When(read_at__isnull=True, then=Value(0)),
                default=Value(1),
                output_field=IntegerField(),
            )
        ).order_by("unread_rank", F("created_at").desc(nulls_last=True), "-id")
    if order_by_value == "created_at":
        return queryset.order_by(F("created_at").asc(nulls_last=True), "id")
    if order_by_value == "-updated_at":
        return queryset.order_by(F("updated_at").desc(nulls_last=True), "-created_at", "-id")
    if order_by_value == "updated_at":
        return queryset.order_by(F("updated_at").asc(nulls_last=True), "-created_at", "id")
    return queryset.order_by(F("created_at").desc(nulls_last=True), "-id")


class NotificationViewSet(BaseViewSet, BasePaginator):
    model = Notification
    serializer_class = NotificationSerializer

    def get_queryset(self):
        return notice_queryset(self.request.user, self.kwargs.get("slug")).select_related(
            "workspace", "project", "triggered_by", "receiver"
        )

    @allow_permission(allowed_roles=[ROLE.ADMIN, ROLE.MEMBER, ROLE.GUEST], level="WORKSPACE")
    def retrieve(self, request, slug, pk):
        return Response(
            self.get_serializer(get_object_or_404(self.get_queryset(), pk=pk)).data,
            headers={"Cache-Control": "private, no-store"},
        )

    @allow_permission(allowed_roles=[ROLE.ADMIN, ROLE.MEMBER, ROLE.GUEST], level="WORKSPACE")
    def destroy(self, request, slug, pk):
        instance = get_object_or_404(self.get_queryset(), pk=pk)
        Notification.objects.filter(pk=instance.pk).delete()
        return Response(status=204)

    @allow_permission(allowed_roles=[ROLE.ADMIN, ROLE.MEMBER, ROLE.GUEST], level="WORKSPACE")
    def list(self, request, slug):
        # Get query parameters
        snoozed = request.GET.get("snoozed", "false")
        archived = request.GET.get("archived", "false")
        read = request.GET.get("read", None)
        type_param = request.GET.get("type", "all")
        mentioned = request.GET.get("mentioned", "false") == "true"
        entity = request.query_params.get("entity")
        has_search_param = "search" in request.GET or "q" in request.GET
        has_order_param = "order_by" in request.GET

        if snoozed not in ("true", "false") or archived not in ("true", "false"):
            return Response(
                {"error": "Invalid snoozed or archived filter parameter."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        search_raw = request.GET.get("search")
        if search_raw is None:
            search_raw = request.GET.get("q")
        search_keyword = (search_raw or "").strip()
        if len(search_keyword) > 200:
            return Response(
                {"error": "Search query must not exceed 200 characters."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        order_by_value = "-created_at"
        if has_order_param:
            raw_order_by = request.GET.get("order_by", "")
            if raw_order_by not in INBOX_ALLOWED_ORDER_BY:
                return Response(
                    {"error": "Invalid order_by parameter."},
                    status=status.HTTP_400_BAD_REQUEST,
                )
            order_by_value = raw_order_by

        intake_issue = Issue.objects.filter(
            pk=OuterRef("entity_identifier"),
            issue_intake__status__in=[0, 2, -2],
            workspace__slug=self.kwargs.get("slug"),
        )

        notifications = (
            notice_queryset(request.user, slug, entity)
            .filter(entity_name__in=("issue", "page"))
            .annotate(is_inbox_issue=Exists(intake_issue))
            .annotate(is_intake_issue=Exists(intake_issue))
            .annotate(
                is_mentioned_notification=Case(
                    When(sender__icontains="mentioned", then=True),
                    default=False,
                    output_field=BooleanField(),
                )
            )
            .select_related("workspace", "project", "triggered_by", "receiver")
            .order_by("snoozed_till", "-created_at")
        )

        # Filters based on query parameters
        snoozed_filters = {
            "true": Q(snoozed_till__lt=timezone.now()) | Q(snoozed_till__isnull=False),
            "false": Q(snoozed_till__gte=timezone.now()) | Q(snoozed_till__isnull=True),
        }
        notifications = notifications.filter(snoozed_filters[snoozed])

        archived_filters = {
            "true": Q(archived_at__isnull=False),
            "false": Q(archived_at__isnull=True),
        }
        notifications = notifications.filter(archived_filters[archived])

        if read == "false":
            notifications = notifications.filter(read_at__isnull=True)
        elif read == "true":
            notifications = notifications.filter(read_at__isnull=False)

        if mentioned:
            notifications = notifications.filter(sender__icontains="mentioned")
        else:
            notifications = notifications.exclude(sender__icontains="mentioned")

        notifications = _apply_notification_type_filter(notifications, request.user, slug, type_param)

        if search_keyword:
            notifications = _apply_notification_search(notifications, request.user, slug, search_keyword)

        # Bounded cursor pagination is required whenever search/q, order_by, or explicit pagination params are used.
        if (
            has_search_param
            or has_order_param
            or (request.GET.get("per_page", False) and request.GET.get("cursor", False))
        ):
            notifications = _apply_notification_ordering(notifications, order_by_value)
            response = self.paginate(
                order_by=None,
                default_per_page=50,
                max_per_page=300,
                request=request,
                queryset=notifications,
                on_results=lambda rows: NotificationSerializer(rows, many=True).data,
            )
            response["Cache-Control"] = "private, no-store"
            return response

        serializer = NotificationSerializer(notifications, many=True)
        return Response(serializer.data, status=status.HTTP_200_OK, headers={"Cache-Control": "private, no-store"})

    @allow_permission(allowed_roles=[ROLE.ADMIN, ROLE.MEMBER, ROLE.GUEST], level="WORKSPACE")
    def partial_update(self, request, slug, pk):
        notification = get_object_or_404(self.get_queryset(), pk=pk)
        # Only read_at and snoozed_till can be updated
        notification_data = {"snoozed_till": request.data.get("snoozed_till", None)}
        serializer = NotificationSerializer(notification, data=notification_data, partial=True)

        if serializer.is_valid():
            serializer.save()
            return Response(serializer.data, status=status.HTTP_200_OK)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

    @allow_permission(allowed_roles=[ROLE.ADMIN, ROLE.MEMBER, ROLE.GUEST], level="WORKSPACE")
    def mark_read(self, request, slug, pk):
        notification = get_object_or_404(self.get_queryset(), pk=pk)
        notification.read_at = timezone.now()
        notification.save()
        serializer = NotificationSerializer(notification)
        return Response(serializer.data, status=status.HTTP_200_OK)

    @allow_permission(allowed_roles=[ROLE.ADMIN, ROLE.MEMBER, ROLE.GUEST], level="WORKSPACE")
    def mark_unread(self, request, slug, pk):
        notification = get_object_or_404(self.get_queryset(), pk=pk)
        notification.read_at = None
        notification.save()
        serializer = NotificationSerializer(notification)
        return Response(serializer.data, status=status.HTTP_200_OK)

    @allow_permission(allowed_roles=[ROLE.ADMIN, ROLE.MEMBER, ROLE.GUEST], level="WORKSPACE")
    def archive(self, request, slug, pk):
        notification = get_object_or_404(self.get_queryset(), pk=pk)
        notification.archived_at = timezone.now()
        notification.save()
        serializer = NotificationSerializer(notification)
        return Response(serializer.data, status=status.HTTP_200_OK)

    @allow_permission(allowed_roles=[ROLE.ADMIN, ROLE.MEMBER, ROLE.GUEST], level="WORKSPACE")
    def unarchive(self, request, slug, pk):
        notification = get_object_or_404(self.get_queryset(), pk=pk)
        notification.archived_at = None
        notification.save()
        serializer = NotificationSerializer(notification)
        return Response(serializer.data, status=status.HTTP_200_OK)


class UnreadNotificationEndpoint(BaseAPIView):
    @allow_permission(allowed_roles=[ROLE.ADMIN, ROLE.MEMBER, ROLE.GUEST], level="WORKSPACE")
    def get(self, request, slug):
        # Watching Issues Count
        unread_notifications_count = (
            notice_queryset(request.user, slug, request.query_params.get("entity"))
            .filter(
                read_at__isnull=True,
                archived_at__isnull=True,
                snoozed_till__isnull=True,
            )
            .exclude(sender__icontains="mentioned")
            .count()
        )

        mention_notifications_count = (
            notice_queryset(request.user, slug, request.query_params.get("entity"))
            .filter(
                read_at__isnull=True,
                archived_at__isnull=True,
                snoozed_till__isnull=True,
                sender__icontains="mentioned",
            )
            .count()
        )

        return Response(
            {
                "total_unread_notifications_count": int(unread_notifications_count),
                "mention_unread_notifications_count": int(mention_notifications_count),
            },
            status=status.HTTP_200_OK,
        )


class MarkAllReadNotificationViewSet(BaseViewSet):
    @allow_permission(allowed_roles=[ROLE.ADMIN, ROLE.MEMBER, ROLE.GUEST], level="WORKSPACE")
    def create(self, request, slug):
        snoozed = request.data.get("snoozed", False) in (True, "true", "True")
        archived = request.data.get("archived", False) in (True, "true", "True")
        type_param = request.data.get("type", "all")

        notifications = (
            notice_queryset(request.user, slug, request.data.get("entity") or request.query_params.get("entity"))
            .filter(read_at__isnull=True)
            .select_related("workspace", "project", "triggered_by", "receiver")
            .order_by("snoozed_till", "-created_at")
        )

        # Filter for snoozed notifications
        if snoozed:
            notifications = notifications.filter(Q(snoozed_till__lt=timezone.now()) | Q(snoozed_till__isnull=False))
        else:
            notifications = notifications.filter(Q(snoozed_till__gte=timezone.now()) | Q(snoozed_till__isnull=True))

        # Filter for archived or unarchive
        if archived:
            notifications = notifications.filter(archived_at__isnull=False)
        else:
            notifications = notifications.filter(archived_at__isnull=True)

        if "mentioned" in request.data and request.data.get("mentioned") is not None:
            if request.data.get("mentioned") in (True, "true", "True"):
                notifications = notifications.filter(sender__icontains="mentioned")
            else:
                notifications = notifications.exclude(sender__icontains="mentioned")

        notifications = _apply_notification_type_filter(
            notifications, request.user, slug, type_param, legacy_watching=True
        )

        updated_notifications = []
        now = timezone.now()
        for notification in notifications:
            notification.read_at = now
            updated_notifications.append(notification)
        Notification.objects.bulk_update(updated_notifications, ["read_at"], batch_size=100)
        return Response({"message": "Successful"}, status=status.HTTP_200_OK)


def _default_view_payload():
    return {
        "default_tab": "all",
        "default_filters": default_inbox_filters(),
        "default_order_by": "-created_at",
        "updated_at": None,
        "is_default": True,
    }


class NotificationInboxPreferenceEndpoint(BaseAPIView):
    model = NotificationInboxPreference
    serializer_class = NotificationInboxPreferenceSerializer

    def _active_workspace(self, request, slug):
        if not request.user.is_active or getattr(request.user, "is_bot", False):
            return None
        return get_object_or_404(Workspace.objects.using("default"), slug=slug, deleted_at__isnull=True)

    @allow_permission(allowed_roles=[ROLE.ADMIN, ROLE.MEMBER, ROLE.GUEST], level="WORKSPACE")
    def get(self, request, slug):
        workspace = self._active_workspace(request, slug)
        if workspace is None:
            return Response(
                {"error": "You don't have the required permissions."},
                status=status.HTTP_403_FORBIDDEN,
            )
        preference = (
            NotificationInboxPreference.objects.using("default")
            .filter(workspace=workspace, user=request.user)
            .first()
        )
        if preference is None:
            return Response(
                _default_view_payload(),
                status=status.HTTP_200_OK,
                headers={"Cache-Control": "private, no-store"},
            )
        serializer = NotificationInboxPreferenceSerializer(preference)
        return Response(
            {**serializer.data, "is_default": False},
            status=status.HTTP_200_OK,
            headers={"Cache-Control": "private, no-store"},
        )

    @allow_permission(allowed_roles=[ROLE.ADMIN, ROLE.MEMBER, ROLE.GUEST], level="WORKSPACE")
    def patch(self, request, slug):
        workspace = self._active_workspace(request, slug)
        if workspace is None:
            return Response(
                {"error": "You don't have the required permissions."},
                status=status.HTTP_403_FORBIDDEN,
            )
        if not isinstance(request.data, dict):
            return Response(
                {"error": "Payload must be a JSON object."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        serializer = NotificationInboxPreferenceSerializer(data=request.data, partial=True)
        if not serializer.is_valid():
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

        validated = serializer.validated_data
        try:
            with transaction.atomic():
                preference = (
                    NotificationInboxPreference.objects.using("default")
                    .select_for_update()
                    .filter(workspace=workspace, user=request.user)
                    .first()
                )
                if preference is None:
                    preference = NotificationInboxPreference(workspace=workspace, user=request.user)
                    preference.default_filters = default_inbox_filters()

                if "default_tab" in validated:
                    preference.default_tab = validated["default_tab"]
                if "default_order_by" in validated:
                    preference.default_order_by = validated["default_order_by"]
                if "default_filters" in validated:
                    preference.default_filters = merge_inbox_filters(
                        preference.default_filters,
                        validated["default_filters"],
                    )
                else:
                    preference.default_filters = merge_inbox_filters(
                        default_inbox_filters(),
                        preference.default_filters,
                    )

                preference.full_clean(exclude=["created_by", "updated_by", "deleted_at"])
                preference.save()
        except (DjangoValidationError, IntegrityError) as exc:
            detail = exc.message_dict if hasattr(exc, "message_dict") else {"error": str(exc)}
            return Response(detail, status=status.HTTP_400_BAD_REQUEST)

        output = NotificationInboxPreferenceSerializer(preference).data
        return Response(
            {**output, "is_default": False},
            status=status.HTTP_200_OK,
            headers={"Cache-Control": "private, no-store"},
        )

    def _reset_default_view(self, request, slug):
        workspace = self._active_workspace(request, slug)
        if workspace is None:
            return Response(
                {"error": "You don't have the required permissions."},
                status=status.HTTP_403_FORBIDDEN,
            )
        with transaction.atomic():
            NotificationInboxPreference.objects.using("default").filter(
                workspace=workspace, user=request.user
            ).update(deleted_at=timezone.now(), updated_by=request.user)
        return Response(
            _default_view_payload(),
            status=status.HTTP_200_OK,
            headers={"Cache-Control": "private, no-store"},
        )

    @allow_permission(allowed_roles=[ROLE.ADMIN, ROLE.MEMBER, ROLE.GUEST], level="WORKSPACE")
    def delete(self, request, slug):
        return self._reset_default_view(request, slug)


class NotificationInboxPreferenceResetEndpoint(NotificationInboxPreferenceEndpoint):
    @allow_permission(allowed_roles=[ROLE.ADMIN, ROLE.MEMBER, ROLE.GUEST], level="WORKSPACE")
    def post(self, request, slug):
        return self._reset_default_view(request, slug)

    def get(self, request, slug):
        return self.http_method_not_allowed(request, slug)

    def patch(self, request, slug):
        return self.http_method_not_allowed(request, slug)

    def delete(self, request, slug):
        return self.http_method_not_allowed(request, slug)


class UserNotificationPreferenceEndpoint(BaseAPIView):
    model = UserNotificationPreference
    serializer_class = UserNotificationPreferenceSerializer

    # request the object
    def get(self, request):
        user_notification_preference = UserNotificationPreference.objects.get(user=request.user)
        serializer = UserNotificationPreferenceSerializer(user_notification_preference)
        return Response(serializer.data, status=status.HTTP_200_OK)

    # update the object
    def patch(self, request):
        user_notification_preference = UserNotificationPreference.objects.get(user=request.user)
        serializer = UserNotificationPreferenceSerializer(user_notification_preference, data=request.data, partial=True)
        if serializer.is_valid():
            serializer.save()
            return Response(serializer.data, status=status.HTTP_200_OK)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)
