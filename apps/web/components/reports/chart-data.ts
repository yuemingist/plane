/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { addDays, format, parseISO, subDays } from "date-fns";
import { STATE_GROUPS } from "@plane/constants";
import type { TReportDateRange, TReportSummary } from "@/services/workspace-report.service";

export type TReportDays = 7 | 30;
export type TChartPoint = { id: string; label: string; value: number; color?: string };

type Labels = { untyped: string; stateGroup: (group: string) => string; date: (date: string) => string };

export function getReportDateRange(days: TReportDays, today = new Date()): TReportDateRange {
  return { date_from: format(subDays(today, days - 1), "yyyy-MM-dd"), date_to: format(today, "yyyy-MM-dd") };
}

export function reportChartData(summary: TReportSummary, days: TReportDays, start: string, labels: Labels) {
  const timeByDay = new Map(summary.timelog_by_day.map((row) => [row.date, row.total_minutes]));
  const startDate = parseISO(start);
  const typeLabel = (row: { type_id: string | null; type_name: string | null }) =>
    row.type_id ? row.type_name || labels.untyped : labels.untyped;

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
    timeByDay: timeByDay.size
      ? Array.from({ length: days }, (_, offset): TChartPoint => {
          const date = format(addDays(startDate, offset), "yyyy-MM-dd");
          return { id: date, label: labels.date(date), value: timeByDay.get(date) ?? 0 };
        })
      : [],
  };
}
