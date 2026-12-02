/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
import type {
  TReportAxis,
  TReportBreakdownParams,
  TReportBreakdownResponse,
  TReportDateRange,
  TReportFilterParams,
  TReportIssueRow,
  TReportPage,
  TReportSummary,
  TReportWorkItemsParams,
} from "@plane/types";
import { APIService } from "@/services/api.service";

export type {
  TReportAxis,
  TReportBreakdownParams,
  TReportBreakdownResponse,
  TReportDateRange,
  TReportFilterParams,
  TReportIssueRow,
  TReportPage,
  TReportSummary,
  TReportWorkItemsParams,
};

export const reportSummaryPath = (workspaceSlug: string) => `/api/workspaces/${workspaceSlug}/m2-reports/summary/`;

export const reportBreakdownPath = (workspaceSlug: string) => `/api/workspaces/${workspaceSlug}/m2-reports/breakdown/`;

export const reportWorkItemsPath = (workspaceSlug: string) => `/api/workspaces/${workspaceSlug}/m2-reports/work-items/`;

export function serializeReportFilterParams(
  params?: TReportFilterParams & {
    project_id?: string;
    group_by?: TReportAxis;
    group_by2?: TReportAxis;
    bucket?: string;
    bucket2?: string;
    per_page?: number;
    cursor?: string;
  }
): Record<string, string | number> {
  if (!params) return {};
  const query: Record<string, string | number> = {};
  const arrayKeys = [
    "project_ids",
    "state_ids",
    "state_groups",
    "priorities",
    "assignee_ids",
    "cycle_ids",
    "module_ids",
    "label_ids",
    "created_by_ids",
  ] as const;

  for (const key of arrayKeys) {
    const val = params[key];
    if (Array.isArray(val) && val.length > 0) {
      query[key] = val.join(",");
    }
  }
  if (params.project_id) query.project_id = params.project_id;
  if (params.date_from) query.date_from = params.date_from;
  if (params.date_to) query.date_to = params.date_to;
  if (params.group_by) query.group_by = params.group_by;
  if (params.group_by2) query.group_by2 = params.group_by2;
  if (params.bucket !== undefined && params.bucket !== "") query.bucket = params.bucket;
  if (params.bucket2 !== undefined && params.bucket2 !== "") query.bucket2 = params.bucket2;
  if (params.per_page !== undefined) query.per_page = params.per_page;
  if (params.cursor) query.cursor = params.cursor;
  return query;
}

class WorkspaceReportService extends APIService {
  constructor() {
    super(API_BASE_URL);
  }

  async getSummary(
    path: string,
    params: (TReportFilterParams & { project_id?: string }) | (TReportDateRange & { project_id?: string })
  ): Promise<TReportSummary> {
    const query = serializeReportFilterParams(params);
    const { data } = await this.get(path, { params: query });
    return data as TReportSummary;
  }

  async getBreakdown(workspaceSlug: string, params: TReportBreakdownParams): Promise<TReportBreakdownResponse> {
    const query = serializeReportFilterParams(params);
    const { data } = await this.get(reportBreakdownPath(workspaceSlug), { params: query });
    return data as TReportBreakdownResponse;
  }

  async getWorkItems(workspaceSlug: string, params: TReportWorkItemsParams): Promise<TReportPage<TReportIssueRow>> {
    const query = serializeReportFilterParams(params);
    const { data } = await this.get(reportWorkItemsPath(workspaceSlug), { params: query });
    return data as TReportPage<TReportIssueRow>;
  }
}

export const workspaceReportService = new WorkspaceReportService();
