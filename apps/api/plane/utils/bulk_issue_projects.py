# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from django.db import connection

from plane.db import models as db
from plane.utils.uuid import convert_uuid_to_integer


class BulkItemRejected(Exception):
    """A stable, client-facing reason; the affected item is not saved."""


def lock_project_for_sequence(project_id):
    # Use Issue.save()'s advisory lock before taking any project row lock.
    with connection.cursor() as cursor:
        cursor.execute("SELECT pg_advisory_xact_lock(%s)", [convert_uuid_to_integer(project_id)])


class ProjectItemMapping:
    def __init__(self, source, target, actor):
        self.source = source
        self.target = target
        self.actor = actor
        self.cross_project = source.id != target.id
        scope = {"project_id": target.id, "workspace_id": target.workspace_id}
        self.states = list(db.State.objects.filter(**scope, is_triage=False).order_by("sequence", "id"))
        self.types = {
            binding.issue_type_id: {state.id for state in binding.states.all()}
            for binding in db.ProjectIssueType.objects.filter(
                **scope,
                issue_type__is_active=True,
                issue_type__deleted_at__isnull=True,
                issue_type__workspace_id=target.workspace_id,
            ).prefetch_related("states")
        }
        self.labels = dict(db.Label.objects.filter(**scope).values_list("name", "id"))
        self.members = set(db.ProjectMember.objects.filter(**scope, is_active=True).values_list("member_id", flat=True))

    def target_fields(self, item):
        type_id = item.type_id if item.type_id in self.types else None
        allowed_states = self.types.get(type_id, set())
        states = [state for state in self.states if not allowed_states or state.id in allowed_states]
        group = item.state.group if item.state else db.StateGroup.BACKLOG
        for candidate in (group, db.StateGroup.BACKLOG):
            state = next((state for state in states if state.group == candidate), None)
            if state:
                return state, type_id
        raise BulkItemRejected("no_target_state")

    def relink(self, old, clone):
        scope = {"issue_id": old.id, "project_id": self.source.id, "workspace_id": self.source.workspace_id}
        assignees = set(
            db.IssueAssignee.objects.filter(**scope, assignee_id__in=self.members).values_list("assignee_id", flat=True)
        )
        labels = {
            self.labels[label_name]
            for label_name in db.IssueLabel.objects.filter(
                **scope,
                label__deleted_at__isnull=True,
                label__project_id=self.source.id,
                label__workspace_id=self.source.workspace_id,
                label__name__in=self.labels,
            ).values_list("label__name", flat=True)
        }
        target = {
            "project_id": self.target.id,
            "workspace_id": self.target.workspace_id,
            "created_by_id": self.actor.id,
        }
        db.IssueAssignee.objects.bulk_create(
            [db.IssueAssignee(issue=clone, assignee_id=user, **target) for user in assignees]
        )
        db.IssueLabel.objects.bulk_create([db.IssueLabel(issue=clone, label_id=label, **target) for label in labels])

    def copy(self, item):
        if self.cross_project and has_project_asset_reference(item):
            raise BulkItemRejected("project_asset_reference")
        state, type_id = self.target_fields(item)
        suffix = "（副本）"
        clone = db.Issue(
            project=self.target,
            state=state,
            type_id=type_id,
            name=item.name[: 255 - len(suffix)] + suffix,
            description_html=item.description_html,
            description_json=item.description_json,
            priority=item.priority,
            start_date=item.start_date,
            target_date=item.target_date,
            point=item.point,
            estimate_point_id=None if self.cross_project else item.estimate_point_id,
        )
        clone.save(created_by_id=self.actor.id)
        self.relink(item, clone)
        return clone


def has_project_asset_reference(item):
    return "/api/assets/v2/workspaces/" in (item.description_html or "") or (
        "/api/assets/v2/workspaces/" in str(item.description_json)
    )
