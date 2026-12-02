/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { format, parseISO, subDays } from "date-fns";
import { orderBy } from "lodash-es";
import type { DateRangeValue } from "@plane/blocks/property-select";
import type { TTimeLogAggregateBucket } from "@plane/types";
import type { TChartPoint } from "@/components/reports/chart-data";

export type TTimeLogDays = 7 | 30 | 90;
export type TTimeLogGrouping = "member" | "day" | "project" | "issue";

export const UNKNOWN_TIME_LOG_MEMBER_ID = "__unknown__";

export type TProjectTimeLogEntry = {
  id: string;
  issueId: string;
  issueName: string;
  issueSequenceId: number;
  projectIdentifier: string;
  memberId: string | null;
  memberName: string;
  date: string;
  durationMinutes: number;
  description: string;
  createdAt: string;
};

export function formatTimeLogDuration(totalMinutes: number, locale: string): string {
  const hourFormatter = new Intl.NumberFormat(locale, { style: "unit", unit: "hour", unitDisplay: "narrow" });
  const minuteFormatter = new Intl.NumberFormat(locale, { style: "unit", unit: "minute", unitDisplay: "narrow" });
  const hours = Math.floor(totalMinutes / 60);
  const remainder = totalMinutes % 60;
  return [hours ? hourFormatter.format(hours) : "", remainder || !hours ? minuteFormatter.format(remainder) : ""]
    .filter(Boolean)
    .join(" ");
}

export function getTimeLogDateRange(days: TTimeLogDays, today = new Date()): { dateFrom: string; dateTo: string } {
  return {
    dateFrom: format(subDays(today, days - 1), "yyyy-MM-dd"),
    dateTo: format(today, "yyyy-MM-dd"),
  };
}

export function getDefaultTimeLogDateRange(days = 30, today = new Date()): DateRangeValue {
  return {
    from: subDays(today, days - 1),
    to: today,
  };
}

export function toApiTimeLogDateRange(range: DateRangeValue): { date_from?: string; date_to?: string } {
  return {
    ...(range.from ? { date_from: format(range.from, "yyyy-MM-dd") } : {}),
    ...(range.to ? { date_to: format(range.to, "yyyy-MM-dd") } : {}),
  };
}

export function fromApiTimeLogDateRange(dateFrom?: string, dateTo?: string): DateRangeValue {
  return {
    from: dateFrom ? parseISO(dateFrom) : null,
    to: dateTo ? parseISO(dateTo) : null,
  };
}

export function aggregateSummaryBucketsToChartData(
  buckets: TTimeLogAggregateBucket[],
  formatDate: (date: string) => string
): TChartPoint[] {
  return orderBy(buckets, [(item) => item.bucket.key ?? ""], ["asc"]).map((item) => {
    const rawKey = item.bucket.key ?? "";
    const label = rawKey ? formatDate(rawKey) : (item.bucket.label ?? "-");
    return {
      id: rawKey || "__none__",
      label,
      value: item.total_minutes,
    };
  });
}
