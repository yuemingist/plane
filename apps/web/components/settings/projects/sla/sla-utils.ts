/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type {
  IIssueSLA,
  IProjectSLAPolicy,
  IProjectSLAPolicyInput,
  ISLAClockState,
  TIssuePriorities,
  TSLAClockStatus,
  TSLAStatus,
  TSLATargets,
} from "@plane/types";

export const SLA_PRIORITIES: readonly TIssuePriorities[] = ["urgent", "high", "medium", "low", "none"];

export const SLA_MIN_HOURS = 1;
export const SLA_MAX_HOURS = 8760;

export type TSLAHourField = "response_hours" | "resolution_hours";

export type TSLAHourDrafts = Record<TIssuePriorities, Record<TSLAHourField, string>>;

export type TSLABadgeVariant = "warning" | "success" | "danger" | "neutral";

export const SLA_STATUS_BADGE_VARIANT: Record<TSLAClockStatus, TSLABadgeVariant> = {
  pending: "warning",
  met: "success",
  breached: "danger",
  cancelled: "neutral",
  not_applicable: "neutral",
};

const EMPTY_TARGET_DRAFT = (): Record<TSLAHourField, string> => ({
  response_hours: "",
  resolution_hours: "",
});

export function createDraftsFromPolicy(policy?: IProjectSLAPolicy | null): TSLAHourDrafts {
  const drafts = {} as TSLAHourDrafts;
  for (const priority of SLA_PRIORITIES) {
    const target = policy?.targets?.[priority];
    drafts[priority] = target
      ? {
          response_hours: target.response_hours != null ? String(target.response_hours) : "",
          resolution_hours: target.resolution_hours != null ? String(target.resolution_hours) : "",
        }
      : EMPTY_TARGET_DRAFT();
  }
  return drafts;
}

export function parseSLAHourInput(raw: string): { valid: true; value: number | null } | { valid: false; value: null } {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return { valid: true, value: null };
  }
  if (!/^\d+$/.test(trimmed)) {
    return { valid: false, value: null };
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < SLA_MIN_HOURS || parsed > SLA_MAX_HOURS) {
    return { valid: false, value: null };
  }
  return { valid: true, value: parsed };
}

export function validateAndBuildSLAPolicyPayload(
  enabled: boolean,
  drafts: TSLAHourDrafts
): { ok: true; payload: IProjectSLAPolicyInput } | { ok: false; invalidKeys: Set<string> } {
  const invalidKeys = new Set<string>();
  const targets: TSLATargets = {};

  for (const priority of SLA_PRIORITIES) {
    const row = drafts[priority];
    const responseParsed = parseSLAHourInput(row.response_hours);
    const resolutionParsed = parseSLAHourInput(row.resolution_hours);

    if (!responseParsed.valid) {
      invalidKeys.add(`${priority}.response_hours`);
    }
    if (!resolutionParsed.valid) {
      invalidKeys.add(`${priority}.resolution_hours`);
    }

    targets[priority] = {
      response_hours: responseParsed.value,
      resolution_hours: resolutionParsed.value,
    };
  }

  if (invalidKeys.size > 0) {
    return { ok: false, invalidKeys };
  }

  return {
    ok: true,
    payload: {
      enabled,
      targets,
    },
  };
}

/** Matches backend precedence in apps/api/plane/utils/issue_sla.py: breached > pending > cancelled > met. */
export function deriveOverallSLAStatus(sla: IIssueSLA): TSLAStatus | null {
  const clocks: ISLAClockState[] = [sla.first_response, sla.resolution];
  const statuses = new Set(clocks.map((clock) => clock.status).filter((status) => status !== "not_applicable"));

  if (statuses.has("breached")) return "breached";
  if (statuses.has("pending")) return "pending";
  if (statuses.has("cancelled")) return "cancelled";
  if (statuses.has("met")) return "met";
  return null;
}

export function formatSLATimestamp(iso: string | null | undefined, locale: string): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(locale || undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(date);
  } catch {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(date);
  }
}
