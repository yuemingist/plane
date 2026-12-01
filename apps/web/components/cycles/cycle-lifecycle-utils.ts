/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { sortBy } from "lodash-es";
import type { ICycle } from "@plane/types";

export type TBackendCycleStatus = "UPCOMING" | "CURRENT" | "COMPLETED" | "DRAFT";

export function normalizeBackendCycleStatus(status: string | null | undefined): TBackendCycleStatus {
  const normalized = status?.toUpperCase();
  if (normalized === "UPCOMING" || normalized === "CURRENT" || normalized === "COMPLETED") {
    return normalized;
  }
  return "DRAFT";
}

export function hasPlannedCycleDates(cycle: Pick<ICycle, "start_date" | "end_date"> | null | undefined): boolean {
  return Boolean(cycle?.start_date && cycle?.end_date);
}

export function canStartCycle(cycle: ICycle | null | undefined, isEditingAllowed: boolean): boolean {
  if (!cycle || !isEditingAllowed || cycle.archived_at) return false;
  return normalizeBackendCycleStatus(cycle.status) === "UPCOMING" && hasPlannedCycleDates(cycle);
}

export function canCompleteCycle(cycle: ICycle | null | undefined, isEditingAllowed: boolean): boolean {
  if (!cycle || !isEditingAllowed || cycle.archived_at) return false;
  return normalizeBackendCycleStatus(cycle.status) === "CURRENT" && hasPlannedCycleDates(cycle);
}

export function canRolloverCompletedCycle(cycle: ICycle | null | undefined, isEditingAllowed: boolean): boolean {
  if (!cycle || !isEditingAllowed || cycle.archived_at) return false;
  return (
    normalizeBackendCycleStatus(cycle.status) === "COMPLETED" && hasPlannedCycleDates(cycle) && cycle.rollover === null
  );
}

export function getRolloverTargets(
  cycles: ICycle[],
  sourceCycleId: string,
  isParallelCyclesEnabled: boolean
): {
  explicitTargets: ICycle[];
  autoDefaultTarget: ICycle | null;
} {
  const allowedStatuses = new Set<TBackendCycleStatus>(
    isParallelCyclesEnabled ? ["UPCOMING", "CURRENT"] : ["UPCOMING"]
  );

  const explicitTargets = sortBy(
    cycles.filter((cycle) => {
      if (cycle.id === sourceCycleId || cycle.archived_at) return false;
      if (!hasPlannedCycleDates(cycle)) return false;
      return allowedStatuses.has(normalizeBackendCycleStatus(cycle.status));
    }),
    [(cycle) => cycle.start_date ?? "", (cycle) => cycle.id]
  );

  const autoDefaultTarget =
    explicitTargets.find(
      (cycle) => normalizeBackendCycleStatus(cycle.status) === "UPCOMING" && !cycle.manual_started_at
    ) ?? null;

  return {
    explicitTargets,
    autoDefaultTarget,
  };
}

export function extractAPIErrorCode(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const candidate = error as { code?: unknown; response?: { data?: { code?: unknown } } };
  if (typeof candidate.code === "string") return candidate.code;
  if (typeof candidate.response?.data?.code === "string") return candidate.response.data.code;
  return null;
}
