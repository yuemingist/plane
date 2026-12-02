/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

export type TReportGroup = "backlog" | "unstarted" | "started" | "completed" | "cancelled" | "unassigned";

export type TReportPriority = "urgent" | "high" | "medium" | "low" | "none";

export type TReportAxis = "project" | "assignee" | "cycle" | "module" | "state" | "state_group" | "priority" | "type";

export type TReportBucket = {
  key: string | null;
  label: string | null;
};

export type TReportPage<T> = {
  results: T[];
  next_cursor: string | null;
};

export type TReportFilterParams = {
  project_ids?: string[];
  state_ids?: string[];
  state_groups?: TReportGroup[];
  priorities?: TReportPriority[];
  assignee_ids?: string[];
  cycle_ids?: string[];
  module_ids?: string[];
  label_ids?: string[];
  created_by_ids?: string[];
  date_from?: string;
  date_to?: string;
};

export type TReportDateRange = {
  date_from: string;
  date_to: string;
};

type TReportTypeRef = {
  type_id: string | null;
  type_name: string | null;
};

export type TReportSummary = {
  issues_by_type: (TReportTypeRef & { count: number })[];
  issues_by_state_group: { group: string; count: number }[];
  property_breakdown: {
    property_id: string;
    property_name: string;
    options: { option_name: string; count: number }[];
  }[];
  timelog_by_type: (TReportTypeRef & { total_minutes: number })[];
  timelog_by_day: { date: string; total_minutes: number }[];
};

export type TReportBreakdownBucket = {
  bucket: TReportBucket;
  bucket2?: TReportBucket;
  count: number;
};

export type TReportBreakdownResponse = TReportPage<TReportBreakdownBucket> & {
  group_by: TReportAxis;
  group_by2: TReportAxis | null;
  total_count: number;
};

export type TReportBreakdownParams = TReportFilterParams & {
  group_by: TReportAxis;
  group_by2?: TReportAxis;
  per_page?: number;
  cursor?: string;
};

export type TReportIssueRow = {
  id: string;
  project_id: string;
  project_name: string;
  identifier: string;
  name: string;
  state_id: string | null;
  state_name: string | null;
  state_group: TReportGroup;
  priority: TReportPriority;
  assignee_ids: string[];
  created_at: string;
  target_date: string | null;
  archived_at: string | null;
};

export type TReportWorkItemsParams = TReportFilterParams & {
  group_by: TReportAxis;
  bucket: string;
  group_by2?: TReportAxis;
  bucket2?: string;
  per_page?: number;
  cursor?: string;
};

// Time tracking (R07)
export type TIssueTimeLogInput = {
  duration_minutes: number;
  date: string;
  description: string;
};

export type TIssueTimeLogUpdateInput = Partial<TIssueTimeLogInput>;

export type TIssueTimeLog = TIssueTimeLogInput & {
  id: string;
  created_by: string | null;
  created_at: string;
};

export type TIssueTimeLogSummary = {
  total_minutes: number;
  by_day: { date: string; total_minutes: number }[];
  by_member: { member_id: string | null; display_name: string | null; total_minutes: number }[];
};

export type TIssueTimeLogRow = TIssueTimeLog & {
  project_id: string;
  project_name: string;
  issue_id: string;
  issue_identifier: string;
  issue_name: string;
  created_by_display_name: string | null;
};

export type TTimeLogGroupBy = "project" | "member" | "day" | "issue";

export type TTimeLogFilterParams = {
  date_from?: string;
  date_to?: string;
  member_ids?: string[];
  project_ids?: string[];
  per_page?: number;
  cursor?: string;
};

export type TTimeLogAggregateBucket = {
  bucket: TReportBucket;
  total_minutes: number;
  entry_count: number;
};

export type TTimeLogAggregateSummary = {
  total_minutes: number;
  total_entries: number;
  group_by: TTimeLogGroupBy;
  buckets: TReportPage<TTimeLogAggregateBucket>;
};

export type TTimeLogExportPayload = {
  provider: "csv" | "xlsx";
  project_ids?: string[];
  member_ids?: string[];
  date_from?: string;
  date_to?: string;
  locale?: "en" | "zh-CN";
};

export type TTimeLogExportQueuedResponse = {
  message: string;
  export_id: string;
  status: "queued";
};
