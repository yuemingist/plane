/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
import { APIService } from "@/services/api.service";

export type TIssueTimeLogInput = {
  duration_minutes: number;
  date: string;
  description: string;
};

export type TIssueTimeLog = TIssueTimeLogInput & {
  id: string;
  created_by: string | null;
  created_at: string;
};

type TIssueTimeLogSummary = {
  total_minutes: number;
  by_day: { date: string; total_minutes: number }[];
  by_member: { member_id: string; display_name: string; total_minutes: number }[];
};

export const issueTimeLogsPath = (workspaceSlug: string, projectId: string, issueId: string) =>
  `/api/workspaces/${workspaceSlug}/projects/${projectId}/work-items/${issueId}/issue-time-logs/`;

class IssueTimeLogService extends APIService {
  constructor() {
    super(API_BASE_URL);
  }

  async load(path: string) {
    const [list, summary] = await Promise.all([this.get(path), this.get(`${path}summary/`)]);
    return { entries: list.data as TIssueTimeLog[], summary: summary.data as TIssueTimeLogSummary };
  }

  async add(path: string, data: TIssueTimeLogInput) {
    await this.post(path, data);
  }

  async remove(path: string, timeLogId: string) {
    await this.delete(`${path}${timeLogId}/`);
  }
}

export const issueTimeLogService = new IssueTimeLogService();
