# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from contextlib import contextmanager
from functools import wraps
from inspect import signature

from django.db import connection, transaction

from plane.utils.uuid import convert_uuid_to_integer

# The two-int advisory lock namespace is separate from Issue.save()'s bigint
# sequence lock. Take the scope lock before sequence or row locks.
ISSUE_SCOPE_NAMESPACE = 0x504C4E45


def scope_key(project_id):
    return ISSUE_SCOPE_NAMESPACE, convert_uuid_to_integer(project_id) >> 32


@contextmanager
def exclusive_project_issue_scope(*project_ids):
    with transaction.atomic():
        with connection.cursor() as cursor:
            for key in sorted({scope_key(pid) for pid in project_ids}):
                cursor.execute("SELECT pg_advisory_xact_lock(%s, %s)", key)
        yield


@contextmanager
def shared_project_issue_scope(project_id):
    # Preserve the existing commit boundaries of project writes: these views and tasks
    # enqueue asynchronous work. A session lock serializes against transfer without
    # putting uncommitted writes behind those messages. Needs a session-affine DB connection.
    key = scope_key(project_id)
    if connection.in_atomic_block:
        # If the caller is already atomic, keep the lock until that transaction ends.
        # In particular, don't try to issue an unlock on an aborted transaction.
        with connection.cursor() as cursor:
            cursor.execute("SELECT pg_advisory_xact_lock_shared(%s, %s)", key)
        yield
        return
    with connection.cursor() as cursor:
        cursor.execute("SELECT pg_advisory_lock_shared(%s, %s)", key)
    try:
        yield
    finally:
        with connection.cursor() as cursor:
            cursor.execute("SELECT pg_advisory_unlock_shared(%s, %s)", key)


def lock_task_project_scope(func):
    signature_ = signature(func)

    @wraps(func)
    def wrapped(*args, **kwargs):
        project_id = signature_.bind(*args, **kwargs).arguments["project_id"]
        if project_id is None:
            return func(*args, **kwargs)
        with shared_project_issue_scope(project_id):
            return func(*args, **kwargs)

    return wrapped


class ProjectIssueWriteScopeMixin:
    """A transfer cannot change project ownership between a project's auth/read and write."""

    lock_project_scope = True

    def write_scope_project_id(self, kwargs):
        return kwargs.get("project_id")

    def dispatch(self, request, *args, **kwargs):
        if self.lock_project_scope and request.method in {"POST", "PUT", "PATCH", "DELETE"}:
            project_id = self.write_scope_project_id(kwargs)
            if project_id is not None:
                with shared_project_issue_scope(project_id):
                    return super().dispatch(request, *args, **kwargs)
        return super().dispatch(request, *args, **kwargs)
