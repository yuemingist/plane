/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
import { APIService } from "@/services/api.service";

type TType = { type_id: string | null; type_name: string | null };

export type TReportSummary = {
  issues_by_type: (TType & { count: number })[];
  issues_by_state_group: { group: string; count: number }[];
  property_breakdown: {
    property_id: string;
    property_name: string;
    options: { option_name: string; count: number }[];
  }[];
  timelog_by_type: (TType & { total_minutes: number })[];
  timelog_by_day: { date: string; total_minutes: number }[];
};

export type TReportDateRange = { date_from: string; date_to: string };

export const reportSummaryPath = (workspaceSlug: string) => `/api/workspaces/${workspaceSlug}/m2-reports/summary/`;

class WorkspaceReportService extends APIService {
  constructor() {
    super(API_BASE_URL);
  }

  async getSummary(path: string, params: TReportDateRange & { project_id?: string }): Promise<TReportSummary> {
    const { data } = await this.get(path, { params });
    return data;
  }
}

export const workspaceReportService = new WorkspaceReportService();
