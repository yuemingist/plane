/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
import { APIService } from "@/services/api.service";

export type TVoteValue = 1 | -1;

export type TIssueVoteSummary = {
  upvotes: number;
  downvotes: number;
  my_vote: TVoteValue | null;
};

export const issueVotePath = (workspaceSlug: string, projectId: string, issueId: string) =>
  `/api/workspaces/${workspaceSlug}/projects/${projectId}/issues/${issueId}/vote/`;

export const isVoteForbiddenError = (error: unknown): boolean => {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { status?: number; response?: { status?: number } };
  return (candidate.response?.status ?? candidate.status) === 403;
};

class IssueVoteService extends APIService {
  constructor() {
    super(API_BASE_URL);
  }

  async load(path: string): Promise<TIssueVoteSummary> {
    const { data } = await this.get(path);
    return data as TIssueVoteSummary;
  }

  async cast(path: string, vote: TVoteValue): Promise<TIssueVoteSummary> {
    const { data } = await this.post(path, { vote });
    return data as TIssueVoteSummary;
  }

  async clear(path: string, previous?: TIssueVoteSummary): Promise<TIssueVoteSummary> {
    const response = await this.delete(path);
    const data = response?.data as Partial<TIssueVoteSummary> | undefined;
    if (data && typeof data === "object" && typeof data.upvotes === "number" && typeof data.downvotes === "number") {
      return {
        upvotes: data.upvotes,
        downvotes: data.downvotes,
        my_vote: data.my_vote ?? null,
      };
    }
    return {
      upvotes: Math.max(0, (previous?.upvotes ?? 0) - (previous?.my_vote === 1 ? 1 : 0)),
      downvotes: Math.max(0, (previous?.downvotes ?? 0) - (previous?.my_vote === -1 ? 1 : 0)),
      my_vote: null,
    };
  }
}

export const issueVoteService = new IssueVoteService();
