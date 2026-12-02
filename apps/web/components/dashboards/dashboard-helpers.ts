/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type {
  TCustomDashboardAccess,
  TCustomDashboardColSpan,
  TCustomDashboardMetric,
  TCustomDashboardRowSpan,
  TCustomDashboardWidgetConfig,
  TCustomDashboardWidgetInput,
  TCustomDashboardWidgetType,
  TCustomDashboardWorkItemTableColumn,
  TReportAxis,
  TReportBucket,
  TReportFilterParams,
} from "@plane/types";
import { formatReportBucketLabel } from "@/components/reports/chart-data";
import type { TCustomDashboardApiError } from "@/services/custom-dashboard.service";

export type TTranslateFn = (key: string, params?: Record<string, unknown>) => string;

export const DEFAULT_WORK_ITEM_TABLE_COLUMNS: TCustomDashboardWorkItemTableColumn[] = [
  "project",
  "state",
  "priority",
  "assignees",
  "created_at",
];

export const WIDGET_CHART_PALETTE = [
  "var(--background-color-accent-primary)",
  "#2563eb",
  "#16a34a",
  "#d97706",
  "#dc2626",
  "#7c3aed",
  "#0891b2",
  "#db2777",
];

const COL_SPAN_CLASS_MAP: Record<TCustomDashboardColSpan, string> = {
  4: "col-span-12 md:col-span-6 lg:col-span-4",
  6: "col-span-12 lg:col-span-6",
  12: "col-span-12",
};

const ROW_SPAN_CLASS_MAP: Record<TCustomDashboardRowSpan, string> = {
  1: "min-h-72",
  2: "min-h-[26rem]",
  3: "min-h-[36rem]",
};

export function getDashboardGridColClass(colSpan: TCustomDashboardColSpan): string {
  return COL_SPAN_CLASS_MAP[colSpan] ?? COL_SPAN_CLASS_MAP[6];
}

export function getDashboardGridRowClass(rowSpan: TCustomDashboardRowSpan): string {
  return ROW_SPAN_CLASS_MAP[rowSpan] ?? ROW_SPAN_CLASS_MAP[1];
}

export function canEditDashboard(access?: TCustomDashboardAccess): boolean {
  return access === "owner" || access === "editor";
}

export function canManageDashboardOwnership(access?: TCustomDashboardAccess): boolean {
  return access === "owner";
}

export function localizeDashboardBucket(
  axis: TReportAxis | "created_date" | undefined,
  bucket: TReportBucket,
  t: TTranslateFn
): string {
  if (bucket.key === null || bucket.label === null) {
    return axis === "type" ? t("workspace_reports.untyped") : t("custom_dashboards.unassigned_bucket");
  }
  if (!axis || axis === "created_date") {
    return bucket.label ?? bucket.key;
  }
  return formatReportBucketLabel(axis, bucket, t);
}

export function formatShareBpPercent(shareBp: number): string {
  const pct = (shareBp / 100).toFixed(1).replace(/\.0$/, "");
  return `${pct}%`;
}

export function getWidgetErrorMessage(error: TCustomDashboardApiError, t: TTranslateFn): string {
  if (error.code === "query_too_large") {
    return t("custom_dashboards.errors.query_too_large");
  }
  if (error.code === "query_timeout" || error.status === 503) {
    return t("custom_dashboards.errors.query_timeout");
  }
  if (error.code === "rate_limited" || error.status === 429) {
    return t("custom_dashboards.errors.rate_limited");
  }
  return error.message || t("common.something_went_wrong");
}

export function getMetricLabel(metric: TCustomDashboardMetric | undefined, t: TTranslateFn): string {
  return t(`custom_dashboards.metrics.${metric ?? "issue_count"}`);
}

export function getAxisLabel(axis: TReportAxis | "created_date", t: TTranslateFn): string {
  if (axis === "created_date") {
    return t("custom_dashboards.axes.created_date");
  }
  return t(`workspace_reports.axes.${axis}`);
}

export function buildDefaultWidgetInput(type: TCustomDashboardWidgetType): TCustomDashboardWidgetInput {
  switch (type) {
    case "bar":
      return {
        type: "bar",
        title: "",
        config: { group_by: "state_group", metric: "issue_count", limit: 15 },
      };
    case "line":
      return {
        type: "line",
        title: "",
        config: { group_by: "created_date", interval: "day", metric: "issue_count", limit: 30 },
      };
    case "pie":
      return {
        type: "pie",
        title: "",
        config: { group_by: "priority", metric: "issue_count", variant: "donut", limit: 10 },
      };
    case "counter":
      return {
        type: "counter",
        title: "",
        config: { metric: "issue_count" },
      };
    case "stats":
      return {
        type: "stats",
        title: "",
        config: { group_by: "state", metric: "issue_count", limit: 15 },
      };
    case "2d_table":
      return {
        type: "2d_table",
        title: "",
        config: {
          rows_by: "project",
          columns_by: "state_group",
          metric: "issue_count",
          row_limit: 20,
          column_limit: 10,
        },
      };
    case "work_item_table":
      return {
        type: "work_item_table",
        title: "",
        config: { columns: [...DEFAULT_WORK_ITEM_TABLE_COLUMNS], page_size: 20 },
      };
  }
}

export function hasCompleteDateRange(filters?: TReportFilterParams): boolean {
  return Boolean(filters?.date_from && filters?.date_to);
}

export function hasActiveFilterOverrides(base: TReportFilterParams, current: TReportFilterParams): boolean {
  return JSON.stringify(base) !== JSON.stringify(current);
}

export function sanitizeWidgetConfigForSubmit(
  type: TCustomDashboardWidgetType,
  config: TCustomDashboardWidgetConfig
): TCustomDashboardWidgetConfig {
  if (type === "line") {
    const lineConfig = config as {
      group_by: TReportAxis | "created_date";
      interval?: "day" | "week" | "month";
      metric?: TCustomDashboardMetric;
      limit?: number;
    };
    return {
      group_by: lineConfig.group_by,
      metric: lineConfig.metric ?? "issue_count",
      ...(lineConfig.group_by === "created_date" ? { interval: lineConfig.interval ?? "day" } : {}),
      ...(lineConfig.limit ? { limit: lineConfig.limit } : {}),
    };
  }
  return config;
}
