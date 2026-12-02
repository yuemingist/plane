/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { addDays, differenceInCalendarDays, format, parseISO, subDays } from "date-fns";
import { orderBy } from "lodash-es";
import { STATE_GROUPS } from "@plane/constants";
import type {
  TReportAxis,
  TReportBreakdownBucket,
  TReportBucket,
  TReportDateRange,
  TReportSummary,
} from "@plane/types";

export type TReportDays = 7 | 30;
export type TChartPoint = { id: string; label: string; value: number; color?: string };

type Labels = { untyped: string; stateGroup: (group: string) => string; date: (date: string) => string };

export const REPORT_AXES: TReportAxis[] = [
  "project",
  "assignee",
  "cycle",
  "module",
  "state",
  "state_group",
  "priority",
  "type",
];

export function getReportDateRange(days: TReportDays, today = new Date()): TReportDateRange {
  return { date_from: format(subDays(today, days - 1), "yyyy-MM-dd"), date_to: format(today, "yyyy-MM-dd") };
}

export function reportChartData(
  summary: TReportSummary,
  daysOrRange: TReportDays | { date_from?: string; date_to?: string },
  startOrLabels: string | Labels,
  maybeLabels?: Labels
) {
  const labels = (typeof startOrLabels === "string" ? maybeLabels : startOrLabels)!;
  const dateFrom = typeof daysOrRange === "number" ? (startOrLabels as string) : daysOrRange.date_from;
  const dateTo = typeof daysOrRange === "number" ? undefined : daysOrRange.date_to;
  const dayCount =
    typeof daysOrRange === "number"
      ? daysOrRange
      : dateFrom && dateTo
        ? Math.min(366, Math.max(1, differenceInCalendarDays(parseISO(dateTo), parseISO(dateFrom)) + 1))
        : 0;

  const timeByDayMap = new Map(summary.timelog_by_day.map((row) => [row.date, row.total_minutes]));
  const typeLabel = (row: { type_id: string | null; type_name: string | null }) =>
    row.type_id ? row.type_name || labels.untyped : labels.untyped;

  let timeByDay: TChartPoint[] = [];
  if (timeByDayMap.size > 0) {
    if (dateFrom && dayCount > 0) {
      const startDate = parseISO(dateFrom);
      timeByDay = Array.from({ length: dayCount }, (_, offset): TChartPoint => {
        const date = format(addDays(startDate, offset), "yyyy-MM-dd");
        return { id: date, label: labels.date(date), value: timeByDayMap.get(date) ?? 0 };
      });
    } else {
      timeByDay = orderBy(summary.timelog_by_day, ["date"], ["asc"]).map(
        (row): TChartPoint => ({ id: row.date, label: labels.date(row.date), value: row.total_minutes })
      );
    }
  }

  return {
    issuesByType: summary.issues_by_type.map(
      (row): TChartPoint => ({ id: row.type_id ?? "untyped", label: typeLabel(row), value: row.count })
    ),
    issuesByStateGroup: summary.issues_by_state_group.map(
      (row): TChartPoint => ({
        id: row.group,
        label: labels.stateGroup(row.group),
        value: row.count,
        color: Object.values(STATE_GROUPS).find((group) => group.key === row.group)?.color,
      })
    ),
    propertyBreakdowns: summary.property_breakdown.map((row) => ({
      id: row.property_id,
      label: row.property_name,
      values: row.options.map(
        (option): TChartPoint => ({ id: option.option_name, label: option.option_name, value: option.count })
      ),
    })),
    timeByType: summary.timelog_by_type.map(
      (row): TChartPoint => ({ id: row.type_id ?? "untyped", label: typeLabel(row), value: row.total_minutes })
    ),
    timeByDay,
  };
}

export function formatReportBucketLabel(
  axis: TReportAxis,
  bucket: TReportBucket,
  t: (key: string, params?: Record<string, unknown>) => string
): string {
  if (bucket.key === null) {
    return axis === "type" ? t("workspace_reports.untyped") : t("workspace_reports.unassigned_bucket");
  }
  if (axis === "state_group") {
    if (bucket.key === "unassigned") return t("common.none");
    return Object.hasOwn(STATE_GROUPS, bucket.key) ? t(`workspace_projects.state.${bucket.key}`) : bucket.key;
  }
  if (axis === "priority") {
    if (bucket.key === "none") return t("common.none");
    return t(`issue.priority.${bucket.key}`);
  }
  return bucket.label ?? bucket.key;
}

export function toBreakdownDrilldownKey(bucket: TReportBucket): string {
  return bucket.key === null ? "__none__" : bucket.key;
}

export function buildBreakdownChartPoints(
  buckets: TReportBreakdownBucket[],
  axis: TReportAxis,
  t: (key: string, params?: Record<string, unknown>) => string
): TChartPoint[] {
  return buckets.map((row) => ({
    id: toBreakdownDrilldownKey(row.bucket),
    label: formatReportBucketLabel(axis, row.bucket, t),
    value: row.count,
    color:
      axis === "state_group" && row.bucket.key
        ? Object.values(STATE_GROUPS).find((group) => group.key === row.bucket.key)?.color
        : undefined,
  }));
}

export function buildBreakdownMatrix(buckets: TReportBreakdownBucket[]) {
  const rowMap = new Map<string, TReportBucket>();
  const colMap = new Map<string, TReportBucket>();
  const cellCounts = new Map<string, number>();

  for (const item of buckets) {
    const rowKey = toBreakdownDrilldownKey(item.bucket);
    const colBucket = item.bucket2 ?? { key: null, label: null };
    const colKey = toBreakdownDrilldownKey(colBucket);
    if (!rowMap.has(rowKey)) rowMap.set(rowKey, item.bucket);
    if (!colMap.has(colKey)) colMap.set(colKey, colBucket);
    cellCounts.set(`${rowKey}::${colKey}`, item.count);
  }

  return {
    rows: Array.from(rowMap.entries()).map(([key, bucket]) => ({ key, bucket })),
    cols: Array.from(colMap.entries()).map(([key, bucket]) => ({ key, bucket })),
    getCount: (rowKey: string, colKey: string) => cellCounts.get(`${rowKey}::${colKey}`) ?? 0,
  };
}
