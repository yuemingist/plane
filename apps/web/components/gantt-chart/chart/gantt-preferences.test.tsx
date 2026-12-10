/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type React from "react";
import { render, waitFor } from "@testing-library/react";
import { makeAutoObservable, runInAction } from "mobx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChartDataType, IGanttBlock, TGanttViews } from "@plane/types";
import { EStartOfTheWeek } from "@plane/types";
import { ChartViewRoot } from "@/components/gantt-chart/chart/root";
import { getItemPositionWidth, weekView } from "@/components/gantt-chart/views";

const mocks = vi.hoisted(() => ({
  calendarShowWeekends: null as boolean | null | undefined,
  startOfWeek: 0 as EStartOfTheWeek,
  timelineState: null as {
    currentView: TGanttViews;
    currentViewData: ChartDataType | undefined;
    renderView: unknown;
    updateCurrentView: (view: TGanttViews) => void;
    updateCurrentViewData: (data: ChartDataType) => void;
    updateRenderView: (payload: unknown) => void;
    updateAllBlocksOnChartChangeWhileDragging: (width: number) => void;
  } | null,
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/lib/store-context", () => ({
  StoreContext: {},
}));

vi.mock("@/hooks/store/user", () => ({
  useUserProfile: () => ({
    data: {
      calendar_show_weekends: mocks.calendarShowWeekends,
      start_of_the_week: mocks.startOfWeek,
    },
  }),
}));

vi.mock("@/hooks/use-timeline-chart", () => ({
  useTimeLineChartStore: () => mocks.timelineState!,
}));

vi.mock("@/components/core/multiple-select", () => ({
  MultipleSelectGroup: ({ children }: { children: (helpers: unknown) => React.ReactNode }) => <>{children({})}</>,
}));

vi.mock("@/components/gantt-chart/chart/header", () => ({
  GanttChartHeader: () => <div data-testid="gantt-header" />,
}));

vi.mock("@/components/gantt-chart/sidebar/root", () => ({
  GanttChartSidebar: () => <div data-testid="gantt-sidebar" />,
}));

vi.mock("@/components/gantt-chart/blocks/block-row-list", () => ({
  GanttChartRowList: () => <div data-testid="gantt-row-list" />,
}));

vi.mock("@/components/gantt-chart/blocks/blocks-list", () => ({
  GanttChartBlocksList: () => <div data-testid="gantt-blocks-list" />,
}));

vi.mock("@/components/gantt-chart/chart/timeline-drag-helper", () => ({
  TimelineDragHelper: () => null,
}));

vi.mock("@/components/gantt-chart/chart/dependency-arrows-overlay", () => ({
  DependencyArrowsOverlay: () => null,
}));

vi.mock("@/components/issues/bulk-operations", () => ({
  IssueBulkOperationsRoot: () => null,
}));

const renderChartViewRoot = () =>
  render(
    <ChartViewRoot
      border={false}
      title="Timeline"
      loaderTitle="Loading"
      blockIds={[]}
      blockUpdateHandler={vi.fn()}
      blockToRender={() => null}
      sidebarToRender={() => null}
      enableBlockLeftResize={false}
      enableBlockRightResize={false}
      enableBlockMove={false}
      enableReorder={false}
      enableAddBlock={false}
      enableSelection={false}
      enableDependency={false}
      bottomSpacing={false}
      showAllBlocks={false}
      showToday
    />
  );

describe("Gantt ChartViewRoot calendar_show_weekends tri-state & start_of_the_week", () => {
  beforeEach(() => {
    mocks.calendarShowWeekends = null;
    mocks.startOfWeek = EStartOfTheWeek.SUNDAY;
    const state = makeAutoObservable(
      {
        currentView: "week" as TGanttViews,
        currentViewData: undefined as ChartDataType | undefined,
        renderView: [] as unknown,
        updateCurrentView(view: TGanttViews) {
          this.currentView = view;
        },
        updateCurrentViewData(data: ChartDataType) {
          this.currentViewData = data;
        },
        updateRenderView(payload: unknown) {
          this.renderView = payload;
        },
        updateAllBlocksOnChartChangeWhileDragging: vi.fn(),
      },
      {},
      { autoBind: true }
    );
    mocks.timelineState = state;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("controls weekend shading across tri-state calendar_show_weekends (null/true show, false hides) without altering day columns or block alignment", async () => {
    // 1. null -> defaults to showing weekend shading
    mocks.calendarShowWeekends = null;
    const { container, rerender } = renderChartViewRoot();

    await waitFor(() => {
      const renderView = mocks.timelineState?.renderView;
      expect(Array.isArray(renderView)).toBe(true);
      expect((renderView as unknown[]).length).toBeGreaterThan(0);
    });

    const weekCount = (mocks.timelineState!.renderView as unknown[]).length;
    const initialColumns = container.querySelectorAll('[style*="width: 60px"]');
    // Header sub-titles + body columns = 2 * 7 * weekCount
    expect(initialColumns).toHaveLength(weekCount * 14);
    expect(container.querySelectorAll(".bg-surface-2")).toHaveLength(weekCount * 2);

    const sampleBlock: IGanttBlock = {
      id: "item-1",
      name: "Item 1",
      sort_order: 1,
      data: {},
      start_date: "2026-12-07",
      target_date: "2026-12-13",
    };
    const posWithWeekendsDefault = getItemPositionWidth(mocks.timelineState!.currentViewData!, sampleBlock);

    // 2. true -> explicitly shows weekend shading
    mocks.calendarShowWeekends = true;
    rerender(
      <ChartViewRoot
        border={false}
        title="Timeline"
        loaderTitle="Loading"
        blockIds={[]}
        blockUpdateHandler={vi.fn()}
        blockToRender={() => null}
        sidebarToRender={() => null}
        enableBlockLeftResize={false}
        enableBlockRightResize={false}
        enableBlockMove={false}
        enableReorder={false}
        enableAddBlock={false}
        enableSelection={false}
        enableDependency={false}
        bottomSpacing={false}
        showAllBlocks={false}
        showToday
      />
    );
    expect(container.querySelectorAll(".bg-surface-2")).toHaveLength(weekCount * 2);

    // 3. false -> hides weekend shading while keeping 7 day columns & pixel alignment intact
    mocks.calendarShowWeekends = false;
    rerender(
      <ChartViewRoot
        border={false}
        title="Timeline"
        loaderTitle="Loading"
        blockIds={[]}
        blockUpdateHandler={vi.fn()}
        blockToRender={() => null}
        sidebarToRender={() => null}
        enableBlockLeftResize={false}
        enableBlockRightResize={false}
        enableBlockMove={false}
        enableReorder={false}
        enableAddBlock={false}
        enableSelection={false}
        enableDependency={false}
        bottomSpacing={false}
        showAllBlocks={false}
        showToday
      />
    );
    expect(container.querySelectorAll(".bg-surface-2")).toHaveLength(0);
    expect(container.querySelectorAll('[style*="width: 60px"]')).toHaveLength(weekCount * 14);

    const posWithWeekendsHidden = getItemPositionWidth(mocks.timelineState!.currentViewData!, sampleBlock);
    expect(posWithWeekendsHidden).toEqual(posWithWeekendsDefault);
  });

  it("regenerates WeekChartView day order and weekend metadata when start_of_the_week changes", async () => {
    mocks.calendarShowWeekends = true;
    mocks.startOfWeek = EStartOfTheWeek.SUNDAY;

    const { container, rerender } = renderChartViewRoot();

    await waitFor(() => {
      const weeks = mocks.timelineState?.renderView as ReturnType<typeof weekView.generateChart>["payload"];
      expect(weeks.length).toBeGreaterThan(0);
      expect(weeks[0].children?.[0].day).toBe(EStartOfTheWeek.SUNDAY);
    });

    // Switch start_of_the_week to Monday
    mocks.startOfWeek = EStartOfTheWeek.MONDAY;
    rerender(
      <ChartViewRoot
        border={false}
        title="Timeline"
        loaderTitle="Loading"
        blockIds={[]}
        blockUpdateHandler={vi.fn()}
        blockToRender={() => null}
        sidebarToRender={() => null}
        enableBlockLeftResize={false}
        enableBlockRightResize={false}
        enableBlockMove={false}
        enableReorder={false}
        enableAddBlock={false}
        enableSelection={false}
        enableDependency={false}
        bottomSpacing={false}
        showAllBlocks={false}
        showToday
      />
    );

    await waitFor(() => {
      const weeks = mocks.timelineState?.renderView as ReturnType<typeof weekView.generateChart>["payload"];
      expect(weeks[0].children?.[0].day).toBe(EStartOfTheWeek.MONDAY);
      expect(weeks[0].children?.[5].isWeekend).toBe(true);
      expect(weeks[0].children?.[6].isWeekend).toBe(true);
      expect(weeks[0].children?.[0].isWeekend).toBe(false);
    });

    runInAction(() => {
      const weeks = mocks.timelineState?.renderView as ReturnType<typeof weekView.generateChart>["payload"];
      expect(container.querySelectorAll(".bg-surface-2")).toHaveLength(weeks.length * 2);
    });
  });
});
