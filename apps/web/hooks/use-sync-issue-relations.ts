/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useRef } from "react";
import type { TGroupedIssues, TSubGroupedIssues } from "@plane/types";
import { useIssueDetail } from "@/hooks/store/use-issue-detail";
import { useIssues } from "@/hooks/store/use-issues";

const RELATION_SYNC_CONCURRENCY = 6;

/**
 * 将分组或平铺的工作项 ID 结构展平为去重后的列表。
 */
export const collectIssueIdsFromGrouped = (
  groupedIssueIds?: TGroupedIssues | TSubGroupedIssues | string[]
): string[] => {
  if (!groupedIssueIds) return [];
  if (Array.isArray(groupedIssueIds)) return groupedIssueIds;

  const collected: string[] = [];
  const seen = new Set<string>();
  const pushUnique = (id: string) => {
    if (id && !seen.has(id)) {
      seen.add(id);
      collected.push(id);
    }
  };

  for (const groupValue of Object.values(groupedIssueIds)) {
    if (Array.isArray(groupValue)) {
      for (const id of groupValue) pushUnique(id);
    } else if (groupValue && typeof groupValue === "object") {
      for (const subGroupValue of Object.values(groupValue)) {
        if (Array.isArray(subGroupValue)) {
          for (const id of subGroupValue) pushUnique(id);
        }
      }
    }
  }
  return collected;
};

/**
 * 为尚未随列表 expand 返回关联关系的布局（周期/模块时间线，或开启了「依赖」列的列表/看板/表格）
 * 按需并发拉取 `issue-relation/`，并写入共享 relationStore。
 */
export const useSyncIssueRelations = (
  workspaceSlug: string | undefined,
  issueIds: string[],
  enabled: boolean
): void => {
  const { issueMap } = useIssues();
  const {
    relation: { getRelationsByIssueId, fetchRelations },
  } = useIssueDetail();
  const attemptedRef = useRef<Set<string>>(new Set());

  const issueIdsKey = issueIds.join(",");

  useEffect(() => {
    if (!enabled || !workspaceSlug || issueIds.length === 0) return;

    let cancelled = false;
    const pending: { issueId: string; projectId: string }[] = [];

    for (const issueId of issueIds) {
      if (attemptedRef.current.has(issueId)) continue;
      if (getRelationsByIssueId(issueId) !== undefined) {
        attemptedRef.current.add(issueId);
        continue;
      }
      const issue = issueMap[issueId];
      if (!issue?.project_id) continue;
      attemptedRef.current.add(issueId);
      pending.push({ issueId, projectId: issue.project_id });
    }

    if (pending.length === 0) return;

    const runBatch = (startIndex: number): Promise<void> => {
      if (cancelled || startIndex >= pending.length) return Promise.resolve();
      const chunk = pending.slice(startIndex, startIndex + RELATION_SYNC_CONCURRENCY);
      return Promise.allSettled(
        chunk.map((item) => fetchRelations(workspaceSlug, item.projectId, item.issueId).catch(() => undefined))
      ).then(() => runBatch(startIndex + RELATION_SYNC_CONCURRENCY));
    };

    void runBatch(0);

    return () => {
      cancelled = true;
    };
    // issueIdsKey 稳定表征可见工作项集合
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, workspaceSlug, issueIdsKey]);
};
