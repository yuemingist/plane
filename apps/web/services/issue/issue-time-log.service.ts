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

export type TIssueTimeLogSummary = {
  total_minutes: number;
  by_day: { date: string; total_minutes: number }[];
  by_member: { member_id: string; display_name: string; total_minutes: number }[];
};

export type TIssueTimeLogRecord = TIssueTimeLog & {
  issueId: string;
  issueName: string;
  issueSequenceId: number;
};

type TProjectIssueRef = { id: string; name: string; sequence_id: number };

type TPaginatedIssuesPayload = {
  results?: TProjectIssueRef[];
  next_cursor?: string;
  next_page_results?: boolean;
};

export const issueTimeLogsPath = (workspaceSlug: string, projectId: string, issueId: string) =>
  `/api/workspaces/${workspaceSlug}/projects/${projectId}/work-items/${issueId}/issue-time-logs/`;

export const projectIssuesListPath = (workspaceSlug: string, projectId: string) =>
  `/api/workspaces/${workspaceSlug}/projects/${projectId}/issues/`;

const TIME_LOG_FETCH_CONCURRENCY = 6;

const mapWithConcurrency = async <T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> => {
  const results = Array.from<R>({ length: items.length });
  let cursor = 0;
  const runNext = async (): Promise<void> => {
    const index = cursor++;
    if (index >= items.length) return;
    results[index] = await fn(items[index]!);
    return runNext();
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, runNext));
  return results;
};

const fetchPaginatedIssues = async (
  fetchPage: (cursor?: string) => Promise<TPaginatedIssuesPayload | TProjectIssueRef[]>,
  cursor?: string,
  page = 0
): Promise<TProjectIssueRef[]> => {
  if (page >= 50) return [];
  const payload = await fetchPage(cursor);
  const pageItems = Array.isArray(payload) ? payload : Array.isArray(payload?.results) ? payload.results : [];
  if (Array.isArray(payload) || !payload?.next_page_results || !payload?.next_cursor) return pageItems;
  const rest = await fetchPaginatedIssues(fetchPage, payload.next_cursor, page + 1);
  return [...pageItems, ...rest];
};

const isAccessOrMissingError = (error: unknown): boolean => {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { status?: number; response?: { status?: number } };
  const status = candidate.response?.status ?? candidate.status;
  return status === 403 || status === 404;
};

class IssueTimeLogService extends APIService {
  constructor() {
    super(API_BASE_URL);
  }

  async list(path: string): Promise<TIssueTimeLog[]> {
    const { data } = await this.get(path);
    return data as TIssueTimeLog[];
  }

  async listProjectEntries(workspaceSlug: string, projectId: string): Promise<TIssueTimeLogRecord[]> {
    const issuesPath = projectIssuesListPath(workspaceSlug, projectId);
    const issues = await fetchPaginatedIssues(async (cursor) => {
      const { data } = await this.get(issuesPath, {
        params: {
          per_page: 1000,
          ...(cursor ? { cursor } : {}),
        },
      });
      return data as TPaginatedIssuesPayload | TProjectIssueRef[];
    });

    if (issues.length === 0) return [];

    const perIssueRecords = await mapWithConcurrency(issues, TIME_LOG_FETCH_CONCURRENCY, async (issue) => {
      try {
        const entries = await this.list(issueTimeLogsPath(workspaceSlug, projectId, issue.id));
        return entries.map((entry) => ({
          id: entry.id,
          duration_minutes: entry.duration_minutes,
          date: entry.date,
          description: entry.description,
          created_by: entry.created_by,
          created_at: entry.created_at,
          issueId: issue.id,
          issueName: issue.name,
          issueSequenceId: issue.sequence_id,
        }));
      } catch (error) {
        if (isAccessOrMissingError(error)) return [];
        throw error;
      }
    });

    return perIssueRecords.flat();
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
