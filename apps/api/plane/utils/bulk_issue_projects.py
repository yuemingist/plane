# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

from collections import defaultdict

from django.db import connection
from django.db.models import Max, Q
from django.utils import timezone

from plane.db import models as db
from plane.db.models.issue import IssueAttachment
from plane.utils.issue_sla import stop_transferred_issue_slas
from plane.utils.uuid import convert_uuid_to_integer


class BulkItemRejected(Exception):
    """A stable, client-facing reason; the affected item or subtree is not saved."""


def lock_project_for_sequence(project_id):
    # Same lock as Issue.save(); acquire after the project mutation lock.
    with connection.cursor() as cursor:
        cursor.execute("SELECT pg_advisory_xact_lock(%s)", [convert_uuid_to_integer(project_id)])


def scoped_issues(project, *, include_hidden=False):
    manager = db.Issue.objects if include_hidden else db.Issue.issue_objects
    return manager.filter(project_id=project.id, workspace_id=project.workspace_id)


def locked_tree(root, source):
    """Lock parents before scanning their descendants (child inserts take an FK lock)."""
    items = [root]
    frontier = [root.id]
    visited = {root.id}
    while frontier:
        children = list(
            db.Issue.objects.select_for_update(of=("self",))
            .filter(parent_id__in=frontier)
            .select_related("state")
            .order_by("id")
        )
        for child in children:
            if (
                child.id in visited
                or child.project_id != source.id
                or child.workspace_id != source.workspace_id
                or child.is_draft
                or (child.state and child.state.group == db.StateGroup.TRIAGE)
            ):
                raise BulkItemRejected("invalid_subtree")
            visited.add(child.id)
        items.extend(children)
        frontier = [child.id for child in children]
    return items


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

    def remapped_links(self, issue_ids):
        scope = {"issue_id__in": issue_ids, "project_id": self.source.id, "workspace_id": self.source.workspace_id}
        assignees, labels = defaultdict(set), defaultdict(set)
        for issue_id, user_id in db.IssueAssignee.objects.filter(**scope, assignee_id__in=self.members).values_list(
            "issue_id", "assignee_id"
        ):
            assignees[issue_id].add(user_id)
        for issue_id, label_name in db.IssueLabel.objects.filter(
            **scope,
            label__deleted_at__isnull=True,
            label__project_id=self.source.id,
            label__workspace_id=self.source.workspace_id,
            label__name__in=self.labels,
        ).values_list("issue_id", "label__name"):
            labels[issue_id].add(self.labels[label_name])
        return assignees, labels

    def write_links(self, items, assignees, labels):
        scope = {"project_id": self.target.id, "workspace_id": self.target.workspace_id, "created_by_id": self.actor.id}
        db.IssueAssignee.objects.bulk_create(
            [db.IssueAssignee(issue_id=new, assignee_id=user, **scope) for old, new in items for user in assignees[old]]
        )
        db.IssueLabel.objects.bulk_create(
            [db.IssueLabel(issue_id=new, label_id=label, **scope) for old, new in items for label in labels[old]]
        )

    def copy(self, item):
        if self.cross_project and has_project_asset_reference(item):
            raise BulkItemRejected("project_asset_reference")
        state, type_id = self.target_fields(item)
        assignees, labels = self.remapped_links([item.id])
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
        self.write_links([(item.id, clone.id)], assignees, labels)
        return clone

    def transfer(self, items):
        ids = [item.id for item in items]
        target_fields = {item.id: self.target_fields(item) for item in items}
        assets = transfer_dependencies(items, self.source)
        stop_transferred_issue_slas(self.source, ids)
        assignees, labels = self.remapped_links(ids)
        sequence = (
            db.IssueSequence.objects.filter(project_id=self.target.id).aggregate(maximum=Max("sequence"))["maximum"]
            or 0
        )
        sort_order = dict(
            scoped_issues(self.target, include_hidden=True)
            .order_by()
            .values("state_id")
            .annotate(maximum=Max("sort_order"))
            .values_list("state_id", "maximum")
        )
        now = timezone.now()
        sequences = []
        for item in items:
            sequence += 1
            state, type_id = target_fields[item.id]
            old_completed_at = item.completed_at
            item.project = self.target
            item.state = state
            item.type_id = type_id
            item.estimate_point_id = None
            item.milestone_id = None
            item.sequence_id = sequence
            item.sort_order = sort_order[state.id] + 10000 if state.id in sort_order else 65535
            sort_order[state.id] = item.sort_order
            item.completed_at = (old_completed_at or now) if state.group == db.StateGroup.COMPLETED else None
            item.updated_by = self.actor
            item.updated_at = now
            sequences.append(
                db.IssueSequence(
                    issue=item,
                    project=self.target,
                    workspace_id=item.workspace_id,
                    sequence=sequence,
                    created_by=self.actor,
                )
            )
        # Keep source sequences reserved, just as with deletion. Never reuse them.
        source_scope = {"issue_id__in": ids, "project_id": self.source.id, "workspace_id": self.source.workspace_id}
        db.IssueSequence.objects.filter(**source_scope).update(issue=None, deleted=True)
        db.IssueSequence.objects.bulk_create(sequences)
        db.Issue.objects.bulk_update(
            items,
            [
                "project",
                "state",
                "type",
                "estimate_point",
                "milestone",
                "sequence_id",
                "sort_order",
                "completed_at",
                "updated_at",
                "updated_by",
            ],
        )
        for model in (db.IssueAssignee, db.IssueLabel, db.CycleIssue, db.ModuleIssue):
            model.objects.filter(**source_scope).delete()
        self.write_links([(item.id, item.id) for item in items], assignees, labels)
        rebind_dependencies(source_scope, assets, self.target, self.members)
        return len(items)


def has_project_asset_reference(item):
    return "/api/assets/v2/workspaces/" in (item.description_html or "") or (
        "/api/assets/v2/workspaces/" in str(item.description_json)
    )


def transfer_dependencies(items, source):
    """Reject the whole subtree before writing if an unsupported dependency would be broken."""
    ids = [item.id for item in items]
    if (
        db.IssueRelation.objects.filter(Q(issue_id__in=ids) | Q(related_issue_id__in=ids))
        .exclude(issue_id__in=ids, related_issue_id__in=ids)
        .exists()
        or db.IssueBlocker.objects.filter(Q(block_id__in=ids) | Q(blocked_by_id__in=ids))
        .exclude(block_id__in=ids, blocked_by_id__in=ids)
        .exists()
    ):
        raise BulkItemRejected("external_issue_relation")
    if (
        db.IntakeIssue.objects.filter(issue_id__in=ids).exists()
        or db.GithubIssueSync.objects.filter(issue_id__in=ids).exists()
    ):
        raise BulkItemRejected("source_project_integration")
    if db.IssuePropertyValue.objects.filter(issue_id__in=ids).exists():
        raise BulkItemRejected("project_property_values")
    if db.IssueRecurrence.objects.filter(template_issue_id__in=ids).exists():
        raise BulkItemRejected("recurrence_template")
    assets = db.FileAsset.objects.filter(Q(issue_id__in=ids) | Q(comment__issue_id__in=ids), is_deleted=False)
    if (
        assets.exclude(
            entity_type=db.FileAsset.EntityTypeContext.ISSUE_ATTACHMENT,
            workspace_id=source.workspace_id,
            project_id=source.id,
        ).exists()
        or any(has_project_asset_reference(item) for item in items)
        or db.IssueComment.objects.filter(issue_id__in=ids)
        .filter(
            Q(comment_html__contains="/api/assets/v2/workspaces/")
            | Q(comment_json__icontains="/api/assets/v2/workspaces/")
            | Q(attachments__len__gt=0)
        )
        .exists()
    ):
        raise BulkItemRejected("project_asset_reference")
    return assets


def rebind_dependencies(scope, assets, target, members):
    ids = scope["issue_id__in"]
    comments = db.IssueComment.objects.filter(**scope)
    db.Description.objects.filter(pk__in=comments.exclude(description_id=None).values("description_id")).update(
        project=target
    )
    db.DescriptionVersion.objects.filter(
        description_id__in=comments.exclude(description_id=None).values("description_id")
    ).update(project=target)
    db.CommentReaction.objects.filter(
        comment_id__in=comments.values("id"), project_id=scope["project_id"], workspace_id=scope["workspace_id"]
    ).update(project=target)
    for model in (
        db.IssueActivity,
        db.IssueComment,
        db.IssueReaction,
        db.IssueLink,
        IssueAttachment,
        db.IssueMention,
        db.IssueTimeLog,
        db.IssueVersion,
        db.IssueDescriptionVersion,
    ):
        model.objects.filter(**scope).update(project=target)
    db.IssueVote.objects.filter(**scope, scope=db.IssueVote.Scope.PROJECT).update(project=target)
    db.IssueVote.objects.filter(**scope, scope=db.IssueVote.Scope.SPACE).delete()
    db.IssueSubscriber.objects.filter(**scope).exclude(subscriber_id__in=members).delete()
    db.IssueSubscriber.objects.filter(**scope).update(project=target)
    db.IssueRelation.objects.filter(**scope, related_issue_id__in=ids).update(project=target)
    db.IssueBlocker.objects.filter(
        block_id__in=ids, blocked_by_id__in=ids, project_id=scope["project_id"], workspace_id=scope["workspace_id"]
    ).update(project=target)
    assets.update(project=target)
