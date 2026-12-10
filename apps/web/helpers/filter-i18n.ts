/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { capitalizeFirstLetter, renderFormattedDate, replaceUnderscoreIfSnakeCase } from "@plane/utils";

type TTranslateFn = (key: string, params?: Record<string, unknown>) => string;

const DATE_FILTER_OPTION_KEY_MAP: Record<string, string> = {
  "1_weeks;after;fromnow": "date_filters.1_week_from_now",
  "2_weeks;after;fromnow": "date_filters.2_weeks_from_now",
  "1_months;after;fromnow": "date_filters.1_month_from_now",
  "2_months;after;fromnow": "date_filters.2_months_from_now",
  "1_weeks;before;fromnow": "date_filters.1_week_ago",
  "2_weeks;before;fromnow": "date_filters.2_weeks_ago",
  "1_months;before;fromnow": "date_filters.1_month_ago",
  "today;custom;custom": "date_filters.today",
  "yesterday;custom;custom": "date_filters.yesterday",
  "last_7_days;custom;custom": "date_filters.last_7_days",
  "last_30_days;custom;custom": "date_filters.last_30_days",
  today: "date_filters.today",
  yesterday: "date_filters.yesterday",
  last_7_days: "date_filters.last_7_days",
  last_30_days: "date_filters.last_30_days",
};

const FILTER_KEY_LABEL_MAP: Record<string, string> = {
  access: "common.filter_labels.access",
  lead: "common.filter_labels.lead",
  members: "common.filter_labels.members",
  created_at: "common.filter_labels.created_date",
  updated_at: "common.filter_labels.last_updated_date",
  created_by: "common.filter_labels.created_by",
  owned_by: "common.filter_labels.created_by",
  start_date: "common.filter_labels.start_date",
  end_date: "common.filter_labels.end_date",
  target_date: "common.filter_labels.target_date",
  due_date: "common.filter_labels.due_date",
  status: "common.filter_labels.status",
  view_type: "common.filter_labels.view_type",
  favorites: "common.filter_labels.favorites",
  assignees: "common.filter_labels.assignees",
};

export function translateSafely(
  t: TTranslateFn,
  key: string,
  fallback: string,
  params?: Record<string, unknown>
): string {
  const result = params ? t(key, { defaultValue: fallback, ...params }) : t(key, { defaultValue: fallback });
  return result && result !== key ? result : fallback;
}

export function getDateFilterOptionLabel(value: string, fallbackName: string, t: TTranslateFn): string {
  const key = DATE_FILTER_OPTION_KEY_MAP[value];
  return key ? translateSafely(t, key, fallbackName) : fallbackName;
}

export function getCustomDateFilterLabel(value: string, t: TTranslateFn, locale?: string): string {
  const dateParts = value.split(";");
  if (dateParts.length < 2) return "";
  const [date, op] = dateParts;
  const formattedDate = renderFormattedDate(date, undefined, locale) ?? date;
  if (op === "after") {
    return translateSafely(t, "common.filter_labels.after_date", `After ${formattedDate}`, { date: formattedDate });
  }
  if (op === "before") {
    return translateSafely(t, "common.filter_labels.before_date", `Before ${formattedDate}`, { date: formattedDate });
  }
  return `${capitalizeFirstLetter(op)} ${formattedDate}`;
}

export function getFilterKeyLabel(filterKey: string, t: TTranslateFn): string {
  const key = FILTER_KEY_LABEL_MAP[filterKey];
  const fallback = replaceUnderscoreIfSnakeCase(filterKey);
  return key ? translateSafely(t, key, fallback) : fallback;
}
