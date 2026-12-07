/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type {
  IProjectTemplate,
  IProjectTemplateFeatures,
  IProjectTemplateStateConfig,
  TIssuePriorities,
  TProjectTemplateStateGroup,
} from "@plane/types";

export const PROJECT_TEMPLATE_STATE_GROUPS: readonly TProjectTemplateStateGroup[] = [
  "backlog",
  "unstarted",
  "started",
  "completed",
  "cancelled",
];

export const PROJECT_TEMPLATE_PRIORITIES: readonly TIssuePriorities[] = ["urgent", "high", "medium", "low", "none"];

export const DEFAULT_PROJECT_TEMPLATE_FEATURES: IProjectTemplateFeatures = {
  cycle_view: false,
  module_view: false,
  issue_views_view: false,
  page_view: true,
  intake_view: false,
  is_time_tracking_enabled: false,
  is_milestone_enabled: false,
};

export const DEFAULT_PROJECT_TEMPLATE_STATES: IProjectTemplateStateConfig[] = [
  { name: "Backlog", group: "backlog", color: "#60646C", default: true },
  { name: "Todo", group: "unstarted", color: "#60646C", default: false },
  { name: "In Progress", group: "started", color: "#F59E0B", default: false },
  { name: "Done", group: "completed", color: "#46A758", default: false },
  { name: "Cancelled", group: "cancelled", color: "#9AA4BC", default: false },
];

export function stripHtmlToPreview(html: string | null | undefined, maxLength = 140): string {
  if (!html) return "";
  const text = html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength - 1)}…`;
}

export function isTemplateContentEmpty(html: string | null | undefined): boolean {
  if (!html) return true;
  const text = html
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/[\s\u200b\xa0]+/g, "");
  return text.length === 0;
}

export function countEnabledTemplateFeatures(features: Partial<IProjectTemplateFeatures> | undefined): number {
  if (!features) return 0;
  return Object.values(features).filter(Boolean).length;
}

export function getProjectTemplateSummaryCounts(template: IProjectTemplate) {
  return {
    states: template.states_config?.length ?? 0,
    labels: template.labels_config?.length ?? 0,
    starterItems: template.starter_items_config?.length ?? 0,
    features: countEnabledTemplateFeatures(template.features),
  };
}

export function extractTemplateErrorMessage(error: unknown, fallback: string): string {
  if (!error || typeof error !== "object") return fallback;
  const record = error as Record<string, unknown>;
  if (typeof record.error === "string" && record.error) return record.error;
  if (typeof record.detail === "string" && record.detail) return record.detail;
  for (const val of Object.values(record)) {
    if (Array.isArray(val) && typeof val[0] === "string") return val[0];
    if (typeof val === "string" && val) return val;
  }
  return fallback;
}

export type TProjectTemplateIdempotencyParams = {
  workspaceSlug: string;
  templateId: string;
  name: string;
  identifier: string;
  description: string;
  coverImage: string | null;
  network: 0 | 2;
  projectLead: string | null;
};

export type TIdempotencySessionCache = {
  signature: string;
  key: string;
};

export function generateIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function buildProjectTemplateAttemptSignature(params: TProjectTemplateIdempotencyParams): string {
  return JSON.stringify([
    params.workspaceSlug,
    params.templateId,
    params.name,
    params.identifier,
    params.description,
    params.coverImage,
    params.network,
    params.projectLead,
  ]);
}

export function resolveSessionIdempotencyKey(
  cacheRef: { current: TIdempotencySessionCache | null },
  params: TProjectTemplateIdempotencyParams
): string {
  const signature = buildProjectTemplateAttemptSignature(params);
  if (cacheRef.current && cacheRef.current.signature === signature) {
    return cacheRef.current.key;
  }
  const key = generateIdempotencyKey();
  cacheRef.current = { signature, key };
  return key;
}
