# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.db import models
from django.db.models import Q

from .project import ProjectBaseModel


class PageCollection(ProjectBaseModel):
    PROJECT = "project"

    name = models.CharField(max_length=255)
    position = models.PositiveIntegerField()
    RESTRICTED = "restricted"

    visibility = models.CharField(
        max_length=12, choices=((PROJECT, "Project"), (RESTRICTED, "Restricted")), default=PROJECT
    )

    class Meta:
        db_table = "page_collections"
        ordering = ("position", "id")
        indexes = [
            models.Index(
                fields=["project", "position", "id"],
                condition=Q(deleted_at__isnull=True),
                name="page_collection_order_idx",
            ),
        ]
        constraints = [
            models.CheckConstraint(
                condition=Q(visibility__in=["project", "restricted"]), name="page_collection_known_visibility"
            )
        ]
