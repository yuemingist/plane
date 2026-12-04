/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
import type {
  TCreatedPageWorkItem,
  TCreatePageWorkItem,
  TLiveTokenResponse,
  TPageEmbedRef,
  TPageEmbedRefKind,
  TPageWorkItemLink,
  TResolvedPageEmbedRef,
  TWorkItemPageLink,
  TPageAccessChangeStatus,
  TPageComment,
  TPageCommentSelection,
  TPageCommentState,
  TPageCommentThread,
  TPageSharingResponse,
  TPageSubscriber,
  TPageSubscriptionResponse,
  TPageVersion,
  TWikiCollectionProjection,
  TWikiCursorPage,
  TWikiExportCreatePayload,
  TWikiExportJob,
  TWikiPageDetail,
  TWikiPageLabel,
  TWikiPageListItem,
  TWikiPageView,
  TWikiShareMember,
  TWikiShareRole,
  TWikiVersionDiffResponse,
} from "@plane/types";
import { triggerAuthenticatedExportDownload } from "@/helpers/export-download.helper";
import { APIService } from "@/services/api.service";

export type TWikiPagesListParams = {
  view?: TWikiPageView;
  project_id?: string;
  collection_id?: string;
  q?: string;
  label_ids?: string[];
  cursor?: string;
};

export type TCreateCommentThreadPayload = {
  kind: "page" | "inline";
  body: string;
  selection?: TPageCommentSelection;
};

export class AccessChangePendingTimeoutError extends Error {
  operationId: string;

  constructor(operationId: string) {
    super(`Page access change ${operationId} is still pending`);
    this.name = "AccessChangePendingTimeoutError";
    this.operationId = operationId;
  }
}

const MAX_RETRY_AFTER_MS = 10_000;

function readHeaderValue(headers: unknown, name: string): string | undefined {
  if (!headers || typeof headers !== "object") return undefined;
  const maybeGetter = headers as { get?: (key: string) => unknown };
  if (typeof maybeGetter.get === "function") {
    const val = maybeGetter.get(name) ?? maybeGetter.get(name.toLowerCase());
    if (typeof val === "string") return val;
  }
  const record = headers as Record<string, unknown>;
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(record)) {
    if (key.toLowerCase() === target && (typeof value === "string" || typeof value === "number")) {
      return String(value);
    }
  }
  return undefined;
}

export function parseRetryAfterMs(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(Math.round(seconds * 1000), MAX_RETRY_AFTER_MS);
    }
  }
  const targetMs = Date.parse(trimmed);
  if (Number.isFinite(targetMs)) {
    return Math.min(Math.max(0, targetMs - Date.now()), MAX_RETRY_AFTER_MS);
  }
  return undefined;
}

export function extractWikiApiError(error: unknown): {
  status?: number;
  code?: string;
  message?: string;
  requiredSchemaVersion?: number;
  retryAfterMs?: number;
} {
  if (!error || typeof error !== "object") return {};
  const err = error as {
    status?: number;
    code?: string;
    message?: string;
    headers?: unknown;
    data?: { code?: string; message?: string; detail?: string };
    response?: {
      status?: number;
      headers?: unknown;
      data?: { code?: string; message?: string; detail?: string; error?: string; required_schema_version?: number };
    };
  };
  const required = err.response?.data?.required_schema_version;
  const retryAfterRaw =
    readHeaderValue(err.response?.headers, "retry-after") ?? readHeaderValue(err.headers, "retry-after");
  return {
    status: err.response?.status ?? err.status,
    requiredSchemaVersion:
      typeof required === "number" && Number.isSafeInteger(required) && required > 0 ? required : undefined,
    retryAfterMs: parseRetryAfterMs(retryAfterRaw),
    code: err.response?.data?.code ?? err.data?.code ?? err.code,
    message:
      err.response?.data?.message ??
      err.response?.data?.detail ??
      err.response?.data?.error ??
      err.data?.message ??
      err.message,
  };
}

export function isWikiCursorResetError(error: unknown): boolean {
  const { status, code } = extractWikiApiError(error);
  return (status === 409 && code === "wiki_tree_changed") || (status === 400 && code === "invalid_cursor");
}

export function isWikiAclPendingError(error: unknown): boolean {
  const { status, code } = extractWikiApiError(error);
  return status === 503 || code === "page_acl_pending";
}

class WorkspaceWikiService extends APIService {
  constructor() {
    super(API_BASE_URL);
  }

  private workspaceBase(workspaceSlug: string) {
    return `/api/workspaces/${workspaceSlug}`;
  }

  async fetchLiveToken(workspaceSlug: string, pageId: string, signal?: AbortSignal): Promise<TLiveTokenResponse> {
    const { data } = await this.post(
      `${this.workspaceBase(workspaceSlug)}/pages/${pageId}/live-token/`,
      { schema_version: 2 },
      { signal }
    );
    return data as TLiveTokenResponse;
  }

  async listPageWorkItemLinks(workspaceSlug: string, pageId: string, cursor?: string) {
    const { data } = await this.get(`${this.workspaceBase(workspaceSlug)}/pages/${pageId}/work-item-links/`, {
      params: { cursor },
    });
    return data as TWikiCursorPage<TPageWorkItemLink>;
  }

  async linkPageWorkItem(workspaceSlug: string, pageId: string, issueId: string) {
    await this.post(`${this.workspaceBase(workspaceSlug)}/pages/${pageId}/work-item-links/`, { issue_id: issueId });
  }

  async unlinkPageWorkItem(workspaceSlug: string, pageId: string, issueId: string) {
    await this.delete(`${this.workspaceBase(workspaceSlug)}/pages/${pageId}/work-item-links/${issueId}/`);
  }

  async listWorkItemPageLinks(workspaceSlug: string, projectId: string, issueId: string, cursor?: string) {
    const { data } = await this.get(
      `${this.workspaceBase(workspaceSlug)}/projects/${projectId}/issues/${issueId}/page-links/`,
      { params: { cursor } }
    );
    return data as TWikiCursorPage<TWorkItemPageLink>;
  }

  async registerEmbedRef(workspaceSlug: string, pageId: string, kind: TPageEmbedRefKind, targetId: string) {
    const { data } = await this.post(`${this.workspaceBase(workspaceSlug)}/pages/${pageId}/embed-refs/`, {
      kind,
      target_id: targetId,
    });
    return data as TPageEmbedRef;
  }

  async resolveEmbedRefs(workspaceSlug: string, pageId: string, refIds: string[]) {
    const { data } = await this.post(`${this.workspaceBase(workspaceSlug)}/pages/${pageId}/embed-refs/resolve/`, {
      ref_ids: refIds,
    });
    return (data as { results: TResolvedPageEmbedRef[] }).results;
  }

  async createWorkItemFromSelection(
    workspaceSlug: string,
    pageId: string,
    payload: TCreatePageWorkItem,
    key: string,
    signal?: AbortSignal
  ) {
    const { data } = await this.post(
      `${this.workspaceBase(workspaceSlug)}/pages/${pageId}/work-items/from-selection/`,
      payload,
      { headers: { "Idempotency-Key": key }, signal }
    );
    return data as TCreatedPageWorkItem;
  }

  async fetchAccessChange(workspaceSlug: string, operationId: string): Promise<TPageAccessChangeStatus> {
    const { data } = await this.get(`${this.workspaceBase(workspaceSlug)}/page-access-changes/${operationId}/`);
    return data as TPageAccessChangeStatus;
  }

  async waitForAccessChange(
    workspaceSlug: string,
    operationId: string,
    options: { maxAttempts?: number; intervalMs?: number } = {}
  ): Promise<TPageAccessChangeStatus> {
    const maxAttempts = options.maxAttempts ?? 24;
    const intervalMs = options.intervalMs ?? 500;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      // oxlint-disable-next-line no-await-in-loop
      const result = await this.fetchAccessChange(workspaceSlug, operationId);
      if (result.status === "applied") {
        return result;
      }
      // oxlint-disable-next-line no-await-in-loop
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
    throw new AccessChangePendingTimeoutError(operationId);
  }

  async settleMaybePendingResponse<T>(
    workspaceSlug: string,
    response: { status: number; data: T | TPageAccessChangeStatus }
  ): Promise<T | undefined> {
    if (response.status === 202) {
      const pending = response.data as Partial<TPageAccessChangeStatus> | undefined;
      if (pending?.operation_id) {
        await this.waitForAccessChange(workspaceSlug, pending.operation_id);
      }
      return undefined;
    }
    return response.data as T;
  }

  async listPages(
    workspaceSlug: string,
    params: TWikiPagesListParams = {},
    signal?: AbortSignal
  ): Promise<TWikiCursorPage<TWikiPageListItem>> {
    const search = new URLSearchParams();
    if (params.view) search.set("view", params.view);
    if (params.project_id) search.set("project_id", params.project_id);
    if (params.collection_id) search.set("collection_id", params.collection_id);
    if (params.q && params.q.trim()) search.set("q", params.q.trim().slice(0, 100));
    if (params.cursor) search.set("cursor", params.cursor);
    if (params.label_ids && params.label_ids.length > 0) {
      for (const labelId of params.label_ids) {
        search.append("label_id", labelId);
      }
    }
    const qs = search.toString();
    const url = `${this.workspaceBase(workspaceSlug)}/wiki/pages/${qs ? `?${qs}` : ""}`;
    const { data } = await this.get(url, signal ? { signal } : {});
    return data as TWikiCursorPage<TWikiPageListItem>;
  }

  async listCollections(
    workspaceSlug: string,
    params: { project_id?: string; cursor?: string } = {},
    signal?: AbortSignal
  ): Promise<TWikiCursorPage<TWikiCollectionProjection>> {
    const query: Record<string, string> = {};
    if (params.project_id) query.project_id = params.project_id;
    if (params.cursor) query.cursor = params.cursor;
    const config = signal ? { params: query, signal } : { params: query };
    const { data } = await this.get(`${this.workspaceBase(workspaceSlug)}/wiki/collections/`, config);
    return data as TWikiCursorPage<TWikiCollectionProjection>;
  }

  async fetchPageDetail(workspaceSlug: string, pageId: string, signal?: AbortSignal): Promise<TWikiPageDetail> {
    const { data } = await this.get(`${this.workspaceBase(workspaceSlug)}/pages/${pageId}/`, { signal });
    return data as TWikiPageDetail;
  }

  async listLabelsPage(
    workspaceSlug: string,
    params: { cursor?: string } = {},
    signal?: AbortSignal
  ): Promise<TWikiCursorPage<TWikiPageLabel>> {
    const query: Record<string, string> = {};
    if (params.cursor) query.cursor = params.cursor;
    const config = signal ? { params: query, signal } : { params: query };
    const { data } = await this.get(`${this.workspaceBase(workspaceSlug)}/wiki/page-labels/`, config);
    if (Array.isArray(data)) {
      return { results: data as TWikiPageLabel[], next_cursor: null };
    }
    const page = data as { results?: TWikiPageLabel[]; next_cursor?: string | null } | undefined;
    return {
      results: (page?.results ?? []) as TWikiPageLabel[],
      next_cursor: page?.next_cursor ?? null,
    };
  }

  async listLabels(workspaceSlug: string): Promise<TWikiPageLabel[]> {
    const page = await this.listLabelsPage(workspaceSlug);
    return page.results;
  }

  async createLabel(workspaceSlug: string, payload: { name: string; color: string }): Promise<TWikiPageLabel> {
    const { data } = await this.post(`${this.workspaceBase(workspaceSlug)}/wiki/page-labels/`, payload);
    return data as TWikiPageLabel;
  }

  async updateLabel(
    workspaceSlug: string,
    labelId: string,
    payload: { name?: string; color?: string }
  ): Promise<TWikiPageLabel> {
    const { data } = await this.patch(`${this.workspaceBase(workspaceSlug)}/wiki/page-labels/${labelId}/`, payload);
    return data as TWikiPageLabel;
  }

  async deleteLabel(workspaceSlug: string, labelId: string): Promise<void> {
    await this.delete(`${this.workspaceBase(workspaceSlug)}/wiki/page-labels/${labelId}/`);
  }

  async replacePageLabels(workspaceSlug: string, pageId: string, labelIds: string[]): Promise<{ label_ids: string[] }> {
    const { data } = await this.put(`${this.workspaceBase(workspaceSlug)}/pages/${pageId}/labels/`, {
      label_ids: labelIds,
    });
    return data as { label_ids: string[] };
  }

  async getPageSharing(workspaceSlug: string, pageId: string): Promise<TPageSharingResponse> {
    const { data } = await this.get(`${this.workspaceBase(workspaceSlug)}/pages/${pageId}/sharing/`);
    return data as TPageSharingResponse;
  }

  async enableMemberSharing(
    workspaceSlug: string,
    pageId: string,
    members?: Array<{ project_member_id: string; role: TWikiShareRole }>
  ): Promise<TPageSharingResponse> {
    const response = await this.patch(`${this.workspaceBase(workspaceSlug)}/pages/${pageId}/sharing/`, {
      sharing_mode: "members",
      ...(members ? { members } : {}),
    });
    const settled = await this.settleMaybePendingResponse<TPageSharingResponse>(workspaceSlug, {
      status: response.status,
      data: response.data as TPageSharingResponse | TPageAccessChangeStatus,
    });
    if (settled) return settled;
    return this.getPageSharing(workspaceSlug, pageId);
  }

  async upsertPageShareMember(
    workspaceSlug: string,
    pageId: string,
    projectMemberId: string,
    role: TWikiShareRole
  ): Promise<TWikiShareMember | undefined> {
    const response = await this.put(
      `${this.workspaceBase(workspaceSlug)}/pages/${pageId}/sharing/members/${projectMemberId}/`,
      { role }
    );
    return this.settleMaybePendingResponse<TWikiShareMember>(workspaceSlug, {
      status: response.status,
      data: response.data as TWikiShareMember | TPageAccessChangeStatus,
    });
  }

  async removePageShareMember(workspaceSlug: string, pageId: string, projectMemberId: string): Promise<void> {
    const response = await this.delete(
      `${this.workspaceBase(workspaceSlug)}/pages/${pageId}/sharing/members/${projectMemberId}/`
    );
    await this.settleMaybePendingResponse<void>(workspaceSlug, {
      status: response.status,
      data: response.data as TPageAccessChangeStatus,
    });
  }

  async listCommentThreads(
    workspaceSlug: string,
    pageId: string,
    params: { state?: TPageCommentState | "all"; cursor?: string } = {}
  ): Promise<TWikiCursorPage<TPageCommentThread>> {
    const query: Record<string, string> = {};
    if (params.state) query.state = params.state;
    if (params.cursor) query.cursor = params.cursor;
    const { data } = await this.get(`${this.workspaceBase(workspaceSlug)}/pages/${pageId}/comment-threads/`, {
      params: query,
    });
    return data as TWikiCursorPage<TPageCommentThread>;
  }

  async createCommentThread(
    workspaceSlug: string,
    pageId: string,
    payload: TCreateCommentThreadPayload,
    signal?: AbortSignal
  ): Promise<TPageCommentThread> {
    const { data } = await this.post(`${this.workspaceBase(workspaceSlug)}/pages/${pageId}/comment-threads/`, payload, {
      signal,
    });
    return data as TPageCommentThread;
  }

  async updateCommentThreadState(
    workspaceSlug: string,
    pageId: string,
    threadId: string,
    payload: { state: TPageCommentState; if_state_revision: string | number }
  ): Promise<TPageCommentThread> {
    const { data } = await this.patch(
      `${this.workspaceBase(workspaceSlug)}/pages/${pageId}/comment-threads/${threadId}/`,
      payload
    );
    return data as TPageCommentThread;
  }

  async deleteCommentThread(workspaceSlug: string, pageId: string, threadId: string): Promise<void> {
    await this.delete(`${this.workspaceBase(workspaceSlug)}/pages/${pageId}/comment-threads/${threadId}/`);
  }

  async listThreadComments(
    workspaceSlug: string,
    pageId: string,
    threadId: string,
    cursor?: string
  ): Promise<TWikiCursorPage<TPageComment>> {
    const params = cursor ? { cursor } : {};
    const { data } = await this.get(
      `${this.workspaceBase(workspaceSlug)}/pages/${pageId}/comment-threads/${threadId}/comments/`,
      { params }
    );
    return data as TWikiCursorPage<TPageComment>;
  }

  async createThreadComment(
    workspaceSlug: string,
    pageId: string,
    threadId: string,
    body: string
  ): Promise<TPageComment> {
    const { data } = await this.post(
      `${this.workspaceBase(workspaceSlug)}/pages/${pageId}/comment-threads/${threadId}/comments/`,
      { body }
    );
    return data as TPageComment;
  }

  async updateThreadComment(
    workspaceSlug: string,
    pageId: string,
    threadId: string,
    commentId: string,
    body: string
  ): Promise<TPageComment> {
    const { data } = await this.patch(
      `${this.workspaceBase(workspaceSlug)}/pages/${pageId}/comment-threads/${threadId}/comments/${commentId}/`,
      { body }
    );
    return data as TPageComment;
  }

  async deleteThreadComment(workspaceSlug: string, pageId: string, threadId: string, commentId: string): Promise<void> {
    await this.delete(
      `${this.workspaceBase(workspaceSlug)}/pages/${pageId}/comment-threads/${threadId}/comments/${commentId}/`
    );
  }

  // C02: Page Versions & Server-side Diff
  async listPageVersions(
    workspaceSlug: string,
    pageId: string,
    cursor?: string
  ): Promise<TWikiCursorPage<TPageVersion>> {
    const params = cursor ? { cursor } : {};
    const { data } = await this.get(`${this.workspaceBase(workspaceSlug)}/pages/${pageId}/versions/`, { params });
    if (Array.isArray(data)) {
      return { results: data as TPageVersion[], next_cursor: null };
    }
    return data as TWikiCursorPage<TPageVersion>;
  }

  async fetchPageVersionDetail(workspaceSlug: string, pageId: string, versionId: string): Promise<TPageVersion> {
    const { data } = await this.get(`${this.workspaceBase(workspaceSlug)}/pages/${pageId}/versions/${versionId}/`);
    return data as TPageVersion;
  }

  async fetchVersionDiff(
    workspaceSlug: string,
    pageId: string,
    baseVersionId: string,
    headVersionId: string | "current"
  ): Promise<TWikiVersionDiffResponse> {
    const { data } = await this.get(`${this.workspaceBase(workspaceSlug)}/pages/${pageId}/version-diff/`, {
      params: {
        base: baseVersionId,
        head: headVersionId,
      },
    });
    return data as TWikiVersionDiffResponse;
  }

  // C05: Page Subscription & Subscribers
  async getPageSubscription(workspaceSlug: string, pageId: string): Promise<TPageSubscriptionResponse> {
    const { data } = await this.get(`${this.workspaceBase(workspaceSlug)}/pages/${pageId}/subscription/`);
    return data as TPageSubscriptionResponse;
  }

  async subscribeToPage(workspaceSlug: string, pageId: string): Promise<TPageSubscriptionResponse> {
    const { data } = await this.put(`${this.workspaceBase(workspaceSlug)}/pages/${pageId}/subscription/`, {});
    return data as TPageSubscriptionResponse;
  }

  async unsubscribeFromPage(workspaceSlug: string, pageId: string): Promise<TPageSubscriptionResponse | undefined> {
    const { data } = await this.delete(`${this.workspaceBase(workspaceSlug)}/pages/${pageId}/subscription/`);
    return (data as TPageSubscriptionResponse | undefined) ?? { subscribed: false };
  }

  async listPageSubscribers(
    workspaceSlug: string,
    pageId: string,
    cursor?: string
  ): Promise<TWikiCursorPage<TPageSubscriber>> {
    const params = cursor ? { cursor } : {};
    const { data } = await this.get(`${this.workspaceBase(workspaceSlug)}/pages/${pageId}/subscribers/`, { params });
    if (Array.isArray(data)) {
      return { results: data as TPageSubscriber[], next_cursor: null };
    }
    return data as TWikiCursorPage<TPageSubscriber>;
  }

  async removePageSubscriber(workspaceSlug: string, pageId: string, userId: string): Promise<void> {
    await this.delete(`${this.workspaceBase(workspaceSlug)}/pages/${pageId}/subscribers/${userId}/`);
  }

  // C03: Async Wiki Exports
  async createExport(
    workspaceSlug: string,
    payload: TWikiExportCreatePayload,
    idempotencyKey: string
  ): Promise<TWikiExportJob> {
    const { data } = await this.post(`${this.workspaceBase(workspaceSlug)}/wiki/exports/`, payload, {
      headers: {
        "Idempotency-Key": idempotencyKey,
      },
    });
    return data as TWikiExportJob;
  }

  async getExportStatus(workspaceSlug: string, exportId: string): Promise<TWikiExportJob> {
    const { data } = await this.get(`${this.workspaceBase(workspaceSlug)}/wiki/exports/${exportId}/`);
    return data as TWikiExportJob;
  }

  async downloadExport(workspaceSlug: string, exportId: string, fallbackFilename = "wiki-export.zip"): Promise<void> {
    return triggerAuthenticatedExportDownload(
      this,
      `${this.workspaceBase(workspaceSlug)}/wiki/exports/${exportId}/download/`,
      fallbackFilename
    );
  }
}

export const workspaceWikiService = new WorkspaceWikiService();
