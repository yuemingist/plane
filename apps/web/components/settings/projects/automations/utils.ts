/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

export const AUTOMATION_RUN_STATUS_LABELS: Readonly<Record<string, string | undefined>> = {
  pending: "common.pending",
  succeeded: "success",
  failed: "automations.project_rules.run_failed",
  skipped: "automations.project_rules.run_skipped",
};

export const formatAutomationRunStatus = (status: string, t: (key: string) => string): string => {
  const key = Object.hasOwn(AUTOMATION_RUN_STATUS_LABELS, status) ? AUTOMATION_RUN_STATUS_LABELS[status] : undefined;
  return key ? t(key) : status;
};

export const formatAutomationRate = (rate: number | null | undefined): string =>
  rate === null || rate === undefined ? "—" : `${rate}%`;

export const formatAutomationDuration = (durationMs: number | null | undefined): string =>
  durationMs === null || durationMs === undefined ? "—" : `${durationMs} ms`;
