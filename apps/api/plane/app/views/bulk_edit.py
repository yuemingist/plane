# Copyright (c) 2023-present Plane Software, Inc. and contributors
# SPDX-License-Identifier: AGPL-3.0-only
# See the LICENSE file for details.

"""批量整理（M2 批次二，契约 B）：同项目多选工作项改状态/优先级/负责人/标签。

语义：fields 中出现的字段为整体替换（assignee/label 是替换集合，不是追加）；
引用实体（状态/负责人/标签）先做项目归属校验（不过即 400）；逐项处理，
单项失败（不可见/不存在）不影响其他项。

已知边界（后续批次）：不写 issue_activity 活动留痕、不触发自动化
（批量触发端点另行设计）、不支持归档/删除（沿用既有 bulk-delete/archive 端点）。
"""

import re
from datetime import date

from django.db import transaction

# Third party imports
from rest_framework import status
from rest_framework.response import Response

# Module imports
from plane.app.permissions import ROLE, allow_permission, issue_hidden_from_guest
from plane.app.views.base import BaseAPIView
from plane.db.models import Issue, IssueAssignee, IssueLabel, Label, ProjectMember, State
from plane.utils.exception_logger import log_exception

DATE_FIELDS = ("start_date", "target_date")
ALLOWED_FIELDS = ("state_id", "priority", "assignee_ids", "label_ids", *DATE_FIELDS)
MAX_BULK_ISSUES = 200


class BulkEditIssuesEndpoint(BaseAPIView):
    @allow_permission([ROLE.ADMIN, ROLE.MEMBER, ROLE.GUEST])
    def post(self, request, slug, project_id):
        issue_ids = request.data.get("issue_ids", [])
        fields = request.data.get("fields", {})

        if not isinstance(issue_ids, list) or not issue_ids:
            return Response({"error": "issue_ids is required"}, status=status.HTTP_400_BAD_REQUEST)
        if len(issue_ids) > MAX_BULK_ISSUES:
            return Response(
                {"error": f"issue_ids exceeds the limit of {MAX_BULK_ISSUES}"}, status=status.HTTP_400_BAD_REQUEST
            )
        if not isinstance(fields, dict) or not fields:
            return Response({"error": "fields is required"}, status=status.HTTP_400_BAD_REQUEST)
        unknown = [key for key in fields if key not in ALLOWED_FIELDS]
        if unknown:
            return Response({"error": f"Unknown fields: {', '.join(unknown)}"}, status=status.HTTP_400_BAD_REQUEST)

        dates = {}
        for key in DATE_FIELDS:
            if key not in fields:
                continue
            value = fields[key]
            try:
                if value is not None and (
                    not isinstance(value, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value)
                ):
                    raise ValueError
                dates[key] = None if value is None else date.fromisoformat(value)
            except ValueError:
                return Response(
                    {"error": f"Invalid {key}: expected YYYY-MM-DD or null"}, status=status.HTTP_400_BAD_REQUEST
                )

        # ---- 引用实体项目归属校验（一次失败整批 400，避免半改半错） ----
        state_id = fields.get("state_id")
        if (
            state_id is not None
            and not State.objects.filter(workspace__slug=slug, project_id=project_id, pk=state_id).exists()
        ):
            return Response({"error": "Invalid state_id"}, status=status.HTTP_400_BAD_REQUEST)

        priority = fields.get("priority")
        if priority is not None and priority not in dict(Issue.PRIORITY_CHOICES):
            return Response({"error": "Invalid priority"}, status=status.HTTP_400_BAD_REQUEST)

        assignee_ids = fields.get("assignee_ids")
        if assignee_ids is not None:
            if not isinstance(assignee_ids, list):
                return Response({"error": "assignee_ids must be a list"}, status=status.HTTP_400_BAD_REQUEST)
            valid_assignees = set(
                ProjectMember.objects.filter(
                    workspace__slug=slug, project_id=project_id, is_active=True, member_id__in=assignee_ids
                ).values_list("member_id", flat=True)
            )
            if len(valid_assignees) != len(set(map(str, assignee_ids))):
                return Response(
                    {"error": "assignee_ids contains users who are not active project members"},
                    status=status.HTTP_400_BAD_REQUEST,
                )

        label_ids = fields.get("label_ids")
        if label_ids is not None:
            if not isinstance(label_ids, list):
                return Response({"error": "label_ids must be a list"}, status=status.HTTP_400_BAD_REQUEST)
            valid_labels = set(
                Label.objects.filter(workspace__slug=slug, project_id=project_id, pk__in=label_ids).values_list(
                    "id", flat=True
                )
            )
            if len(valid_labels) != len(set(map(str, label_ids))):
                return Response(
                    {"error": "label_ids contains labels outside the project"}, status=status.HTTP_400_BAD_REQUEST
                )

        issues = {
            str(issue.id): issue
            for issue in Issue.issue_objects.filter(workspace__slug=slug, project_id=project_id, pk__in=issue_ids)
        }

        updated = 0
        failed = []
        # label/assignee 的替换用 per-issue 事务：单项异常回滚该项，不拖垮整批
        for issue_id in dict.fromkeys(str(i) for i in issue_ids):
            issue = issues.get(issue_id)
            if issue is None:
                failed.append({"issue_id": issue_id, "reason": "not_found"})
                continue
            if issue_hidden_from_guest(request, slug, project_id, issue_id):
                failed.append({"issue_id": issue_id, "reason": "forbidden"})
                continue
            try:
                with transaction.atomic():
                    # A concurrent transfer may have moved this item since the batch was fetched.
                    issue = (
                        Issue.issue_objects.select_for_update(of=("self",))
                        .filter(pk=issue.id, project_id=project_id, workspace__slug=slug)
                        .first()
                    )
                    if issue is None:
                        failed.append({"issue_id": issue_id, "reason": "not_found"})
                        continue
                    update_fields = list(dates)
                    for key, value in dates.items():
                        setattr(issue, key, value)
                    if state_id is not None:
                        issue.state_id = state_id
                        update_fields.append("state_id")
                    if priority is not None:
                        issue.priority = priority
                        update_fields.append("priority")
                    if update_fields:
                        issue.updated_by = request.user
                        issue.save(
                            update_fields=[*update_fields, "updated_at", "updated_by"], disable_auto_set_user=True
                        )
                    if assignee_ids is not None:
                        IssueAssignee.objects.filter(issue=issue).delete()
                        IssueAssignee.objects.bulk_create(
                            [
                                IssueAssignee(
                                    issue=issue,
                                    assignee_id=member_id,
                                    project_id=project_id,
                                    workspace_id=issue.workspace_id,
                                )
                                for member_id in dict.fromkeys(assignee_ids)
                            ]
                        )
                    if label_ids is not None:
                        IssueLabel.objects.filter(issue=issue).delete()
                        IssueLabel.objects.bulk_create(
                            [
                                IssueLabel(
                                    issue=issue,
                                    label_id=label_id,
                                    project_id=project_id,
                                    workspace_id=issue.workspace_id,
                                )
                                for label_id in dict.fromkeys(label_ids)
                            ]
                        )
                updated += 1
            except Exception as e:
                log_exception(e)
                failed.append({"issue_id": issue_id, "reason": "update_failed"})

        return Response({"updated": updated, "failed": failed}, status=status.HTTP_200_OK)
