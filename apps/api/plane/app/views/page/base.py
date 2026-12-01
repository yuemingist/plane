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
    UserFavorite,
    ProjectMember,
    ProjectPage,
    UserRecentVisit,
)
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
from plane.utils.page_policy import accessible_page_links, accessible_pages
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
            issue_ids = PageLog.objects.filter(page_id=page_id, entity_name="issue").values_list(
                "entity_identifier", flat=True
            )
            data = PageDetailSerializer(page, context=self.get_serializer_context()).data
            data["issue_ids"] = issue_ids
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
        if page.collection_id:
            raise WikiConflict("wiki_inherited_access", "Wiki pages inherit collection access.")
        if page.owned_by_id != request.user.id:
            return Response(
                {"error": "Access cannot be updated since this page is owned by someone else"},
                status=status.HTTP_400_BAD_REQUEST,
            )
        access = request.data.get("access", Page.PUBLIC_ACCESS)
        if access not in (Page.PUBLIC_ACCESS, Page.PRIVATE_ACCESS):
            raise ValidationError({"access": "Invalid access value."})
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

        UserFavorite.objects.filter(
            entity_type="page",
            entity_identifier=page_id,
            project_id=project_id,
            workspace__slug=slug,
        ).delete()

        archived_at = timezone.localdate()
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
        page = Page.objects.get(
            Q(owned_by=self.request.user) | Q(access=0),
            pk=page_id,
            workspace__slug=slug,
            projects__id=project_id,
            project_pages__deleted_at__isnull=True,
        )
        binary_data = page.description_binary

        def stream_data():
            if binary_data:
                yield binary_data
            else:
                yield b""

        response = StreamingHttpResponse(stream_data(), content_type="application/octet-stream")
        response["Content-Disposition"] = 'attachment; filename="page_description.bin"'
        return response

    def partial_update(self, request, slug, project_id, page_id):
        page = Page.objects.get(
            Q(owned_by=self.request.user) | Q(access=0),
            pk=page_id,
            workspace__slug=slug,
            projects__id=project_id,
            project_pages__deleted_at__isnull=True,
        )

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
                page_transaction.delay(
                    new_description_html=request.data.get("description_html", "<p></p>"),
                    old_description_html=old_description_html,
                    page_id=page_id,
                )

            # Run background tasks
            track_page_version.delay(
                page_id=page_id,
                existing_instance=existing_instance,
                user_id=request.user.id,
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
        if page.collection_id:
            raise WikiConflict("wiki_duplicate_disabled", "Duplicating Wiki pages is not yet supported.")

        # check for permission
        if page.access == Page.PRIVATE_ACCESS and page.owned_by_id != request.user.id:
            return Response({"error": "Permission denied"}, status=status.HTTP_403_FORBIDDEN)

        # get all the project ids where page is present
        project_ids = ProjectPage.objects.filter(page_id=page_id).values_list("project_id", flat=True)

        page.pk = None
        page.name = f"{page.name} (Copy)"
        page.description_binary = None
        page.owned_by = request.user
        page.created_by = request.user
        page.updated_by = request.user
        page.save()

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
