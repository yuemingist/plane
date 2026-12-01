/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { PROGRESS_STATE_GROUPS_DETAILS } from "@plane/constants";
import type { SegmentedProgressSegment } from "@plane/blocks/progress";
import type { ICycle, IProjectDetails } from "@plane/types";

export type TWorkspaceActiveCycleProjectGroup = {
  projectId: string;
  projectDetail: IProjectDetails;
  cycles: ICycle[];
};

export type TWorkspaceActiveCycleProgressSummary = {
  totalIssues: number;
  completedIssues: number;
  cancelledIssues: number;
  activeScope: number;
  percentage: number;
};

const readSnapshotMetric = (cycle: ICycle, key: string): number => {
  const topLevel = cycle[key as keyof ICycle];
  if (typeof topLevel === "number" && Number.isFinite(topLevel)) return topLevel;

  const snapshotValue = cycle.progress_snapshot?.[key as keyof NonNullable<ICycle["progress_snapshot"]>];
  if (typeof snapshotValue === "number" && Number.isFinite(snapshotValue)) return snapshotValue;

  return 0;
};

/**
 * Group workspace active cycles by their project_detail.id (falling back to project_id),
 * preserving the arrival order of projects and cycles.
 */
export function groupActiveCyclesByProject(cycles: ICycle[]): TWorkspaceActiveCycleProjectGroup[] {
  const groupMap = new Map<string, TWorkspaceActiveCycleProjectGroup>();

  cycles.forEach((cycle) => {
    const projectId = cycle.project_detail?.id || cycle.project_id;
    if (!projectId) return;

    const existing = groupMap.get(projectId);
    if (existing) {
      existing.cycles.push(cycle);
      return;
    }

    groupMap.set(projectId, {
      projectId,
      projectDetail: cycle.project_detail ?? { id: projectId },
      cycles: [cycle],
    });
  });

  return Array.from(groupMap.values());
}

/**
 * Build SegmentedProgress segments matching the project active cycle state-group breakdown.
 */
export function buildActiveCycleProgressSegments(
  cycle: ICycle,
  getGroupLabel: (stateGroup: string) => string
): SegmentedProgressSegment[] {
  return PROGRESS_STATE_GROUPS_DETAILS.map((group) => {
    const stateGroup = group.key.replace("_issues", "");
    return {
      id: group.key,
      name: getGroupLabel(stateGroup),
      value: readSnapshotMetric(cycle, group.key),
      color: group.color,
    };
  });
}

/**
 * Compute completion ratio & percentage against active cycle scope (excluding cancelled work items).
 */
export function getActiveCycleProgressSummary(cycle: ICycle): TWorkspaceActiveCycleProgressSummary {
  const totalIssues = readSnapshotMetric(cycle, "total_issues");
  const completedIssues = readSnapshotMetric(cycle, "completed_issues");
  const cancelledIssues = readSnapshotMetric(cycle, "cancelled_issues");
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
