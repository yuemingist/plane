/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi, beforeEach } from "vitest";
import type { TCustomDashboardDetail, TWidgetDataResponse } from "@plane/types";
import { customDashboardService } from "@/services/custom-dashboard.service";
import { CustomDashboardStore } from "./custom-dashboard.store";

function makeDetail(overrides?: Partial<TCustomDashboardDetail>): TCustomDashboardDetail {
  return {
    id: "board-1",
    name: "Sprint overview",
    description: "Across teams",
    visibility: "private",
    owner_id: "user-1",
    project_ids: ["proj-1", "proj-2"],
    my_access: "owner",
    revision: 3,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    filters: { project_ids: ["proj-1"] },
    layout: {
      version: 1,
      columns: 12,
      items: [
        { widget_id: "w-1", order: 0, x: 0, y: 0, col_span: 6, row_span: 1 },
        { widget_id: "w-2", order: 1, x: 6, y: 0, col_span: 6, row_span: 1 },
      ],
    },
    widgets: [
      {
        id: "w-1",
        type: "counter",
        title: "Open items",
        config: { metric: "open_count" },
        filters: {},
      },
      {
        id: "w-2",
        type: "bar",
        title: "By state",
        config: { group_by: "state_group", metric: "issue_count", limit: 10 },
        filters: {},
      },
    ],
    ...overrides,
  };
}

describe("CustomDashboardStore", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("loads board detail, seeds tempFilters from board default filters, and respects revision", async () => {
    const store = new CustomDashboardStore();
    const detail = makeDetail();
    const retrieveSpy = vi.spyOn(customDashboardService, "retrieve").mockResolvedValue(detail);

    const loaded = await store.fetchDashboardDetail("ws", "board-1");

    expect(retrieveSpy).toHaveBeenCalledWith("ws", "board-1");
    expect(loaded.revision).toBe(3);
    expect(store.getTempFilters("ws", "board-1")).toEqual({ project_ids: ["proj-1"] });
  });

  it("passes current revision on updateDashboard and handles 409 revision_conflict by refreshing detail", async () => {
    const store = new CustomDashboardStore();
    vi.spyOn(customDashboardService, "retrieve").mockResolvedValueOnce(makeDetail({ revision: 3 }));
    await store.fetchDashboardDetail("ws", "board-1");

    const refreshed = makeDetail({ revision: 7, name: "Updated remotely" });
    vi.spyOn(customDashboardService, "retrieve").mockResolvedValueOnce(refreshed);
    const updateSpy = vi.spyOn(customDashboardService, "update").mockRejectedValueOnce({
      response: { status: 409, data: { code: "revision_conflict", message: "Stale revision" } },
    });

    await expect(store.updateDashboard("ws", "board-1", { name: "My edit" })).rejects.toMatchObject({
      status: 409,
      code: "revision_conflict",
    });

    expect(updateSpy).toHaveBeenCalledWith("ws", "board-1", { name: "My edit" }, 3);
    expect(store.revisionConflictByBoard["ws:board-1"]).toBe(true);
    await vi.waitFor(() => {
      expect(store.getDashboardDetail("ws", "board-1")?.revision).toBe(7);
    });
  });

  it("re-fetches full board detail after DELETE widget succeeds", async () => {
    const store = new CustomDashboardStore();
    vi.spyOn(customDashboardService, "retrieve").mockResolvedValueOnce(makeDetail({ revision: 4 }));
    await store.fetchDashboardDetail("ws", "board-1");

    const removeWidgetSpy = vi.spyOn(customDashboardService, "deleteWidget").mockResolvedValueOnce(5);
    const afterDelete = makeDetail({
      revision: 5,
      widgets: [makeDetail().widgets[1]],
      layout: {
        version: 1,
        columns: 12,
        items: [{ widget_id: "w-2", order: 0, x: 0, y: 0, col_span: 6, row_span: 1 }],
      },
    });
    const retrieveAfterSpy = vi.spyOn(customDashboardService, "retrieve").mockResolvedValueOnce(afterDelete);

    await store.deleteWidget("ws", "board-1", "w-1");

    expect(removeWidgetSpy).toHaveBeenCalledWith("ws", "board-1", "w-1", 4);
    expect(retrieveAfterSpy).toHaveBeenCalledWith("ws", "board-1");
    expect(store.getDashboardDetail("ws", "board-1")?.widgets.map((w) => w.id)).toEqual(["w-2"]);
    expect(store.getDashboardDetail("ws", "board-1")?.revision).toBe(5);
  });

  it("limits concurrent widget data requests to max 4 and aborts stale in-flight requests", async () => {
    const store = new CustomDashboardStore();
    const sixWidgets = Array.from({ length: 6 }, (_, i) => ({
      id: `w-${i + 1}`,
      type: "counter" as const,
      title: `KPI ${i + 1}`,
      config: { metric: "issue_count" as const },
      filters: {},
    }));
    vi.spyOn(customDashboardService, "retrieve").mockResolvedValueOnce(
      makeDetail({
        widgets: sixWidgets,
        layout: {
          version: 1,
          columns: 12,
          items: sixWidgets.map((w, order) => ({
            widget_id: w.id,
            order,
            x: 0,
            y: order,
            col_span: 4 as const,
            row_span: 1 as const,
          })),
        },
      })
    );
    await store.fetchDashboardDetail("ws", "board-1");

    let activeCount = 0;
    let maxActive = 0;
    const resolvers: Record<string, (res: TWidgetDataResponse) => void> = {};

    vi.spyOn(customDashboardService, "queryWidgetData").mockImplementation(
      (_ws, _bId, widgetId) =>
        new Promise<TWidgetDataResponse>((resolve) => {
          activeCount += 1;
          maxActive = Math.max(maxActive, activeCount);
          resolvers[widgetId] = (val) => {
            activeCount -= 1;
            resolve(val);
          };
        })
    );

    const loadPromise = store.loadAllWidgetData("ws", "board-1");
    await vi.waitFor(() => {
      expect(maxActive).toBe(4);
    });
    expect(Object.keys(resolvers)).toHaveLength(4);

    for (const id of Object.keys(resolvers)) {
      resolvers[id]({ widget_id: id, type: "counter", revision: 3, data: { value: 10 } });
    }
    await vi.waitFor(() => {
      expect(Object.keys(resolvers)).toHaveLength(6);
    });
    for (const id of ["w-5", "w-6"]) {
      resolvers[id]({ widget_id: id, type: "counter", revision: 3, data: { value: 20 } });
    }
    await loadPromise;
    expect(maxActive).toBe(4);
    expect(store.getWidgetData("ws", "board-1", "w-6")?.data).toEqual({ value: 20 });

    // Stale AbortController cancellation on superseded fetchWidgetData
    let firstAborted = false;
    vi.spyOn(customDashboardService, "queryWidgetData").mockImplementation((_ws, _bId, widgetId, _body, signal) => {
      return new Promise<TWidgetDataResponse>((resolve, reject) => {
        if (!firstAborted && signal) {
          signal.addEventListener("abort", () => {
            firstAborted = true;
            reject({ name: "CanceledError", code: "ERR_CANCELED" });
          });
          return;
        }
        resolve({ widget_id: widgetId, type: "counter", revision: 3, data: { value: 99 } });
      });
    });

    const staleCall = store.fetchWidgetData("ws", "board-1", "w-1");
    const freshCall = store.fetchWidgetData("ws", "board-1", "w-1");
    await Promise.all([staleCall, freshCall]);

    expect(firstAborted).toBe(true);
    expect(store.getWidgetData("ws", "board-1", "w-1")?.data).toEqual({ value: 99 });
  });

  it("propagates PUT B/shares/ invalid_share_target error code cleanly", async () => {
    const store = new CustomDashboardStore();
    vi.spyOn(customDashboardService, "retrieve").mockResolvedValueOnce(makeDetail({ revision: 9 }));
    await store.fetchDashboardDetail("ws", "board-1");

    const replaceSharesSpy = vi.spyOn(customDashboardService, "updateShares").mockRejectedValueOnce({
      response: { status: 400, data: { code: "invalid_share_target", message: "Guests cannot be shared with" } },
    });

    await expect(store.updateShares("ws", "board-1", [{ user_id: "guest-1", role: "viewer" }])).rejects.toMatchObject({
      status: 400,
      code: "invalid_share_target",
    });

    expect(replaceSharesSpy).toHaveBeenCalledWith("ws", "board-1", [{ user_id: "guest-1", role: "viewer" }], 9);
  });
});
