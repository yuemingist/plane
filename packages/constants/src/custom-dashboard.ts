/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type {
  TCustomDashboardColSpan,
  TCustomDashboardLineInterval,
  TCustomDashboardMetric,
  TCustomDashboardRowSpan,
  TCustomDashboardScope,
  TCustomDashboardWidgetType,
  TCustomDashboardWorkItemTableColumn,
} from "@plane/types";

export const CUSTOM_DASHBOARD_SCOPES: TCustomDashboardScope[] = ["all", "workspace", "private", "shared"];

export const CUSTOM_DASHBOARD_WIDGET_TYPES: TCustomDashboardWidgetType[] = [
  "bar",
  "line",
  "pie",
  "counter",
  "stats",
  "2d_table",
  "work_item_table",
];

export const CUSTOM_DASHBOARD_METRICS: TCustomDashboardMetric[] = [
  "issue_count",
  "completed_count",
  "started_count",
  "open_count",
];

export const CUSTOM_DASHBOARD_COL_SPANS: TCustomDashboardColSpan[] = [4, 6, 12];

export const CUSTOM_DASHBOARD_ROW_SPANS: TCustomDashboardRowSpan[] = [1, 2, 3];

export const CUSTOM_DASHBOARD_LINE_INTERVALS: TCustomDashboardLineInterval[] = ["day", "week", "month"];

export const CUSTOM_DASHBOARD_TABLE_COLUMNS: TCustomDashboardWorkItemTableColumn[] = [
  "project",
  "state",
  "state_group",
  "priority",
  "assignees",
  "created_at",
  "target_date",
];

export const CUSTOM_DASHBOARD_MAX_WIDGET_CONCURRENCY = 4;
export const CUSTOM_DASHBOARD_MAX_WIDGETS = 20;
