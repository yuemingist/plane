/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { sortBy } from "lodash-es";
import type { IIssueRecurrence, TIssueRecurrencePayload, TRecurrenceFrequency } from "@plane/types";

/** 后端 weekly_by_days 遵循 Python weekday() 语义：0=周一 ... 6=周日 */
export const RECURRENCE_WEEKDAYS = [0, 1, 2, 3, 4, 5, 6] as const;

export type TRecurrenceFormValues = {
  frequency: TRecurrenceFrequency;
  interval: number;
  weekly_by_days: number[];
  monthly_by_date: number | null;
  end_date: string;
};

export const buildInitialRecurrenceFormValues = (existing?: IIssueRecurrence | null): TRecurrenceFormValues => ({
  frequency: existing?.frequency ?? "weekly",
  interval: existing?.interval && existing.interval >= 1 ? existing.interval : 1,
  weekly_by_days: existing?.weekly_by_days ? [...existing.weekly_by_days] : [0],
  monthly_by_date: existing?.monthly_by_date ?? 1,
  end_date: existing?.end_date ?? "",
});

/**
 * 构造符合契约 A 的 PUT 请求体。
 */
export const buildRecurrencePayload = (values: TRecurrenceFormValues, paused = false): TIssueRecurrencePayload => {
  const safeInterval = Math.max(1, Math.floor(Number(values.interval) || 1));
  const payload: TIssueRecurrencePayload = {
    enabled: true,
    paused,
    frequency: values.frequency,
    interval: safeInterval,
    end_date: values.end_date.trim() ? values.end_date.trim() : null,
  };

  if (values.frequency === "weekly") {
    payload.weekly_by_days = sortBy(
      Array.from(new Set(values.weekly_by_days.filter((day) => Number.isInteger(day) && day >= 0 && day <= 6)))
    );
    payload.monthly_by_date = null;
  } else if (values.frequency === "monthly") {
    const rawDay = values.monthly_by_date ?? 1;
    const clampedDay = Math.max(1, Math.min(31, Math.floor(rawDay)));
    payload.monthly_by_date = clampedDay;
    payload.weekly_by_days = [];
  } else {
    payload.weekly_by_days = [];
    payload.monthly_by_date = null;
  }

  return payload;
};

/**
 * 基于既有规则构造暂停/恢复所需的 PUT 请求体。
 */
export const buildTogglePauseRecurrencePayload = (
  rule: IIssueRecurrence,
  nextPaused: boolean
): TIssueRecurrencePayload => buildRecurrencePayload(buildInitialRecurrenceFormValues(rule), nextPaused);

export const formatRecurrenceSummary = (
  rule: IIssueRecurrence,
  translate: (key: string, params?: Record<string, unknown>) => string
): string => {
  const intervalText = translate("issue.recurrence.interval_every", {
    interval: rule.interval,
    unit: translate(`issue.recurrence.units.${rule.frequency}`),
  });

  if (rule.frequency === "weekly" && rule.weekly_by_days && rule.weekly_by_days.length > 0) {
    const days = sortBy(rule.weekly_by_days)
      .map((day) => translate(`issue.recurrence.weekdays.${day}`))
      .join("、");
    return `${intervalText}（${days}）`;
  }

  if (rule.frequency === "monthly" && rule.monthly_by_date) {
    return `${intervalText}（${translate("issue.recurrence.monthly_day_unit", { day: rule.monthly_by_date })}）`;
  }

  return intervalText;
};
