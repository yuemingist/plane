/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { action, makeObservable, observable, runInAction } from "mobx";
import { CUSTOM_DASHBOARD_MAX_WIDGET_CONCURRENCY } from "@plane/constants";
import type {
  TCustomDashboardCard,
  TCustomDashboardCreatePayload,
  TCustomDashboardDetail,
  TCustomDashboardGridInputItem,
  TCustomDashboardScope,
  TCustomDashboardShare,
  TCustomDashboardUpdatePayload,
  TCustomDashboardWidget,
  TCustomDashboardWidgetInput,
  TCustomDashboardWidgetPatchInput,
  TReportFilterParams,
  TWidgetDataResponse,
} from "@plane/types";
import type { TCustomDashboardApiError } from "@/services/custom-dashboard.service";
import {
  customDashboardService,
  parseCustomDashboardApiError,
  sanitizeReportFilterParams,
} from "@/services/custom-dashboard.service";
import type { CoreRootStore } from "./root.store";

const boardKey = (workspaceSlug: string, dashboardId: string) => `${workspaceSlug}:${dashboardId}`;
const widgetKey = (workspaceSlug: string, dashboardId: string, widgetId: string) =>
  `${workspaceSlug}:${dashboardId}:${widgetId}`;

function isRevisionConflictError(err: TCustomDashboardApiError): boolean {
  return (
    err.status === 409 || err.status === 428 || err.code === "revision_conflict" || err.code === "revision_required"
  );
}

export interface ICustomDashboardStore {
  dashboardsBySlug: Record<string, TCustomDashboardCard[]>;
  listNextCursorBySlug: Record<string, string | null>;
  listLoading: boolean;
  listError: TCustomDashboardApiError | null;
  dashboardDetails: Record<string, TCustomDashboardDetail>;
  detailLoading: Record<string, boolean>;
  detailError: Record<string, TCustomDashboardApiError | null>;
  tempFiltersByBoard: Record<string, TReportFilterParams>;
  widgetDataByKey: Record<string, TWidgetDataResponse>;
  widgetLoadingByKey: Record<string, boolean>;
  widgetErrorByKey: Record<string, TCustomDashboardApiError | null>;
  sharesByBoard: Record<string, TCustomDashboardShare[]>;
  revisionConflictByBoard: Record<string, boolean>;

  getDashboards: (workspaceSlug: string) => TCustomDashboardCard[];
  getDashboardDetail: (workspaceSlug: string, dashboardId: string) => TCustomDashboardDetail | undefined;
  getTempFilters: (workspaceSlug: string, dashboardId: string) => TReportFilterParams;
  getWidgetData: (workspaceSlug: string, dashboardId: string, widgetId: string) => TWidgetDataResponse | undefined;
  isWidgetLoading: (workspaceSlug: string, dashboardId: string, widgetId: string) => boolean;
  getWidgetError: (workspaceSlug: string, dashboardId: string, widgetId: string) => TCustomDashboardApiError | null;
  getShares: (workspaceSlug: string, dashboardId: string) => TCustomDashboardShare[];

  fetchDashboards: (
    workspaceSlug: string,
    params?: { scope?: TCustomDashboardScope; q?: string; cursor?: string; append?: boolean }
  ) => Promise<TCustomDashboardCard[]>;
  createDashboard: (workspaceSlug: string, payload: TCustomDashboardCreatePayload) => Promise<TCustomDashboardDetail>;
  fetchDashboardDetail: (workspaceSlug: string, dashboardId: string) => Promise<TCustomDashboardDetail>;
  updateDashboard: (
    workspaceSlug: string,
    dashboardId: string,
    payload: TCustomDashboardUpdatePayload
  ) => Promise<TCustomDashboardDetail>;
  deleteDashboard: (workspaceSlug: string, dashboardId: string) => Promise<void>;
  cloneDashboard: (workspaceSlug: string, dashboardId: string, name?: string) => Promise<TCustomDashboardDetail>;
  updateLayout: (workspaceSlug: string, dashboardId: string, items: TCustomDashboardGridInputItem[]) => Promise<void>;
  createWidget: (
    workspaceSlug: string,
    dashboardId: string,
    payload: TCustomDashboardWidgetInput
  ) => Promise<TCustomDashboardWidget>;
  updateWidget: (
    workspaceSlug: string,
    dashboardId: string,
    widgetId: string,
    payload: TCustomDashboardWidgetPatchInput
  ) => Promise<TCustomDashboardWidget>;
  deleteWidget: (workspaceSlug: string, dashboardId: string, widgetId: string) => Promise<void>;
  fetchShares: (workspaceSlug: string, dashboardId: string) => Promise<TCustomDashboardShare[]>;
  updateShares: (
    workspaceSlug: string,
    dashboardId: string,
    shares: TCustomDashboardShare[]
  ) => Promise<TCustomDashboardShare[]>;
  setTempFilters: (workspaceSlug: string, dashboardId: string, filters: TReportFilterParams) => void;
  clearRevisionConflict: (workspaceSlug: string, dashboardId: string) => void;
  fetchWidgetData: (
    workspaceSlug: string,
    dashboardId: string,
    widgetId: string,
    opts?: { per_page?: number; cursor?: string }
  ) => Promise<TWidgetDataResponse | undefined>;
  loadAllWidgetData: (workspaceSlug: string, dashboardId: string) => Promise<void>;
  abortBoardWidgetRequests: (workspaceSlug: string, dashboardId: string) => void;
}

export class CustomDashboardStore implements ICustomDashboardStore {
  dashboardsBySlug: Record<string, TCustomDashboardCard[]> = {};
  listNextCursorBySlug: Record<string, string | null> = {};
  listLoading = false;
  listError: TCustomDashboardApiError | null = null;
  dashboardDetails: Record<string, TCustomDashboardDetail> = {};
  detailLoading: Record<string, boolean> = {};
  detailError: Record<string, TCustomDashboardApiError | null> = {};
  tempFiltersByBoard: Record<string, TReportFilterParams> = {};
  widgetDataByKey: Record<string, TWidgetDataResponse> = {};
  widgetLoadingByKey: Record<string, boolean> = {};
  widgetErrorByKey: Record<string, TCustomDashboardApiError | null> = {};
  sharesByBoard: Record<string, TCustomDashboardShare[]> = {};
  revisionConflictByBoard: Record<string, boolean> = {};

  private widgetAbortControllers = new Map<string, AbortController>();

  constructor(_rootStore?: CoreRootStore) {
    makeObservable(this, {
      dashboardsBySlug: observable,
      listNextCursorBySlug: observable,
      listLoading: observable,
      listError: observable,
      dashboardDetails: observable,
      detailLoading: observable,
      detailError: observable,
      tempFiltersByBoard: observable,
      widgetDataByKey: observable,
      widgetLoadingByKey: observable,
      widgetErrorByKey: observable,
      sharesByBoard: observable,
      revisionConflictByBoard: observable,
      fetchDashboards: action,
      createDashboard: action,
      fetchDashboardDetail: action,
      updateDashboard: action,
      deleteDashboard: action,
      cloneDashboard: action,
      updateLayout: action,
      createWidget: action,
      updateWidget: action,
      deleteWidget: action,
      fetchShares: action,
      updateShares: action,
      setTempFilters: action,
      clearRevisionConflict: action,
      fetchWidgetData: action,
    });
  }

  getDashboards = (workspaceSlug: string): TCustomDashboardCard[] => this.dashboardsBySlug[workspaceSlug] ?? [];

  getDashboardDetail = (workspaceSlug: string, dashboardId: string): TCustomDashboardDetail | undefined =>
    this.dashboardDetails[boardKey(workspaceSlug, dashboardId)];

  getTempFilters = (workspaceSlug: string, dashboardId: string): TReportFilterParams =>
    this.tempFiltersByBoard[boardKey(workspaceSlug, dashboardId)] ?? {};

  getWidgetData = (workspaceSlug: string, dashboardId: string, widgetId: string): TWidgetDataResponse | undefined =>
    this.widgetDataByKey[widgetKey(workspaceSlug, dashboardId, widgetId)];

  isWidgetLoading = (workspaceSlug: string, dashboardId: string, widgetId: string): boolean =>
    Boolean(this.widgetLoadingByKey[widgetKey(workspaceSlug, dashboardId, widgetId)]);

  getWidgetError = (workspaceSlug: string, dashboardId: string, widgetId: string): TCustomDashboardApiError | null =>
    this.widgetErrorByKey[widgetKey(workspaceSlug, dashboardId, widgetId)] ?? null;

  getShares = (workspaceSlug: string, dashboardId: string): TCustomDashboardShare[] =>
    this.sharesByBoard[boardKey(workspaceSlug, dashboardId)] ?? [];

  private syncBoardCardInList(workspaceSlug: string, detail: TCustomDashboardCard) {
    const current = this.dashboardsBySlug[workspaceSlug];
    if (!current) return;
    const index = current.findIndex((item) => item.id === detail.id);
    const card: TCustomDashboardCard = {
      id: detail.id,
      name: detail.name,
      description: detail.description,
      visibility: detail.visibility,
      owner_id: detail.owner_id,
      project_ids: detail.project_ids,
      my_access: detail.my_access,
      revision: detail.revision,
      created_at: detail.created_at,
      updated_at: detail.updated_at,
    };
    if (index >= 0) {
      current[index] = card;
    } else {
      this.dashboardsBySlug[workspaceSlug] = [card, ...current];
    }
  }

  private handleWriteError(workspaceSlug: string, dashboardId: string, error: unknown): never {
    const parsed = parseCustomDashboardApiError(error);
    if (isRevisionConflictError(parsed)) {
      const key = boardKey(workspaceSlug, dashboardId);
      runInAction(() => {
        this.revisionConflictByBoard[key] = true;
      });
      void this.fetchDashboardDetail(workspaceSlug, dashboardId).catch(() => {});
    }
    throw parsed;
  }

  clearRevisionConflict = (workspaceSlug: string, dashboardId: string) => {
    this.revisionConflictByBoard[boardKey(workspaceSlug, dashboardId)] = false;
  };

  setTempFilters = (workspaceSlug: string, dashboardId: string, filters: TReportFilterParams) => {
    this.tempFiltersByBoard[boardKey(workspaceSlug, dashboardId)] = sanitizeReportFilterParams(filters);
  };

  abortBoardWidgetRequests = (workspaceSlug: string, dashboardId: string) => {
    const prefix = `${workspaceSlug}:${dashboardId}:`;
    for (const [key, controller] of this.widgetAbortControllers.entries()) {
      if (key.startsWith(prefix)) {
        controller.abort();
        this.widgetAbortControllers.delete(key);
      }
    }
  };

  fetchDashboards = async (
    workspaceSlug: string,
    params?: { scope?: TCustomDashboardScope; q?: string; cursor?: string; append?: boolean }
  ): Promise<TCustomDashboardCard[]> => {
    runInAction(() => {
      this.listLoading = true;
      this.listError = null;
    });
    try {
      const response = await customDashboardService.list(workspaceSlug, {
        scope: params?.scope,
        q: params?.q,
        per_page: 50,
        cursor: params?.cursor,
      });
      runInAction(() => {
        const existing = params?.append ? (this.dashboardsBySlug[workspaceSlug] ?? []) : [];
        const merged = [...existing];
        for (const item of response.results) {
          if (!merged.some((row) => row.id === item.id)) merged.push(item);
        }
        this.dashboardsBySlug[workspaceSlug] = merged;
        this.listNextCursorBySlug[workspaceSlug] = response.next_cursor;
        this.listLoading = false;
      });
      return response.results;
    } catch (error) {
      const parsed = parseCustomDashboardApiError(error);
      runInAction(() => {
        this.listError = parsed;
        this.listLoading = false;
      });
      throw parsed;
    }
  };

  createDashboard = async (
    workspaceSlug: string,
    payload: TCustomDashboardCreatePayload
  ): Promise<TCustomDashboardDetail> => {
    try {
      const created = await customDashboardService.create(workspaceSlug, payload);
      runInAction(() => {
        this.dashboardDetails[boardKey(workspaceSlug, created.id)] = created;
        this.syncBoardCardInList(workspaceSlug, created);
      });
      return created;
    } catch (error) {
      throw parseCustomDashboardApiError(error);
    }
  };

  fetchDashboardDetail = async (workspaceSlug: string, dashboardId: string): Promise<TCustomDashboardDetail> => {
    const key = boardKey(workspaceSlug, dashboardId);
    runInAction(() => {
      this.detailLoading[key] = true;
      this.detailError[key] = null;
    });
    try {
      const detail = await customDashboardService.retrieve(workspaceSlug, dashboardId);
      runInAction(() => {
        this.dashboardDetails[key] = detail;
        if (!this.tempFiltersByBoard[key]) {
          this.tempFiltersByBoard[key] = { ...detail.filters };
        }
        this.detailLoading[key] = false;
        this.syncBoardCardInList(workspaceSlug, detail);
      });
      return detail;
    } catch (error) {
      const parsed = parseCustomDashboardApiError(error);
      runInAction(() => {
        this.detailError[key] = parsed;
        this.detailLoading[key] = false;
      });
      throw parsed;
    }
  };

  updateDashboard = async (
    workspaceSlug: string,
    dashboardId: string,
    payload: TCustomDashboardUpdatePayload
  ): Promise<TCustomDashboardDetail> => {
    const key = boardKey(workspaceSlug, dashboardId);
    const current = this.dashboardDetails[key];
    if (!current) throw { message: "Dashboard not loaded" } satisfies TCustomDashboardApiError;
    try {
      const updated = await customDashboardService.update(workspaceSlug, dashboardId, payload, current.revision);
      runInAction(() => {
        this.dashboardDetails[key] = updated;
        this.revisionConflictByBoard[key] = false;
        this.syncBoardCardInList(workspaceSlug, updated);
      });
      return updated;
    } catch (error) {
      this.handleWriteError(workspaceSlug, dashboardId, error);
    }
  };

  deleteDashboard = async (workspaceSlug: string, dashboardId: string): Promise<void> => {
    const key = boardKey(workspaceSlug, dashboardId);
    const current =
      this.dashboardDetails[key] ??
      (this.dashboardsBySlug[workspaceSlug] ?? []).find((item) => item.id === dashboardId);
    if (!current) throw { message: "Dashboard not loaded" } satisfies TCustomDashboardApiError;
    try {
      await customDashboardService.remove(workspaceSlug, dashboardId, current.revision);
      this.abortBoardWidgetRequests(workspaceSlug, dashboardId);
      runInAction(() => {
        delete this.dashboardDetails[key];
        delete this.tempFiltersByBoard[key];
        delete this.sharesByBoard[key];
        if (this.dashboardsBySlug[workspaceSlug]) {
          this.dashboardsBySlug[workspaceSlug] = this.dashboardsBySlug[workspaceSlug].filter(
            (item) => item.id !== dashboardId
          );
        }
      });
    } catch (error) {
      this.handleWriteError(workspaceSlug, dashboardId, error);
    }
  };

  cloneDashboard = async (
    workspaceSlug: string,
    dashboardId: string,
    name?: string
  ): Promise<TCustomDashboardDetail> => {
    try {
      const cloned = await customDashboardService.clone(workspaceSlug, dashboardId, name);
      runInAction(() => {
        this.dashboardDetails[boardKey(workspaceSlug, cloned.id)] = cloned;
        this.syncBoardCardInList(workspaceSlug, cloned);
      });
      return cloned;
    } catch (error) {
      throw parseCustomDashboardApiError(error);
    }
  };

  updateLayout = async (
    workspaceSlug: string,
    dashboardId: string,
    items: TCustomDashboardGridInputItem[]
  ): Promise<void> => {
    const key = boardKey(workspaceSlug, dashboardId);
    const current = this.dashboardDetails[key];
    if (!current) throw { message: "Dashboard not loaded" } satisfies TCustomDashboardApiError;
    const previousLayout = current.layout;
    // Optimistic preview order/spans before server confirms computed x/y/order
    runInAction(() => {
      this.dashboardDetails[key] = {
        ...current,
        layout: {
          ...current.layout,
          items: items.map((item, idx) => {
            const existing = previousLayout.items.find((prev) => prev.widget_id === item.widget_id);
            return {
              widget_id: item.widget_id,
              order: idx,
              x: existing?.x ?? 0,
              y: existing?.y ?? 0,
              col_span: item.col_span,
              row_span: item.row_span,
            };
          }),
        },
      };
    });
    try {
      const result = await customDashboardService.updateLayout(workspaceSlug, dashboardId, items, current.revision);
      runInAction(() => {
        const latest = this.dashboardDetails[key];
        if (latest) {
          this.dashboardDetails[key] = {
            ...latest,
            layout: result.layout,
            revision: result.revision,
          };
          this.syncBoardCardInList(workspaceSlug, this.dashboardDetails[key]);
        }
        this.revisionConflictByBoard[key] = false;
      });
    } catch (error) {
      runInAction(() => {
        const latest = this.dashboardDetails[key];
        if (latest) {
          this.dashboardDetails[key] = { ...latest, layout: previousLayout };
        }
      });
      this.handleWriteError(workspaceSlug, dashboardId, error);
    }
  };

  createWidget = async (
    workspaceSlug: string,
    dashboardId: string,
    payload: TCustomDashboardWidgetInput
  ): Promise<TCustomDashboardWidget> => {
    const key = boardKey(workspaceSlug, dashboardId);
    const current = this.dashboardDetails[key];
    if (!current) throw { message: "Dashboard not loaded" } satisfies TCustomDashboardApiError;
    try {
      const result = await customDashboardService.createWidget(workspaceSlug, dashboardId, payload, current.revision);
      runInAction(() => {
        const latest = this.dashboardDetails[key];
        if (latest) {
          this.dashboardDetails[key] = {
            ...latest,
            widgets: [...latest.widgets, result.widget],
            layout: result.layout,
            revision: result.revision,
          };
          this.syncBoardCardInList(workspaceSlug, this.dashboardDetails[key]);
        }
        this.revisionConflictByBoard[key] = false;
      });
      void this.fetchWidgetData(workspaceSlug, dashboardId, result.widget.id);
      return result.widget;
    } catch (error) {
      this.handleWriteError(workspaceSlug, dashboardId, error);
    }
  };

  updateWidget = async (
    workspaceSlug: string,
    dashboardId: string,
    widgetId: string,
    payload: TCustomDashboardWidgetPatchInput
  ): Promise<TCustomDashboardWidget> => {
    const key = boardKey(workspaceSlug, dashboardId);
    const current = this.dashboardDetails[key];
    if (!current) throw { message: "Dashboard not loaded" } satisfies TCustomDashboardApiError;
    try {
      const result = await customDashboardService.updateWidget(
        workspaceSlug,
        dashboardId,
        widgetId,
        payload,
        current.revision
      );
      runInAction(() => {
        const latest = this.dashboardDetails[key];
        if (latest) {
          this.dashboardDetails[key] = {
            ...latest,
            widgets: latest.widgets.map((widget) => (widget.id === widgetId ? result.widget : widget)),
            revision: result.revision,
          };
          this.syncBoardCardInList(workspaceSlug, this.dashboardDetails[key]);
        }
        this.revisionConflictByBoard[key] = false;
      });
      void this.fetchWidgetData(workspaceSlug, dashboardId, widgetId);
      return result.widget;
    } catch (error) {
      this.handleWriteError(workspaceSlug, dashboardId, error);
    }
  };

  deleteWidget = async (workspaceSlug: string, dashboardId: string, widgetId: string): Promise<void> => {
    const key = boardKey(workspaceSlug, dashboardId);
    const current = this.dashboardDetails[key];
    if (!current) throw { message: "Dashboard not loaded" } satisfies TCustomDashboardApiError;
    const wKey = widgetKey(workspaceSlug, dashboardId, widgetId);
    this.widgetAbortControllers.get(wKey)?.abort();
    this.widgetAbortControllers.delete(wKey);
    try {
      const nextRev = await customDashboardService.deleteWidget(workspaceSlug, dashboardId, widgetId, current.revision);
      runInAction(() => {
        delete this.widgetDataByKey[wKey];
        delete this.widgetLoadingByKey[wKey];
        delete this.widgetErrorByKey[wKey];
        const latest = this.dashboardDetails[key];
        if (latest && nextRev !== undefined) {
          this.dashboardDetails[key] = { ...latest, revision: nextRev };
        }
        this.revisionConflictByBoard[key] = false;
      });
      // §5.2: DELETE Widget reflows server layout; re-fetch detail to sync layout & revision.
      await this.fetchDashboardDetail(workspaceSlug, dashboardId);
    } catch (error) {
      this.handleWriteError(workspaceSlug, dashboardId, error);
    }
  };

  fetchShares = async (workspaceSlug: string, dashboardId: string): Promise<TCustomDashboardShare[]> => {
    try {
      const response = await customDashboardService.getShares(workspaceSlug, dashboardId);
      const key = boardKey(workspaceSlug, dashboardId);
      runInAction(() => {
        this.sharesByBoard[key] = response.shares;
        const latest = this.dashboardDetails[key];
        if (latest) {
          this.dashboardDetails[key] = { ...latest, revision: response.revision };
        }
      });
      return response.shares;
    } catch (error) {
      throw parseCustomDashboardApiError(error);
    }
  };

  updateShares = async (
    workspaceSlug: string,
    dashboardId: string,
    shares: TCustomDashboardShare[]
  ): Promise<TCustomDashboardShare[]> => {
    const key = boardKey(workspaceSlug, dashboardId);
    const current = this.dashboardDetails[key];
    if (!current) throw { message: "Dashboard not loaded" } satisfies TCustomDashboardApiError;
    try {
      const response = await customDashboardService.updateShares(workspaceSlug, dashboardId, shares, current.revision);
      runInAction(() => {
        this.sharesByBoard[key] = response.shares;
        const latest = this.dashboardDetails[key];
        if (latest) {
          this.dashboardDetails[key] = { ...latest, revision: response.revision };
          this.syncBoardCardInList(workspaceSlug, this.dashboardDetails[key]);
        }
        this.revisionConflictByBoard[key] = false;
      });
      return response.shares;
    } catch (error) {
      this.handleWriteError(workspaceSlug, dashboardId, error);
    }
  };

  fetchWidgetData = async (
    workspaceSlug: string,
    dashboardId: string,
    widgetId: string,
    opts?: { per_page?: number; cursor?: string }
  ): Promise<TWidgetDataResponse | undefined> => {
    const wKey = widgetKey(workspaceSlug, dashboardId, widgetId);
    const bKey = boardKey(workspaceSlug, dashboardId);
    this.widgetAbortControllers.get(wKey)?.abort();
    const controller = new AbortController();
    this.widgetAbortControllers.set(wKey, controller);

    runInAction(() => {
      this.widgetLoadingByKey[wKey] = true;
      this.widgetErrorByKey[wKey] = null;
    });

    try {
      const tempFilters = this.tempFiltersByBoard[bKey];
      const response = await customDashboardService.queryWidgetData(
        workspaceSlug,
        dashboardId,
        widgetId,
        {
          filters: tempFilters,
          ...(opts?.per_page !== undefined ? { per_page: opts.per_page } : {}),
          ...(opts?.cursor ? { cursor: opts.cursor } : {}),
        },
        controller.signal
      );
      if (this.widgetAbortControllers.get(wKey) !== controller || controller.signal.aborted) {
        return undefined;
      }
      this.widgetAbortControllers.delete(wKey);
      runInAction(() => {
        this.widgetDataByKey[wKey] = response;
        this.widgetLoadingByKey[wKey] = false;
        this.widgetErrorByKey[wKey] = null;
      });
      return response;
    } catch (error) {
      if (this.widgetAbortControllers.get(wKey) === controller) {
        this.widgetAbortControllers.delete(wKey);
      }
      const parsed = parseCustomDashboardApiError(error);
      if (parsed.isAborted) {
        runInAction(() => {
          if (!this.widgetAbortControllers.has(wKey)) {
            this.widgetLoadingByKey[wKey] = false;
          }
        });
        return undefined;
      }
      runInAction(() => {
        this.widgetErrorByKey[wKey] = parsed;
        this.widgetLoadingByKey[wKey] = false;
      });
      if (isRevisionConflictError(parsed)) {
        runInAction(() => {
          this.revisionConflictByBoard[bKey] = true;
        });
        void this.fetchDashboardDetail(workspaceSlug, dashboardId).catch(() => {});
      }
      return undefined;
    }
  };

  loadAllWidgetData = async (workspaceSlug: string, dashboardId: string): Promise<void> => {
    const detail = this.dashboardDetails[boardKey(workspaceSlug, dashboardId)];
    if (!detail) return;
    this.abortBoardWidgetRequests(workspaceSlug, dashboardId);
    const orderedIds =
      detail.layout.items.length > 0
        ? detail.layout.items.map((item) => item.widget_id)
        : detail.widgets.map((widget) => widget.id);
    const widgetIdSet = new Set(detail.widgets.map((w) => w.id));
    const queue = orderedIds.filter((id) => widgetIdSet.has(id));
    for (const widget of detail.widgets) {
      if (!queue.includes(widget.id)) queue.push(widget.id);
    }

    let cursor = 0;
    const worker = async (): Promise<void> => {
      if (cursor >= queue.length) return;
      const index = cursor++;
      const id = queue[index];
      if (id) {
        await this.fetchWidgetData(workspaceSlug, dashboardId, id);
      }
      await worker();
    };

    const poolSize = Math.min(CUSTOM_DASHBOARD_MAX_WIDGET_CONCURRENCY, queue.length);
    await Promise.all(Array.from({ length: poolSize }, () => worker()));
  };
}
