/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
import type {
  IExportData,
  TIssueTimeLog,
  TIssueTimeLogInput,
  TIssueTimeLogRow,
  TIssueTimeLogSummary,
  TIssueTimeLogUpdateInput,
  TReportPage,
  TTimeLogAggregateSummary,
  TTimeLogExportPayload,
  TTimeLogExportQueuedResponse,
  TTimeLogFilterParams,
  TTimeLogGroupBy,
} from "@plane/types";
import { triggerAuthenticatedExportDownload } from "@/helpers/export-download.helper";
import { APIService } from "@/services/api.service";

export type {
  TIssueTimeLog,
  TIssueTimeLogInput,
  TIssueTimeLogRow,
  TIssueTimeLogSummary,
  TIssueTimeLogUpdateInput,
  TTimeLogAggregateSummary,
  TTimeLogExportPayload,
  TTimeLogExportQueuedResponse,
  TTimeLogFilterParams,
  TTimeLogGroupBy,
};

export const issueTimeLogsPath = (workspaceSlug: string, projectId: string, issueId: string) =>
  `/api/workspaces/${workspaceSlug}/projects/${projectId}/work-items/${issueId}/issue-time-logs/`;

export const projectTimeLogsPath = (workspaceSlug: string, projectId: string) =>
  `/api/workspaces/${workspaceSlug}/projects/${projectId}/issue-time-logs/`;

export const workspaceTimeLogsPath = (workspaceSlug: string) => `/api/workspaces/${workspaceSlug}/issue-time-logs/`;

export const workspaceTimeLogExportsPath = (workspaceSlug: string) =>
  `/api/workspaces/${workspaceSlug}/issue-time-logs/exports/`;

export const workspaceTimeLogExportDownloadPath = (workspaceSlug: string, exportId: string) =>
  `/api/workspaces/${workspaceSlug}/issue-time-logs/exports/${exportId}/download/`;

export function serializeTimeLogParams(
  params?: TTimeLogFilterParams & { group_by?: TTimeLogGroupBy; project_id?: string }
): Record<string, string | number> {
  if (!params) return {};
  const query: Record<string, string | number> = {};
  if (params.date_from) query.date_from = params.date_from;
  if (params.date_to) query.date_to = params.date_to;
  if (params.member_ids && params.member_ids.length > 0) query.member_ids = params.member_ids.join(",");
  if (params.project_ids && params.project_ids.length > 0) query.project_ids = params.project_ids.join(",");
  if (params.project_id) query.project_id = params.project_id;
  if (params.group_by) query.group_by = params.group_by;
  if (params.per_page !== undefined) query.per_page = params.per_page;
  if (params.cursor) query.cursor = params.cursor;
  return query;
}

class IssueTimeLogService extends APIService {
  constructor() {
    super(API_BASE_URL);
  }

  async list(path: string, params?: TTimeLogFilterParams): Promise<TIssueTimeLog[]> {
    const query = serializeTimeLogParams(params);
    const { data } = await this.get(path, Object.keys(query).length > 0 ? { params: query } : undefined);
    return data as TIssueTimeLog[];
  }

  async listProjectEntries(
    workspaceSlug: string,
    projectId: string,
    params?: Omit<TTimeLogFilterParams, "project_ids">
  ): Promise<TReportPage<TIssueTimeLogRow>> {
    const query = serializeTimeLogParams(params);
    const { data } = await this.get(
      projectTimeLogsPath(workspaceSlug, projectId),
      Object.keys(query).length > 0 ? { params: query } : undefined
    );
    return data as TReportPage<TIssueTimeLogRow>;
  }

  async getProjectSummary(
    workspaceSlug: string,
    projectId: string,
    params?: Omit<TTimeLogFilterParams, "project_ids"> & { group_by?: TTimeLogGroupBy }
  ): Promise<TTimeLogAggregateSummary> {
    const query = serializeTimeLogParams(params);
    const { data } = await this.get(
      `${projectTimeLogsPath(workspaceSlug, projectId)}summary/`,
      Object.keys(query).length > 0 ? { params: query } : undefined
    );
    return data as TTimeLogAggregateSummary;
  }

  async listWorkspaceEntries(
    workspaceSlug: string,
    params?: TTimeLogFilterParams
  ): Promise<TReportPage<TIssueTimeLogRow>> {
    const query = serializeTimeLogParams(params);
    const { data } = await this.get(
      workspaceTimeLogsPath(workspaceSlug),
      Object.keys(query).length > 0 ? { params: query } : undefined
    );
    return data as TReportPage<TIssueTimeLogRow>;
  }

  async getWorkspaceSummary(
    workspaceSlug: string,
    params?: TTimeLogFilterParams & { group_by?: TTimeLogGroupBy }
  ): Promise<TTimeLogAggregateSummary> {
    const query = serializeTimeLogParams(params);
    const { data } = await this.get(
      `${workspaceTimeLogsPath(workspaceSlug)}summary/`,
      Object.keys(query).length > 0 ? { params: query } : undefined
    );
    return data as TTimeLogAggregateSummary;
  }

  async load(path: string) {
    const [list, summary] = await Promise.all([this.get(path), this.get(`${path}summary/`)]);
    return { entries: list.data as TIssueTimeLog[], summary: summary.data as TIssueTimeLogSummary };
  }

  async add(path: string, data: TIssueTimeLogInput): Promise<TIssueTimeLog> {
    const response = await this.post(path, data);
    return response.data as TIssueTimeLog;
  }

  async update(path: string, timeLogId: string, data: TIssueTimeLogUpdateInput): Promise<TIssueTimeLog> {
    const response = await this.patch(`${path}${timeLogId}/`, data);
    return response.data as TIssueTimeLog;
  }

  async remove(path: string, timeLogId: string) {
    await this.delete(`${path}${timeLogId}/`);
  }

  async createExport(workspaceSlug: string, payload: TTimeLogExportPayload): Promise<TTimeLogExportQueuedResponse> {
    const response = await this.post(workspaceTimeLogExportsPath(workspaceSlug), payload);
    return response.data as TTimeLogExportQueuedResponse;
  }

  async listExports(
    workspaceSlug: string,
    params?: { project_id?: string; per_page?: number; cursor?: string }
  ): Promise<TReportPage<IExportData>> {
    const query = serializeTimeLogParams(params);
    const { data } = await this.get(
      workspaceTimeLogExportsPath(workspaceSlug),
      Object.keys(query).length > 0 ? { params: query } : undefined
    );
    return data as TReportPage<IExportData>;
  }

  async downloadExport(urlOrPath: string, fallbackFilename = "time-logs.zip"): Promise<void> {
    return triggerAuthenticatedExportDownload(this, urlOrPath, fallbackFilename);
  }
}

export const issueTimeLogService = new IssueTimeLogService();
