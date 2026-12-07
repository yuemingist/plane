# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

# Python imports
import json
from django.core.serializers.json import DjangoJSONEncoder
from django.utils import timezone

# Django imports
from django.db import connection, transaction
from django.shortcuts import get_object_or_404
from django.db.models import (
    Exists,
    OuterRef,
    Q,
    Value,
    UUIDField,
    Count,
    Case,
    When,
    IntegerField,
)
from django.http import StreamingHttpResponse
from django.contrib.postgres.aggregates import ArrayAgg
from django.contrib.postgres.fields import ArrayField
from django.contrib.postgres.expressions import ArraySubquery
from django.db.models.functions import Coalesce

# Third party imports
from rest_framework import status
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response

# Module imports
from plane.app.permissions import allow_permission, ROLE
from plane.app.serializers import (
    PageSerializer,
    PageDetailSerializer,
    PageBinaryUpdateSerializer,
)
from plane.app.serializers.favorite import get_favorite_entities
from plane.db.models import (
    Page,
    PageLog,
    SearchTextProjection,
    UserFavorite,
    ProjectMember,
    ProjectPage,
    UserRecentVisit,
)
from plane.db.models.search_projection import SEARCH_PROJECTION_VERSION
from plane.utils.error_codes import ERROR_CODES
from plane.utils.order_queryset import PAGE_ORDER_BY_ALLOWLIST, sanitize_order_by

# Local imports
from ..base import BaseAPIView, BaseViewSet
from plane.bgtasks.page_transaction_task import page_transaction
from plane.bgtasks.deletion_task import soft_delete_related_objects
from plane.bgtasks.page_version_task import track_page_version
from plane.bgtasks.recent_visited_task import recent_visited_task
from plane.bgtasks.copy_s3_object import copy_s3_objects_of_description_and_assets
from plane.app.permissions import ProjectPagePermission
from plane.utils.page_access_fence import (
    PageFenceError,
    begin_access_change,
    lock_transition,
    page_write_guard,
    registry_lock,
    response_for_change,
    workspace_fence,
)
from plane.utils.page_document_schema import mask_legacy_references
from plane.utils.page_policy import accessible_page_links, accessible_pages
from plane.utils.page_references import active_refs, explicit_links, readable_issues
from plane.utils.search_projection import compute_html_sha256, extract_safe_text, sync_search_projection
from plane.utils.wiki_tree import WikiConflict, lock_wiki_project


def unarchive_archive_page_and_descendants(page, project_id, archived_at):
    # Only legacy descendants in the same project may be touched. UNION also
    # terminates on malformed legacy cycles without following a Wiki placement.
    with connection.cursor() as cursor:
        cursor.execute(
            """
            WITH RECURSIVE descendants(id) AS (
                SELECT id FROM pages WHERE id = %s AND collection_id IS NULL
                UNION
                SELECT child.id
                FROM pages child JOIN descendants d ON child.parent_id = d.id
                WHERE child.collection_id IS NULL AND child.deleted_at IS NULL AND child.workspace_id = %s
                  AND EXISTS (SELECT 1 FROM project_pages pp
                              WHERE pp.page_id = child.id AND pp.project_id = %s AND pp.deleted_at IS NULL)
            )
            UPDATE pages SET archived_at = %s WHERE id IN (SELECT id FROM descendants);
            """,
            [page.id, page.workspace_id, project_id, archived_at],
        )


class PageViewSet(BaseViewSet):
    serializer_class = PageSerializer
    model = Page
    permission_classes = [ProjectPagePermission]
    search_fields = ["name"]

    def page_queryset(self):
        scope = {"slug": self.workspace_slug, "project_id": self.project_id}
        return accessible_pages(self.request.user, **scope)

    def pages_for_display(self):
        favorites = UserFavorite.objects.filter(
            user=self.request.user,
            entity_type="page",
            entity_identifier=OuterRef("pk"),
            workspace__slug=self.workspace_slug,
            project_id=self.project_id,
        )
        projects = (
            accessible_page_links(self.request.user, slug=self.workspace_slug)
            .filter(page_id=OuterRef("pk"))
            .order_by("project_id")
        )
        return self.page_queryset().annotate(
            is_favorite=Exists(favorites),
            project_ids=ArraySubquery(projects.values("project_id")),
            label_ids=Coalesce(
                ArrayAgg(
                    "page_labels__label_id",
                    distinct=True,
                    filter=Q(page_labels__label_id__isnull=False, page_labels__deleted_at__isnull=True),
                ),
                Value([], output_field=ArrayField(UUIDField())),
            ),
        )

    def get_queryset(self):
        return self.filter_queryset(
            self.pages_for_display()
            .filter(parent__isnull=True)
            .order_by(
                "-is_favorite",
                sanitize_order_by(
                    self.request.GET.get("order_by", "-created_at"), PAGE_ORDER_BY_ALLOWLIST, default="-created_at"
                ),
                "id",
            )
        )

    def lock_for_write(self, page_id, intent="edit"):
        fence = workspace_fence(self.workspace_slug)
        if fence and fence.protocol_enabled:
            registry_lock()
            fence = type(fence).objects.select_for_update().get(pk=fence.pk)
            if fence.pending_operation:
                raise PageFenceError(503, "page_acl_pending")
        lock_wiki_project(self.workspace_slug, self.project_id)
        pages = accessible_pages(
            self.request.user, slug=self.workspace_slug, project_id=self.project_id, intent=intent
        ).select_for_update(of=("self",))
        return get_object_or_404(pages, pk=page_id)

    def validate_legacy_parent(self, parent_id, page_id=None):
        checked = {page_id}
        scope = accessible_pages(
            self.request.user, slug=self.workspace_slug, project_id=self.project_id, intent="edit"
        ).filter(collection_id__isnull=True)
        while parent_id:
            if parent_id in checked or len(checked) >= 100:
                raise ValidationError({"parent": "Invalid or cyclic page hierarchy."})
            checked.add(parent_id)
            parent = scope.filter(pk=parent_id).values("parent_id").first()
            if parent is None:
                raise ValidationError({"parent": "Invalid parent page."})
            parent_id = parent["parent_id"]

    @transaction.atomic
    def create(self, request, slug, project_id):
        fence = lock_transition(slug)
        if fence and (
            request.data.get("description_binary")
            or request.data.get("description_json")
            or request.data.get("description_html", "<p></p>") not in ("", "<p></p>")
        ):
            raise PageFenceError(409, "page_use_live_commit")
        serializer = PageSerializer(
            data=request.data,
            context={
                "project_id": project_id,
                "owned_by_id": request.user.id,
                "description_json": request.data.get("description_json", {}),
                "description_binary": request.data.get("description_binary", None),
                "description_html": request.data.get("description_html", "<p></p>"),
            },
        )

        if serializer.is_valid():
            lock_wiki_project(slug, project_id)
            if parent := serializer.validated_data.get("parent"):
                self.validate_legacy_parent(parent.pk)
            created = serializer.save()
            transaction.on_commit(
                lambda: page_transaction.delay(
                    new_description_html=created.description_html, old_description_html=None, page_id=str(created.pk)
                ),
                robust=True,
            )
            page = self.pages_for_display().get(pk=created.pk)
            serializer = PageDetailSerializer(page, context=self.get_serializer_context())
            return Response(serializer.data, status=status.HTTP_201_CREATED)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

    @transaction.atomic
    def partial_update(self, request, slug, project_id, page_id):
        page = self.lock_for_write(page_id)
        fence = workspace_fence(slug)
        if (page.content_schema_version == 2 or (fence and fence.protocol_enabled)) and {
            "name",
            "description_html",
            "description_json",
            "description_binary",
            "access",
            "parent",
            "labels",
        } & request.data.keys():
            raise PageFenceError(409, "page_use_live_commit")
        if page.is_locked:
            return Response({"error": "Page is locked"}, status=status.HTTP_400_BAD_REQUEST)
        if page.collection_id and page.archived_at:
            raise WikiConflict("wiki_page_archived", "Restore the page before editing it.")
        if (
            page.collection_id
            and {"parent", "parent_id", "access", "collection", "collection_id", "position", "project_ids"}
            & request.data.keys()
        ):
            raise WikiConflict("wiki_structure_required", "Use the Wiki API for collection, parent, and order changes.")
        if page.access != request.data.get("access", page.access) and page.owned_by_id != request.user.id:
            return Response(
                {"error": "Access cannot be updated since this page is owned by someone else"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        serializer = PageDetailSerializer(page, data=request.data, partial=True, context=self.get_serializer_context())
        if serializer.is_valid():
            if parent := serializer.validated_data.get("parent"):
                self.validate_legacy_parent(parent.pk, page.pk)
            page_description = page.description_html
            serializer.save()
            if request.data.get("description_html"):
                transaction.on_commit(
                    lambda: page_transaction.delay(
                        new_description_html=page.description_html,
                        old_description_html=page_description,
                        page_id=page_id,
                    ),
                    robust=True,
                )
            return Response(serializer.data, status=status.HTTP_200_OK)
        return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)

    def retrieve(self, request, slug, project_id, page_id=None):
        page = self.pages_for_display().filter(pk=page_id).first()
        track_visit = request.query_params.get("track_visit", "true").lower() == "true"

        # Guest access (guest_view_all_features) is enforced by ProjectPagePermission.
        if page is None:
            return Response({"error": "Page not found"}, status=status.HTTP_404_NOT_FOUND)
        else:
            issues = readable_issues(request.user, page.workspace_id).filter(project_id=project_id)
            where = Q(pk__in=explicit_links(page.workspace_id).filter(page=page).values("issue_id")) | Q(
                pk__in=active_refs(page.workspace_id).filter(source_page=page).values("target_issue_id")
            )
            if page.content_schema_version != 2:
                where |= Q(
                    pk__in=PageLog.objects.filter(page_id=page_id, entity_name="issue").values("entity_identifier")
                )
            data = PageDetailSerializer(page, context=self.get_serializer_context()).data
            data["issue_ids"] = list(issues.filter(where).values_list("id", flat=True))
            fence = workspace_fence(slug)
            if fence and fence.protocol_enabled:
                data["description_html"] = mask_legacy_references(data["description_html"])
            if track_visit:
                recent_visited_task.delay(
                    slug=slug,
                    entity_name="page",
                    entity_identifier=page_id,
                    user_id=request.user.id,
                    project_id=project_id,
                )
            return Response(data, status=status.HTTP_200_OK)

    @transaction.atomic
    def lock(self, request, slug, project_id, page_id):
        page = self.lock_for_write(page_id)
        if not page.is_locked and (
            operation := begin_access_change(
                page.workspace_id,
                request.user.id,
                "page_flags",
                {
                    "page_id": str(page.pk),
                    "changes": {"is_locked": True},
                },
            )
        ):
            return response_for_change(operation)
        Page.objects.filter(pk=page.pk).update(is_locked=True, updated_by=request.user, updated_at=timezone.now())
        return Response(status=status.HTTP_204_NO_CONTENT)

    @transaction.atomic
    def unlock(self, request, slug, project_id, page_id):
        page = self.lock_for_write(page_id)
        Page.objects.filter(pk=page.pk).update(is_locked=False, updated_by=request.user, updated_at=timezone.now())
        return Response(status=status.HTTP_204_NO_CONTENT)

    @transaction.atomic
    def access(self, request, slug, project_id, page_id):
        page = self.lock_for_write(page_id)
        if page.collection_id or page.sharing_mode == "members":
            raise WikiConflict("wiki_inherited_access", "This page has an explicit access scope.")
        if page.owned_by_id != request.user.id:
            return Response(
                {"error": "Access cannot be updated since this page is owned by someone else"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        access = request.data.get("access", Page.PUBLIC_ACCESS)
        if access not in (Page.PUBLIC_ACCESS, Page.PRIVATE_ACCESS):
            raise ValidationError({"access": "Invalid access value."})
        if (
            access != page.access
            and access == Page.PRIVATE_ACCESS
            and (
                operation := begin_access_change(
                    page.workspace_id,
                    request.user.id,
                    "page_flags",
                    {"page_id": str(page.pk), "changes": {"access": access}},
                )
            )
        ):
            return response_for_change(operation)
        Page.objects.filter(pk=page.pk).update(access=access, updated_by=request.user, updated_at=timezone.now())
        return Response(status=status.HTTP_204_NO_CONTENT)

    def list(self, request, slug, project_id):
        pages = PageSerializer(self.get_queryset(), many=True, context=self.get_serializer_context()).data
        return Response(pages, status=status.HTTP_200_OK)

    @staticmethod
    def require_wiki_leaf(page):
        if page.collection_id and Page.objects.filter(parent=page).exists():
            raise WikiConflict("wiki_page_has_children", "This action is only available on Wiki leaf pages.")

    @transaction.atomic
    def archive(self, request, slug, project_id, page_id):
        page = self.lock_for_write(page_id)
        self.require_wiki_leaf(page)

        # only the owner or admin can archive the page
        if (
            ProjectMember.objects.filter(
                project_id=project_id, member=request.user, is_active=True, role__lte=15
            ).exists()
            and request.user.id != page.owned_by_id
        ):
            return Response(
                {"error": "Only the owner or admin can archive the page"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        archived_at = timezone.localdate()
        if not page.archived_at and (
            operation := begin_access_change(
                page.workspace_id,
                request.user.id,
                "page_flags",
                {
                    "page_id": str(page.pk),
                    "project_id": str(project_id),
                    "archive_legacy": page.collection_id is None,
                    "changes": {"archived_at": archived_at.isoformat()},
                },
            )
        ):
            return response_for_change(operation)
        UserFavorite.objects.filter(
            entity_type="page",
            entity_identifier=page_id,
            project_id=project_id,
            workspace__slug=slug,
        ).delete()
        if page.collection_id:
            Page.objects.filter(pk=page.pk).update(archived_at=archived_at)
        else:
            unarchive_archive_page_and_descendants(page, project_id, archived_at)

        return Response({"archived_at": str(archived_at)}, status=status.HTTP_200_OK)

    @transaction.atomic
    def unarchive(self, request, slug, project_id, page_id):
        page = self.lock_for_write(page_id)
        self.require_wiki_leaf(page)

        # only the owner or admin can un archive the page
        if (
            ProjectMember.objects.filter(
                project_id=project_id, member=request.user, is_active=True, role__lte=15
            ).exists()
            and request.user.id != page.owned_by_id
        ):
            return Response(
                {"error": "Only the owner or admin can un archive the page"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if page.collection_id:
            if page.parent_id and page.parent.archived_at:
                raise WikiConflict("wiki_parent_archived", "Restore the parent before restoring this page.")
            Page.objects.filter(pk=page.pk).update(archived_at=None)
        else:
            # Preserve the legacy behavior without detaching a Wiki node.
            if page.parent_id and page.parent.archived_at:
                Page.objects.filter(pk=page.pk).update(parent=None)
            unarchive_archive_page_and_descendants(page, project_id, None)

        return Response(status=status.HTTP_204_NO_CONTENT)

    @transaction.atomic
    def destroy(self, request, slug, project_id, page_id):
        page = self.lock_for_write(page_id, intent="delete")
        self.require_wiki_leaf(page)

        if page.archived_at is None:
            return Response(
                {"error": "The page should be archived before deleting"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        if page.owned_by_id != request.user.id and (
            not ProjectMember.objects.filter(
                workspace__slug=slug,
                member=request.user,
                role=20,
                project_id=project_id,
                is_active=True,
            ).exists()
        ):
            return Response(
                {"error": "Only admin or owner can delete the page"},
                status=status.HTTP_403_FORBIDDEN,
            )

        if operation := begin_access_change(
            page.workspace_id,
            request.user.id,
            "page_delete",
            {
                "page_id": str(page.pk),
                "project_id": str(project_id),
            },
        ):
            return response_for_change(operation)
        # Preserve only existing legacy children. Wiki nodes may not be silently detached.
        Page.objects.filter(
            parent_id=page_id,
            collection_id__isnull=True,
            project_pages__project_id=project_id,
            workspace__slug=slug,
            project_pages__deleted_at__isnull=True,
        ).update(parent=None)

        Page.objects.filter(pk=page.pk).delete()
        transaction.on_commit(lambda: soft_delete_related_objects.delay("db", "page", page.pk), robust=True)
        # Delete the user favorite page
        UserFavorite.objects.filter(
            project=project_id,
            workspace__slug=slug,
            entity_identifier=page_id,
            entity_type="page",
        ).delete()
        # Delete the page from recent visit
        UserRecentVisit.objects.filter(
            project_id=project_id,
            workspace__slug=slug,
            entity_identifier=page_id,
            entity_name="page",
        ).delete(soft=False)
        return Response(status=status.HTTP_204_NO_CONTENT)

    def summary(self, request, slug, project_id):
        queryset = self.page_queryset().filter(parent__isnull=True)
        stats = queryset.aggregate(
            public_pages=Count(
                Case(
                    When(access=Page.PUBLIC_ACCESS, archived_at__isnull=True, then=1),
                    output_field=IntegerField(),
                )
            ),
            private_pages=Count(
                Case(
                    When(access=Page.PRIVATE_ACCESS, archived_at__isnull=True, then=1),
                    output_field=IntegerField(),
                )
            ),
            archived_pages=Count(Case(When(archived_at__isnull=False, then=1), output_field=IntegerField())),
        )

        return Response(stats, status=status.HTTP_200_OK)


class PageFavoriteViewSet(BaseViewSet):
    model = UserFavorite

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER])
    def create(self, request, slug, project_id, page_id):
        # 404 unless the page is in this project and visible to the user
        get_favorite_entities("page", request.user.id, project_id).get(pk=page_id, workspace__slug=slug)
        _ = UserFavorite.objects.create(
            project_id=project_id,
            entity_identifier=page_id,
            entity_type="page",
            user=request.user,
        )
        return Response(status=status.HTTP_204_NO_CONTENT)

    @allow_permission([ROLE.ADMIN, ROLE.MEMBER])
    def destroy(self, request, slug, project_id, page_id):
        page_favorite = UserFavorite.objects.get(
            project=project_id,
            user=request.user,
            workspace__slug=slug,
            entity_identifier=page_id,
            entity_type="page",
        )
        page_favorite.delete(soft=False)
        return Response(status=status.HTTP_204_NO_CONTENT)


class PagesDescriptionViewSet(BaseViewSet):
    permission_classes = [ProjectPagePermission]

    def retrieve(self, request, slug, project_id, page_id):
        page = get_object_or_404(accessible_pages(request.user, slug=slug, project_id=project_id), pk=page_id)
        fence = workspace_fence(slug)
        if (
            fence
            and fence.protocol_enabled
            and page.description_binary
            and (
                not page.content_schema_version
                or mask_legacy_references(page.description_html) != page.description_html
            )
        ):
            raise PageFenceError(409, "page_document_not_validated")
        binary_data = memoryview(page.description_binary or b"")

        def stream_data():
            for start in range(0, len(binary_data), 64 * 1024):
                if (
                    fence
                    and fence.protocol_enabled
                    and not accessible_pages(
                        request.user,
                        slug=slug,
                        project_id=project_id,
                    )
                    .filter(pk=page_id)
                    .exists()
                ):
                    return
                yield binary_data[start : start + 64 * 1024]

        response = StreamingHttpResponse(stream_data(), content_type="application/octet-stream")
        response["Content-Disposition"] = 'attachment; filename="page_description.bin"'
        response["Cache-Control"] = "private, no-store"
        return response

    def partial_update(self, request, slug, project_id, page_id):
        with transaction.atomic():
            allowed = accessible_pages(request.user, slug=slug, project_id=project_id, intent="edit")
            workspace_id = get_object_or_404(allowed.only("workspace_id"), pk=page_id).workspace_id
            with page_write_guard(workspace_id):
                page = get_object_or_404(allowed.select_for_update(of=("self",)), pk=page_id)
                fence = workspace_fence(slug)
                if page.content_schema_version == 2 or (fence and fence.protocol_enabled):
                    raise PageFenceError(409, "page_use_live_commit")
                return self.save_legacy(request, page, page_id)

    def save_legacy(self, request, page, page_id):
        if page.is_locked:
            return Response(
                {
                    "error_code": ERROR_CODES["PAGE_LOCKED"],
                    "error_message": "PAGE_LOCKED",
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        if page.archived_at:
            return Response(
                {
                    "error_code": ERROR_CODES["PAGE_ARCHIVED"],
                    "error_message": "PAGE_ARCHIVED",
                },
                status=status.HTTP_400_BAD_REQUEST,
            )

        # Store the old description_html before saving (needed for both tasks)
        old_description_html = page.description_html

        # Serialize the existing instance
        existing_instance = json.dumps({"description_html": old_description_html}, cls=DjangoJSONEncoder)

        # Use serializer for validation and update
        serializer = PageBinaryUpdateSerializer(page, data=request.data, partial=True)
        if serializer.is_valid():
            serializer.save()

            # Capture the page transaction
            if request.data.get("description_html"):
                transaction.on_commit(
                    lambda: page_transaction.delay(
                        new_description_html=request.data.get("description_html", "<p></p>"),
                        old_description_html=old_description_html,
                        page_id=page_id,
                    ),
                    robust=True,
                )

            # Run background tasks
            transaction.on_commit(
                lambda: track_page_version.delay(
                    page_id=page_id,
                    existing_instance=existing_instance,
                    user_id=request.user.id,
                ),
                robust=True,
            )
            return Response({"message": "Updated successfully"})
        else:
            return Response(serializer.errors, status=status.HTTP_400_BAD_REQUEST)


class PageDuplicateEndpoint(BaseAPIView):
    permission_classes = [ProjectPagePermission]

    @transaction.atomic
    def post(self, request, slug, project_id, page_id):
        lock_wiki_project(slug, project_id)
        page = get_object_or_404(
            accessible_pages(request.user, slug=slug, project_id=project_id, intent="edit"), pk=page_id
        )
        fence = workspace_fence(slug)
        if (
            page.collection_id
            or page.sharing_mode == "members"
            or page.content_schema_version == 2
            or (fence and fence.protocol_enabled)
        ):
            raise WikiConflict("wiki_duplicate_disabled", "Duplicating Wiki pages is not yet supported.")

        # check for permission
        if page.access == Page.PRIVATE_ACCESS and page.owned_by_id != request.user.id:
            return Response({"error": "Permission denied"}, status=status.HTTP_403_FORBIDDEN)

        # get all the project ids where page is present
        project_ids = ProjectPage.objects.filter(page_id=page_id).values_list("project_id", flat=True)
        source_proj = SearchTextProjection.objects.filter(
            page_id=page_id,
            projection_version=SEARCH_PROJECTION_VERSION,
            source_sha256=compute_html_sha256(page.description_html),
        ).first()
        trusted_copy = bool(
            source_proj is not None and (source_proj.safe_text != "" or not extract_safe_text(page.description_html))
        )

        page.pk = None
        page.name = f"{page.name} (Copy)"
        page.description_binary = None
        page.owned_by = request.user
        page.created_by = request.user
        page.updated_by = request.user
        page.save()
        sync_search_projection(page, trusted=trusted_copy)

        for project_id in project_ids:
            ProjectPage.objects.create(
                workspace_id=page.workspace_id,
                project_id=project_id,
                page_id=page.id,
                created_by_id=page.created_by_id,
                updated_by_id=page.updated_by_id,
            )

        transaction.on_commit(
            lambda: page_transaction.delay(
                new_description_html=page.description_html, old_description_html=None, page_id=page.id
            ),
            robust=True,
        )
        transaction.on_commit(
            lambda: copy_s3_objects_of_description_and_assets.delay(
                entity_name="PAGE", entity_identifier=page.id, project_id=project_id, slug=slug, user_id=request.user.id
            ),
            robust=True,
        )

        page = (
            Page.objects.filter(pk=page.id)
            .annotate(
                project_ids=Coalesce(
                    ArrayAgg("projects__id", distinct=True, filter=~Q(projects__id=True)),
                    Value([], output_field=ArrayField(UUIDField())),
                )
            )
            .first()
        )
        serializer = PageDetailSerializer(page)
        return Response(serializer.data, status=status.HTTP_201_CREATED)
