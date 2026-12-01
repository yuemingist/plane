/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { TBulkEditIssuesFailure, TBulkEditIssuesFields, TBulkEditIssuesPayload } from "@plane/types";

/**
 * 构造符合契约 B 的批量编辑请求体。
 * `assignee_ids` / `label_ids` 显式传入 `[]` 时保留以表达整体清空替换语义。
 */
export const buildBulkEditPayload = (issueIds: string[], fields: TBulkEditIssuesFields): TBulkEditIssuesPayload => {
  const uniqueIds = Array.from(new Set(issueIds.filter(Boolean)));
  const cleanedFields: TBulkEditIssuesFields = {};

  if (fields.state_id !== undefined) cleanedFields.state_id = fields.state_id;
  if (fields.priority !== undefined) cleanedFields.priority = fields.priority;
  if (fields.assignee_ids !== undefined) cleanedFields.assignee_ids = Array.from(new Set(fields.assignee_ids));
  if (fields.label_ids !== undefined) cleanedFields.label_ids = Array.from(new Set(fields.label_ids));

  return {
    issue_ids: uniqueIds,
    fields: cleanedFields,
  };
};

export const resolveBulkEditFailureReason = (reason: string, translate: (key: string) => string): string => {
  switch (reason) {
    case "not_found":
      return translate("bulk_operations.toolbar.reasons.not_found");
    case "forbidden":
      return translate("bulk_operations.toolbar.reasons.forbidden");
    case "update_failed":
      return translate("bulk_operations.toolbar.reasons.update_failed");
    default:
      return reason;
  }
};

export const formatBulkEditFailureDetails = (
  failed: TBulkEditIssuesFailure[],
  getIssueDisplayLabel: (issueId: string) => string,
  translate: (key: string) => string
): string =>
  failed
    .map((item) => `${getIssueDisplayLabel(item.issue_id)}: ${resolveBulkEditFailureReason(item.reason, translate)}`)
    .join("；");
