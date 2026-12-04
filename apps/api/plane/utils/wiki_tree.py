# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from collections import defaultdict
from hashlib import sha256

from django.core import signing
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.db.models import Exists, OuterRef
from rest_framework.exceptions import APIException, ValidationError

from plane.db.models import Page, Project, ProjectPage
from plane.db.models.project import ROLE
from plane.utils.page_policy import ROLE_EDITOR, accessible_page_links, accessible_pages

MAX_TREE_DEPTH = 16
MAX_TREE_NODES = 10_000
TREE_PAGE_SIZE = 500
CURSOR_SALT = "plane.wiki.tree.v1"


class WikiConflict(APIException):
    status_code = 409

    def __init__(self, code, message):
        super().__init__({"code": code, "error": message})


def tree_changed():
    return WikiConflict("wiki_tree_changed", "The page tree changed. Reload and try again.")


def invalid_tree(code, message):
    return ValidationError({"code": code, "error": message})


def lock_wiki_project(slug, project_id):
    # Shared with legacy page topology writes. Never hold the lock for I/O.
    return get_object_or_404(
        Project.objects.select_for_update(of=("self",)),
        pk=project_id,
        workspace__slug=slug,
        archived_at__isnull=True,
    )


def legacy_wiki_roots(queryset):
    other_link = ProjectPage.objects.filter(page_id=OuterRef("pk")).order_by().values("pk")[1:2]
    child = Page.objects.filter(parent_id=OuterRef("pk"))
    return queryset.filter(
        ~Exists(other_link),
        ~Exists(child),
        collection_id__isnull=True,
        parent_id__isnull=True,
        is_global=False,
        sharing_mode="inherit",
        moved_to_page__isnull=True,
        moved_to_project__isnull=True,
        archived_at__isnull=True,
    )


def get_tree_rows(collection_id):
    rows = list(
        Page.objects.filter(collection_id=collection_id)
        .order_by("position", "id")
        .values("id", "parent_id", "position", "archived_at", "is_locked")[: MAX_TREE_NODES + 1]
    )
    if len(rows) > MAX_TREE_NODES:
        raise WikiConflict("wiki_tree_too_large", "This collection has reached its page limit.")
    return {row["id"]: row for row in rows}


def ancestor_ids(nodes, parent_id, reject_id=None):
    ancestors = set()
    while parent_id is not None:
        if parent_id == reject_id or parent_id in ancestors:
            raise invalid_tree("wiki_cycle", "A page cannot be moved below itself or a descendant.")
        parent = nodes.get(parent_id)
        if parent is None or parent["archived_at"] is not None:
            raise tree_changed()
        ancestors.add(parent_id)
        parent_id = parent["parent_id"]
    return ancestors


def subtree_depths(nodes, root_id):
    by_parent = defaultdict(list)
    for row in nodes.values():
        by_parent[row["parent_id"]].append(row["id"])
    depths = {}
    pending = [(root_id, 1)]
    while pending:
        node_id, depth = pending.pop()
        if node_id in depths:
            raise invalid_tree("wiki_cycle", "Cyclic hierarchy.")
        depths[node_id] = depth
        pending.extend((child_id, depth + 1) for child_id in by_parent[node_id])
    return depths


def check_tree_depth(parent_depth, subtree_depth=1):
    if parent_depth + subtree_depth > MAX_TREE_DEPTH:
        raise invalid_tree("wiki_depth_limit", "The page tree exceeds the maximum depth.")


def sibling_ids(collection_id, parent_id):
    return list(
        Page.objects.filter(collection_id=collection_id, parent_id=parent_id)
        .order_by("position", "id")
        .values_list("id", flat=True)
    )


def write_sibling_order(ids):
    # The project row is locked; this also avoids loading editor content for tree changes.
    if ids:
        Page.objects.bulk_update(
            [Page(id=page_id, position=position) for position, page_id in enumerate(ids)], ["position"]
        )


def tree_node(row, role, *, unfiled=False):
    can_edit = role in ROLE_EDITOR and row["can_policy_edit"] and not row["is_locked"]
    can_move = can_edit and not row["hidden_parent"] and (not unfiled or role == ROLE.ADMIN.value)
    return {
        "id": row["id"],
        "name": row["name"],
        "logo_props": row["logo_props"],
        "parent_id": row["parent_id"],
        "collection_id": row["collection_id"],
        "position": row["position"],
        "capabilities": {"can_edit": can_edit, "can_move": can_move},
    }


def projected_tree_nodes(user, project_id, collection_id, role):
    visible = accessible_pages(user, project_id=project_id).filter(archived_at__isnull=True)
    if collection_id is None:
        visible = legacy_wiki_roots(visible).order_by("name", "id")
    else:
        visible = visible.filter(collection_id=collection_id).order_by("position", "id")
    edit = accessible_page_links(user, project_id=project_id, intent="edit").filter(page_id=OuterRef("pk"))
    rows = list(
        visible.annotate(can_policy_edit=Exists(edit)).values(
            "id",
            "name",
            "logo_props",
            "parent_id",
            "collection_id",
            "position",
            "is_locked",
            "can_policy_edit",
        )[: MAX_TREE_NODES + 1]
    )
    if len(rows) > MAX_TREE_NODES:
        raise WikiConflict("wiki_tree_too_large", "Too many pages to render this tree.")

    visible_ids = {row["id"] for row in rows}
    children = defaultdict(list)
    for row in rows:
        row["hidden_parent"] = row["parent_id"] is not None and row["parent_id"] not in visible_ids
        if row["hidden_parent"]:
            row["parent_id"] = None
        children[row["parent_id"]].append(row)
    nodes = []
    pending = [(pos, row) for pos, row in reversed(list(enumerate(children[None])))]
    while pending:
        pos, row = pending.pop()
        row["position"] = pos
        nodes.append(tree_node(row, role, unfiled=collection_id is None))
        pending.extend(reversed(list(enumerate(children[row["id"]]))))
    if len(nodes) != len(rows):
        raise WikiConflict("wiki_tree_invalid", "The page tree has an invalid hierarchy.")

    return nodes


def read_tree(user, project_id, collection_id, role, cursor):
    nodes = projected_tree_nodes(user, project_id, collection_id, role)
    revision = sha256(
        "|".join(
            f"{row['id']}:{row['parent_id']}:{row['position']}:{row['capabilities']['can_edit']}" for row in nodes
        ).encode()
    ).hexdigest()
    identity = [str(user.id), str(project_id), str(collection_id), revision]
    offset = 0
    if cursor:
        try:
            token = signing.loads(cursor, salt=CURSOR_SALT, max_age=1800)
            offset = token["offset"]
            if token["scope"] != identity or type(offset) is not int or offset < 0 or offset >= len(nodes):
                raise tree_changed()
        except (signing.BadSignature, TypeError, KeyError) as exc:
            raise tree_changed() from exc
    stop = offset + TREE_PAGE_SIZE
    next_cursor = signing.dumps({"scope": identity, "offset": stop}, salt=CURSOR_SALT) if stop < len(nodes) else None
    return {"collection_id": collection_id, "nodes": nodes[offset:stop], "next_cursor": next_cursor}


def move_tree_subtree(*, page, target_collection, target_parent_id, before_id, move_ids, actor):
    source_collection_id, source_parent_id = page.collection_id, page.parent_id
    changing_collection = source_collection_id != target_collection.pk
    target_siblings = [node_id for node_id in sibling_ids(target_collection.pk, target_parent_id) if node_id != page.pk]
    if before_id is not None and before_id not in target_siblings:
        raise tree_changed()
    position = target_siblings.index(before_id) if before_id is not None else len(target_siblings)
    target_siblings.insert(position, page.pk)
    now = timezone.now()
    if changing_collection:
        # The root (legacy or collected) and descendants have a single destination scope.
        if source_collection_id is None:
            Page.objects.filter(pk=page.pk).update(collection=target_collection, position=position)
        else:
            Page.objects.filter(pk__in=move_ids).update(collection=target_collection)
    Page.objects.filter(pk=page.pk).update(parent_id=target_parent_id, updated_by=actor, updated_at=now)
    write_sibling_order(target_siblings)
    if source_collection_id is not None and (changing_collection or source_parent_id != target_parent_id):
        write_sibling_order(sibling_ids(source_collection_id, source_parent_id))
