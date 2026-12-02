/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { TReportAxis, TReportBucket, TReportFilterParams, TReportIssueRow, TReportPage } from "./reports";

export type TCustomDashboardVisibility = "private" | "workspace";

export type TCustomDashboardAccess = "owner" | "editor" | "viewer";

export type TCustomDashboardScope = "all" | "workspace" | "private" | "shared";

export type TCustomDashboardColSpan = 4 | 6 | 12;

export type TCustomDashboardRowSpan = 1 | 2 | 3;

export type TCustomDashboardGridItem = {
  widget_id: string;
  order: number;
  x: number;
  y: number;
  col_span: TCustomDashboardColSpan;
  row_span: TCustomDashboardRowSpan;
};

export type TCustomDashboardGrid = {
  version: 1;
  columns: 12;
  items: TCustomDashboardGridItem[];
};

export type TCustomDashboardGridInputItem = {
  widget_id: string;
  col_span: TCustomDashboardColSpan;
  row_span: TCustomDashboardRowSpan;
};

export type TCustomDashboardShare = {
  user_id: string;
  role: "viewer" | "editor";
};

export type TCustomDashboardSharesResponse = {
  shares: TCustomDashboardShare[];
  revision: number;
};

export type TCustomDashboardWidgetType = "bar" | "line" | "pie" | "counter" | "stats" | "2d_table" | "work_item_table";

export type TCustomDashboardMetric = "issue_count" | "completed_count" | "started_count" | "open_count";

export type TCustomDashboardLineInterval = "day" | "week" | "month";

export type TCustomDashboardWorkItemTableColumn =
  | "project"
  | "state"
  | "state_group"
  | "priority"
  | "assignees"
  | "created_at"
  | "target_date";

export type TBarWidgetConfig = {
  group_by: TReportAxis;
  metric?: TCustomDashboardMetric;
  limit?: number;
};

export type TLineWidgetConfig = {
  group_by: TReportAxis | "created_date";
  interval?: TCustomDashboardLineInterval;
  metric?: TCustomDashboardMetric;
  limit?: number;
};

export type TPieWidgetConfig = {
  group_by: TReportAxis;
  metric?: TCustomDashboardMetric;
  variant?: "pie" | "donut";
  limit?: number;
};

export type TCounterWidgetConfig = {
  metric?: TCustomDashboardMetric;
};

export type TStatsWidgetConfig = {
  group_by?: TReportAxis;
  metric?: TCustomDashboardMetric;
  limit?: number;
};

export type T2DTableWidgetConfig = {
  rows_by: TReportAxis;
  columns_by: TReportAxis;
  metric?: TCustomDashboardMetric;
  row_limit?: number;
  column_limit?: number;
};

export type TWorkItemTableWidgetConfig = {
  columns?: TCustomDashboardWorkItemTableColumn[];
  page_size?: number;
};

export type TCustomDashboardWidgetConfig =
  | TBarWidgetConfig
  | TLineWidgetConfig
  | TPieWidgetConfig
  | TCounterWidgetConfig
  | TStatsWidgetConfig
  | T2DTableWidgetConfig
  | TWorkItemTableWidgetConfig;

export type TCustomDashboardWidget =
  | { id: string; type: "bar"; title: string; config: TBarWidgetConfig; filters: TReportFilterParams }
  | { id: string; type: "line"; title: string; config: TLineWidgetConfig; filters: TReportFilterParams }
  | { id: string; type: "pie"; title: string; config: TPieWidgetConfig; filters: TReportFilterParams }
  | { id: string; type: "counter"; title: string; config: TCounterWidgetConfig; filters: TReportFilterParams }
  | { id: string; type: "stats"; title: string; config: TStatsWidgetConfig; filters: TReportFilterParams }
  | { id: string; type: "2d_table"; title: string; config: T2DTableWidgetConfig; filters: TReportFilterParams }
  | {
      id: string;
      type: "work_item_table";
      title: string;
      config: TWorkItemTableWidgetConfig;
      filters: TReportFilterParams;
    };

export type TCustomDashboardWidgetInput =
  | { type: "bar"; title: string; config: TBarWidgetConfig; filters?: TReportFilterParams }
  | { type: "line"; title: string; config: TLineWidgetConfig; filters?: TReportFilterParams }
  | { type: "pie"; title: string; config: TPieWidgetConfig; filters?: TReportFilterParams }
  | { type: "counter"; title: string; config: TCounterWidgetConfig; filters?: TReportFilterParams }
  | { type: "stats"; title: string; config: TStatsWidgetConfig; filters?: TReportFilterParams }
  | { type: "2d_table"; title: string; config: T2DTableWidgetConfig; filters?: TReportFilterParams }
  | { type: "work_item_table"; title: string; config: TWorkItemTableWidgetConfig; filters?: TReportFilterParams };

export type TCustomDashboardWidgetPatchInput = {
  title?: string;
  config?: TCustomDashboardWidgetConfig;
  filters?: TReportFilterParams;
};

export type TWidgetSeriesPoint = {
  bucket: TReportBucket;
  value: number;
};

export type TWidgetSeriesData = {
  points: TWidgetSeriesPoint[];
  total_value: number;
  truncated: boolean;
};

export type TCounterWidgetData = {
  value: number;
};

export type TStatsWidgetGroup = {
  bucket: TReportBucket;
  value: number;
  share_bp: number;
};

export type TStatsWidgetData = {
  total_value: number;
  groups: TStatsWidgetGroup[];
  truncated: boolean;
};

export type T2DTableWidgetCell = {
  row_key: string | null;
  column_key: string | null;
  value: number;
};

export type T2DTableWidgetData = {
  rows: TWidgetSeriesPoint[];
  columns: TWidgetSeriesPoint[];
  cells: T2DTableWidgetCell[];
  total_value: number;
  truncated: boolean;
};

export type TWorkItemTableWidgetData = TReportPage<TReportIssueRow>;

export type TWidgetDataResponse =
  | { widget_id: string; type: "bar" | "line" | "pie"; revision: number; data: TWidgetSeriesData }
  | { widget_id: string; type: "counter"; revision: number; data: TCounterWidgetData }
  | { widget_id: string; type: "stats"; revision: number; data: TStatsWidgetData }
  | { widget_id: string; type: "2d_table"; revision: number; data: T2DTableWidgetData }
  | { widget_id: string; type: "work_item_table"; revision: number; data: TWorkItemTableWidgetData };

export type TCustomDashboardCard = {
  id: string;
  name: string;
  description: string;
  visibility: TCustomDashboardVisibility;
  owner_id: string;
  project_ids: string[];
  my_access: TCustomDashboardAccess;
  revision: number;
  created_at: string;
  updated_at: string;
};

export type TCustomDashboardDetail = TCustomDashboardCard & {
  filters: TReportFilterParams;
  layout: TCustomDashboardGrid;
  widgets: TCustomDashboardWidget[];
};

export type TCustomDashboardCreatePayload = {
  name: string;
  description?: string;
  project_ids: string[];
  filters?: TReportFilterParams;
  visibility?: TCustomDashboardVisibility;
};

export type TCustomDashboardUpdatePayload = Partial<TCustomDashboardCreatePayload>;
