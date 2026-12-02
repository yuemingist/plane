/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { uniq } from "lodash-es";
import { API_BASE_URL } from "@plane/constants";
import type {
  TCustomDashboardCard,
  TCustomDashboardCreatePayload,
  TCustomDashboardDetail,
  TCustomDashboardGrid,
  TCustomDashboardGridInputItem,
  TCustomDashboardScope,
  TCustomDashboardShare,
  TCustomDashboardSharesResponse,
  TCustomDashboardUpdatePayload,
  TCustomDashboardWidget,
  TCustomDashboardWidgetInput,
  TCustomDashboardWidgetPatchInput,
  TReportFilterParams,
  TReportPage,
  TWidgetDataResponse,
} from "@plane/types";
import { APIService } from "@/services/api.service";

export type TCustomDashboardApiError = {
  status?: number;
  code?: string;
  message: string;
  fields?: Record<string, string[]>;
  retryAfter?: string;
  isAborted?: boolean;
};

export function extractEtagRevision(headers: unknown): number | undefined {
  if (!headers || typeof headers !== "object") return undefined;
  const record = headers as Record<string, unknown>;
  const raw = record.etag ?? record.ETag;
  if (typeof raw !== "string") return undefined;
  const cleaned = raw.trim().replace(/^W\//i, "").replaceAll('"', "");
  const parsed = Number.parseInt(cleaned, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function isAbortRequestError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { name?: string; code?: string };
  return candidate.name === "AbortError" || candidate.name === "CanceledError" || candidate.code === "ERR_CANCELED";
}

export function parseCustomDashboardApiError(error: unknown): TCustomDashboardApiError {
  if (isAbortRequestError(error)) {
    return { message: "Request cancelled", isAborted: true };
  }
  if (!error || typeof error !== "object") {
    return { message: "Unexpected error" };
  }
  const candidate = error as {
    status?: number;
    code?: string;
    message?: string;
    fields?: Record<string, string[]>;
    response?: {
      status?: number;
      headers?: Record<string, unknown>;
      data?: { code?: string; message?: string; detail?: string; fields?: Record<string, string[]> };
    };
  };
  const status = candidate.response?.status ?? candidate.status;
  const data = candidate.response?.data;
  const retryAfterRaw = candidate.response?.headers?.["retry-after"];
  return {
    status,
    code: data?.code ?? candidate.code,
    message: data?.message ?? data?.detail ?? candidate.message ?? "Request failed",
    fields: data?.fields ?? candidate.fields,
    retryAfter: typeof retryAfterRaw === "string" ? retryAfterRaw : undefined,
  };
}

export function sanitizeReportFilterParams(filters?: TReportFilterParams): TReportFilterParams {
  if (!filters) return {};
  const cleaned: TReportFilterParams = {};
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
    const val = filters[key];
    if (Array.isArray(val) && val.length > 0) {
      const deduped = uniq(val.filter((item) => typeof item === "string" && item.trim().length > 0)).slice(0, 50);
      if (deduped.length > 0) {
        (cleaned as Record<string, unknown>)[key] = deduped;
      }
    }
  }
  if (filters.date_from) cleaned.date_from = filters.date_from;
  if (filters.date_to) cleaned.date_to = filters.date_to;
  return cleaned;
}

export const customDashboardsBasePath = (workspaceSlug: string) =>
  `/api/workspaces/${workspaceSlug}/custom-dashboards/`;

export const customDashboardPath = (workspaceSlug: string, dashboardId: string) =>
  `/api/workspaces/${workspaceSlug}/custom-dashboards/${dashboardId}/`;

export class CustomDashboardService extends APIService {
  constructor() {
    super(API_BASE_URL);
  }

  private ifMatchConfig(revision: number) {
    return {
      headers: {
        "If-Match": `"${revision}"`,
      },
    };
  }

  async list(
    workspaceSlug: string,
    params?: { scope?: TCustomDashboardScope; q?: string; per_page?: number; cursor?: string }
  ): Promise<TReportPage<TCustomDashboardCard>> {
    const query: Record<string, string | number> = {};
    if (params?.scope) query.scope = params.scope;
    if (params?.q && params.q.trim()) query.q = params.q.trim();
    if (params?.per_page !== undefined) query.per_page = params.per_page;
    if (params?.cursor) query.cursor = params.cursor;
    const response = await this.get(customDashboardsBasePath(workspaceSlug), { params: query });
    return response.data as TReportPage<TCustomDashboardCard>;
  }

  async create(workspaceSlug: string, payload: TCustomDashboardCreatePayload): Promise<TCustomDashboardDetail> {
    const body: TCustomDashboardCreatePayload = {
      ...payload,
      name: payload.name.trim(),
      ...(payload.filters ? { filters: sanitizeReportFilterParams(payload.filters) } : {}),
    };
    const response = await this.post(customDashboardsBasePath(workspaceSlug), body);
    const detail = response.data as TCustomDashboardDetail;
    const etagRev = extractEtagRevision(response.headers);
    return etagRev !== undefined ? { ...detail, revision: etagRev } : detail;
  }

  async retrieve(workspaceSlug: string, dashboardId: string): Promise<TCustomDashboardDetail> {
    const response = await this.get(customDashboardPath(workspaceSlug, dashboardId));
    const detail = response.data as TCustomDashboardDetail;
    const etagRev = extractEtagRevision(response.headers);
    return etagRev !== undefined ? { ...detail, revision: etagRev } : detail;
  }

  async update(
    workspaceSlug: string,
    dashboardId: string,
    payload: TCustomDashboardUpdatePayload,
    revision: number
  ): Promise<TCustomDashboardDetail> {
    const body: TCustomDashboardUpdatePayload = {
      ...payload,
      ...(payload.name !== undefined ? { name: payload.name.trim() } : {}),
      ...(payload.filters !== undefined ? { filters: sanitizeReportFilterParams(payload.filters) } : {}),
    };
    const response = await this.patch(
      customDashboardPath(workspaceSlug, dashboardId),
      body,
      this.ifMatchConfig(revision)
    );
    const detail = response.data as TCustomDashboardDetail;
    const etagRev = extractEtagRevision(response.headers);
    return etagRev !== undefined ? { ...detail, revision: etagRev } : detail;
  }

  async remove(workspaceSlug: string, dashboardId: string, revision: number): Promise<void> {
    await this.delete(customDashboardPath(workspaceSlug, dashboardId), undefined, this.ifMatchConfig(revision));
  }

  async clone(workspaceSlug: string, dashboardId: string, name?: string): Promise<TCustomDashboardDetail> {
    const body = name?.trim() ? { name: name.trim() } : {};
    const response = await this.post(`${customDashboardPath(workspaceSlug, dashboardId)}clone/`, body);
    const detail = response.data as TCustomDashboardDetail;
    const etagRev = extractEtagRevision(response.headers);
    return etagRev !== undefined ? { ...detail, revision: etagRev } : detail;
  }

  async updateLayout(
    workspaceSlug: string,
    dashboardId: string,
    items: TCustomDashboardGridInputItem[],
    revision: number
  ): Promise<{ layout: TCustomDashboardGrid; revision: number }> {
    const response = await this.put(
      `${customDashboardPath(workspaceSlug, dashboardId)}layout/`,
      { items },
      this.ifMatchConfig(revision)
    );
    const payload = response.data as { layout: TCustomDashboardGrid; revision: number };
    const etagRev = extractEtagRevision(response.headers);
    return etagRev !== undefined ? { ...payload, revision: etagRev } : payload;
  }

  async getShares(workspaceSlug: string, dashboardId: string): Promise<TCustomDashboardSharesResponse> {
    const response = await this.get(`${customDashboardPath(workspaceSlug, dashboardId)}shares/`);
    const payload = response.data as TCustomDashboardSharesResponse;
    const etagRev = extractEtagRevision(response.headers);
    return etagRev !== undefined ? { ...payload, revision: etagRev } : payload;
  }

  async updateShares(
    workspaceSlug: string,
    dashboardId: string,
    shares: TCustomDashboardShare[],
    revision: number
  ): Promise<TCustomDashboardSharesResponse> {
    const response = await this.put(
      `${customDashboardPath(workspaceSlug, dashboardId)}shares/`,
      { shares },
      this.ifMatchConfig(revision)
    );
    const payload = response.data as TCustomDashboardSharesResponse;
    const etagRev = extractEtagRevision(response.headers);
    return etagRev !== undefined ? { ...payload, revision: etagRev } : payload;
  }

  async createWidget(
    workspaceSlug: string,
    dashboardId: string,
    payload: TCustomDashboardWidgetInput,
    revision: number
  ): Promise<{ widget: TCustomDashboardWidget; layout: TCustomDashboardGrid; revision: number }> {
    const body = {
      ...payload,
      title: payload.title.trim(),
      ...(payload.filters ? { filters: sanitizeReportFilterParams(payload.filters) } : {}),
    };
    const response = await this.post(
      `${customDashboardPath(workspaceSlug, dashboardId)}widgets/`,
      body,
      this.ifMatchConfig(revision)
    );
    const result = response.data as { widget: TCustomDashboardWidget; layout: TCustomDashboardGrid; revision: number };
    const etagRev = extractEtagRevision(response.headers);
    return etagRev !== undefined ? { ...result, revision: etagRev } : result;
  }

  async updateWidget(
    workspaceSlug: string,
    dashboardId: string,
    widgetId: string,
    payload: TCustomDashboardWidgetPatchInput,
    revision: number
  ): Promise<{ widget: TCustomDashboardWidget; revision: number }> {
    const body: TCustomDashboardWidgetPatchInput = {
      ...payload,
      ...(payload.title !== undefined ? { title: payload.title.trim() } : {}),
      ...(payload.filters !== undefined ? { filters: sanitizeReportFilterParams(payload.filters) } : {}),
    };
    const response = await this.patch(
      `${customDashboardPath(workspaceSlug, dashboardId)}widgets/${widgetId}/`,
      body,
      this.ifMatchConfig(revision)
    );
    const result = response.data as { widget: TCustomDashboardWidget; revision: number };
    const etagRev = extractEtagRevision(response.headers);
    return etagRev !== undefined ? { ...result, revision: etagRev } : result;
  }

  async deleteWidget(
    workspaceSlug: string,
    dashboardId: string,
    widgetId: string,
    revision: number
  ): Promise<number | undefined> {
    const response = await this.delete(
      `${customDashboardPath(workspaceSlug, dashboardId)}widgets/${widgetId}/`,
      undefined,
      this.ifMatchConfig(revision)
    );
    return extractEtagRevision(response.headers);
  }

  async queryWidgetData(
    workspaceSlug: string,
    dashboardId: string,
    widgetId: string,
    payload?: { filters?: TReportFilterParams; per_page?: number; cursor?: string },
    signal?: AbortSignal
  ): Promise<TWidgetDataResponse> {
    const body: { filters?: TReportFilterParams; per_page?: number; cursor?: string } = {};
    if (payload?.filters) {
      const cleaned = sanitizeReportFilterParams(payload.filters);
      if (Object.keys(cleaned).length > 0) body.filters = cleaned;
    }
    if (payload?.per_page !== undefined) body.per_page = payload.per_page;
    if (payload?.cursor) body.cursor = payload.cursor;
    const response = await this.post(
      `${customDashboardPath(workspaceSlug, dashboardId)}widgets/${widgetId}/data/`,
      body,
      signal ? { signal } : {}
    );
    return response.data as TWidgetDataResponse;
  }
}

export const customDashboardService = new CustomDashboardService();
