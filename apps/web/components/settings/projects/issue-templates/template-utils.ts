/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { IIssueTemplateInput, IIssueTemplatePrefill, TIssuePriorities } from "@plane/types";

export const TEMPLATE_PRIORITIES: readonly TIssuePriorities[] = ["urgent", "high", "medium", "low", "none"];

export type TIssueTemplateFormDraft = {
  name: string;
  description: string;
  is_default: boolean;
  prefill_name: string;
  prefill_description: string;
  prefill_state_id: string;
  prefill_priority: "" | TIssuePriorities;
  prefill_label_ids: string[];
  prefill_assignee_ids: string[];
};

const escapeHtml = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const unescapeBasicHtml = (text: string): string =>
  text
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&");

export function htmlToPlainText(html: string | null | undefined): string {
  if (!html) return "";
  const withBreaks = html
    .replace(/<\/p>\s*<p[^>]*>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(div|li|h[1-6])>/gi, "\n");
  const stripped = withBreaks.replace(/<[^>]+>/g, "");
  return unescapeBasicHtml(stripped).trim();
}

export function plainTextToHtml(text: string): string | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  return trimmed
    .split(/\r?\n/)
    .map((line) => `<p>${escapeHtml(line)}</p>`)
    .join("");
}

export function buildTemplateInput(
  draft: TIssueTemplateFormDraft,
  existingPrefill?: IIssueTemplatePrefill | null
): IIssueTemplateInput {
  const prefill: IIssueTemplatePrefill = {};

  const prefillName = draft.prefill_name.trim();
  if (prefillName) prefill.name = prefillName;

  const descriptionHtml = plainTextToHtml(draft.prefill_description);
  if (descriptionHtml) prefill.description_html = descriptionHtml;

  if (draft.prefill_state_id) prefill.state_id = draft.prefill_state_id;
  if (draft.prefill_priority) prefill.priority = draft.prefill_priority;
  if (draft.prefill_label_ids.length > 0) prefill.label_ids = [...draft.prefill_label_ids];
  if (draft.prefill_assignee_ids.length > 0) prefill.assignee_ids = [...draft.prefill_assignee_ids];

  if (existingPrefill?.type_id) prefill.type_id = existingPrefill.type_id;
  if (existingPrefill?.issue_property_values && Object.keys(existingPrefill.issue_property_values).length > 0) {
    prefill.issue_property_values = existingPrefill.issue_property_values;
  }

  return {
    name: draft.name.trim(),
    description: draft.description.trim(),
    is_default: draft.is_default,
    prefill,
  };
}

export function isTemplateStaleError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: unknown; response?: { data?: { code?: unknown } } };
  return candidate.code === "template_stale" || candidate.response?.data?.code === "template_stale";
}
