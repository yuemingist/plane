/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { SegmentedProgressSegment } from "@plane/blocks/progress";
import { PROGRESS_STATE_GROUPS_DETAILS } from "@plane/constants";
import type { IMilestone, IMilestoneProgress, TMilestoneStatus } from "@plane/types";

export const MILESTONE_STATUS_ORDER: TMilestoneStatus[] = ["planned", "active", "completed"];

export type TGroupedMilestones = Record<TMilestoneStatus, IMilestone[]>;

export function groupMilestonesByStatus(milestones: IMilestone[]): TGroupedMilestones {
  const grouped: TGroupedMilestones = {
    planned: [],
    active: [],
    completed: [],
  };

  milestones.forEach((milestone) => {
    const status = MILESTONE_STATUS_ORDER.includes(milestone.status) ? milestone.status : "planned";
    grouped[status].push(milestone);
  });

  return grouped;
}

export function validateMilestoneDates(startDate?: string | null, targetDate?: string | null): boolean {
  if (!startDate || !targetDate) return true;
  return startDate <= targetDate;
}

export function buildProgressSegmentsFromCounts(
  progress: Partial<IMilestoneProgress> | undefined,
  getGroupLabel: (stateGroup: string) => string
): SegmentedProgressSegment[] {
  return PROGRESS_STATE_GROUPS_DETAILS.map((group) => {
    const stateGroup = group.key.replace("_issues", "");
    const value = progress?.[group.key as keyof IMilestoneProgress];
    return {
      id: group.key,
      name: getGroupLabel(stateGroup),
      value: typeof value === "number" ? value : 0,
      color: group.color,
    };
  });
}

export function getMilestoneProgressSummary(progress: Partial<IMilestoneProgress> | undefined) {
  const totalIssues = progress?.total_issues ?? 0;
  const completedIssues = progress?.completed_issues ?? 0;
  const cancelledIssues = progress?.cancelled_issues ?? 0;
  const activeScope = Math.max(totalIssues - cancelledIssues, 0);
  const percentage = activeScope > 0 ? Math.min(100, Math.round((completedIssues / activeScope) * 100)) : 0;

  return {
    totalIssues,
    completedIssues,
    cancelledIssues,
    activeScope,
    percentage,
  };
}
