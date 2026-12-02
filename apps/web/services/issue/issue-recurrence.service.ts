/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
import type {
  IGeneratedRecurrenceIssue,
  IIssueRecurrence,
  IIssueRecurrenceListResponse,
  TIssueRecurrencePayload,
} from "@plane/types";
import { APIService } from "@/services/api.service";

export const issueRecurrencePath = (workspaceSlug: string, projectId: string, issueId: string) =>
  `/api/workspaces/${workspaceSlug}/projects/${projectId}/issues/${issueId}/recurrence/`;

export const issueRecurrenceGeneratedPath = (workspaceSlug: string, projectId: string, issueId: string) =>
  `${issueRecurrencePath(workspaceSlug, projectId, issueId)}generated/`;

export const projectRecurringWorkItemsPath = (workspaceSlug: string, projectId: string) =>
  `/api/workspaces/${workspaceSlug}/projects/${projectId}/recurring-work-items/`;

class IssueRecurrenceService extends APIService {
  constructor() {
    super(API_BASE_URL);
  }

  /**
   * 契约 A：未配置时服务端返回 404，前端视作 null（未设置状态）而非异常。
   */
  async load(path: string): Promise<IIssueRecurrence | null> {
    try {
      const response = await this.get(path);
      return (response?.data as IIssueRecurrence) ?? null;
    } catch (error: any) {
      if (error?.response?.status === 404 || error?.status === 404) {
        return null;
      }
      throw error?.response?.data ?? error;
    }
  }

  async upsert(path: string, payload: TIssueRecurrencePayload): Promise<IIssueRecurrence> {
    const response = await this.put(path, payload);
    return response?.data as IIssueRecurrence;
  }

  async cancel(path: string): Promise<void> {
    await this.delete(path);
  }

  async listGenerated(path: string): Promise<IGeneratedRecurrenceIssue[]> {
    const response = await this.get(path);
    return (response?.data as IGeneratedRecurrenceIssue[]) ?? [];
  }

  async listProjectRecurrences(
    workspaceSlug: string,
    projectId: string,
    params?: { limit?: number; offset?: number }
  ): Promise<IIssueRecurrenceListResponse> {
    const response = await this.get(projectRecurringWorkItemsPath(workspaceSlug, projectId), {
      params: {
        limit: params?.limit ?? 50,
        offset: params?.offset ?? 0,
      },
    });
    return response?.data as IIssueRecurrenceListResponse;
  }
}

export const issueRecurrenceService = new IssueRecurrenceService();
