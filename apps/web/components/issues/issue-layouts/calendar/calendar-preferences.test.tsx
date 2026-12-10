/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import enCommon from "../../../../../../packages/i18n/src/locales/en/common.json";
import type { ChartDataType } from "@plane/types";
import { EStartOfTheWeek } from "@plane/types";
import { monthView, type IMonthView } from "@/components/gantt-chart/views/month-view";
import { BaseCalendarRoot } from "@/components/issues/issue-layouts/calendar/base-calendar-root";
import { CalendarOptionsDropdown } from "@/components/issues/issue-layouts/calendar/dropdowns/options-dropdown";
import { CalendarWeekDays } from "@/components/issues/issue-layouts/calendar/week-days";
import { CalendarWeekHeader } from "@/components/issues/issue-layouts/calendar/week-header";
import { resolveCalendarShowWeekends } from "@/lib/preferences/calendar";
import type { IProjectIssuesFilter } from "@/store/issue/project";

const mocks = vi.hoisted(() => ({
  calendarShowWeekends: null as boolean | null | undefined,
  startOfWeek: 0 as EStartOfTheWeek,
  viewShowWeekends: false,
  updateFilters: vi.fn(),
  fetchIssues: vi.fn(),
}));

function lookupCommon(key: string): string {
  const parts = key.split(".");
  let cur: unknown = enCommon;
  for (const part of parts) {
    if (cur && typeof cur === "object" && part in cur) {
      cur = (cur as Record<string, unknown>)[part];
    } else {
      return key;
    }
  }
  return typeof cur === "string" ? cur : key;
}

vi.mock("next/navigation", () => ({
  useParams: () => ({ workspaceSlug: "team", projectId: "proj-1" }),
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => lookupCommon(key) }),
}));

vi.mock("@plane/blocks/toast", () => ({
  setToast: vi.fn(),
}));

vi.mock("@/hooks/store/user", () => ({
  useUserProfile: () => ({
    data: {
      calendar_show_weekends: mocks.calendarShowWeekends,
      start_of_the_week: mocks.startOfWeek,
    },
  }),
  useUserPermissions: () => ({
    allowPermissions: () => true,
  }),
}));

vi.mock("@/hooks/use-window-size", () => ({
  default: () => [1280, 800],
}));

vi.mock("@/hooks/use-issue-layout-store", () => ({
  useIssueStoreType: () => "PROJECT",
}));

vi.mock("@/hooks/use-issues-actions", () => ({
  useIssuesActions: () => ({
    fetchIssues: mocks.fetchIssues,
    fetchNextIssues: vi.fn(),
    quickAddIssue: vi.fn(),
    updateIssue: vi.fn(),
    removeIssue: vi.fn(),
    removeIssueFromView: vi.fn(),
    archiveIssue: vi.fn(),
    restoreIssue: vi.fn(),
    updateFilters: mocks.updateFilters,
  }),
}));

vi.mock("@/hooks/store/use-issues", () => ({
  useIssues: () => ({
    issues: {
      viewFlags: { enableInlineEditing: true, enableIssueCreation: true, enableQuickAdd: true },
      groupedIssueIds: {},
      getPaginationData: () => undefined,
      getGroupIssueCount: () => 0,
    },
    issuesFilter: {
      issueFilters: {
        displayFilters: {
          calendar: {
            layout: "week",
            show_weekends: mocks.viewShowWeekends,
          },
        },
      },
    },
    issueMap: {},
  }),
}));

vi.mock("@/hooks/store/use-calendar-view", () => ({
  useCalendarView: () => ({
    calendarFilters: {
      activeMonthDate: new Date(2026, 11, 10),
      activeWeekDate: new Date(2026, 11, 10),
    },
    calendarPayload: { "y-2026": { "m-11": {} } },
    allWeeksOfActiveMonth: {},
    allDaysOfActiveWeek: {
      "2026-12-06": {
        date: new Date(2026, 11, 6),
        year: 2026,
        month: 11,
        day: 6,
        week: 49,
        is_current_month: true,
        is_current_week: true,
        is_today: false,
      },
      "2026-12-07": {
        date: new Date(2026, 11, 7),
        year: 2026,
        month: 11,
        day: 7,
        week: 49,
        is_current_month: true,
        is_current_week: true,
        is_today: false,
      },
      "2026-12-08": {
        date: new Date(2026, 11, 8),
        year: 2026,
        month: 11,
        day: 8,
        week: 49,
        is_current_month: true,
        is_current_week: true,
        is_today: false,
      },
      "2026-12-09": {
        date: new Date(2026, 11, 9),
        year: 2026,
        month: 11,
        day: 9,
        week: 49,
        is_current_month: true,
        is_current_week: true,
        is_today: false,
      },
      "2026-12-10": {
        date: new Date(2026, 11, 10),
        year: 2026,
        month: 11,
        day: 10,
        week: 49,
        is_current_month: true,
        is_current_week: true,
        is_today: true,
      },
      "2026-12-11": {
        date: new Date(2026, 11, 11),
        year: 2026,
        month: 11,
        day: 11,
        week: 49,
        is_current_month: true,
        is_current_week: true,
        is_today: false,
      },
      "2026-12-12": {
        date: new Date(2026, 11, 12),
        year: 2026,
        month: 11,
        day: 12,
        week: 49,
        is_current_month: true,
        is_current_week: true,
        is_today: false,
      },
    },
    getStartAndEndDate: () => ({ startDate: "2026-12-06", endDate: "2026-12-12" }),
    updateCalendarPayload: vi.fn(),
  }),
}));

vi.mock("@/components/issues/issue-layouts/calendar/day-tile", () => ({
  CalendarDayTile: ({ date }: { date: { date: Date } }) => (
    <div data-testid={`day-tile-${date.date.getDay()}`}>{date.date.toDateString()}</div>
  ),
}));

vi.mock("@/components/issues/issue-layouts/calendar/header", () => ({
  CalendarHeader: () => <div data-testid="calendar-header" />,
}));

vi.mock("@/components/issues/issue-layouts/calendar/issue-blocks", () => ({
  CalendarIssueBlocks: () => <div data-testid="calendar-mobile-blocks" />,
}));

vi.mock("@/components/issues/issue-layouts/issue-layout-HOC", () => ({
  IssueLayoutHOC: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

describe("Calendar tri-state calendar_show_weekends, start_of_the_week, and Timeline monthView", () => {
  beforeEach(() => {
    if (typeof Element !== "undefined" && !Element.prototype.getAnimations) {
      Reflect.defineProperty(Element.prototype, "getAnimations", {
        value: () => [],
        configurable: true,
      });
    }
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    mocks.calendarShowWeekends = null;
    mocks.startOfWeek = EStartOfTheWeek.SUNDAY;
    mocks.viewShowWeekends = false;
    mocks.updateFilters.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    mocks.updateFilters.mockReset();
    mocks.fetchIssues.mockReset();
  });

  it("resolves tri-state calendar_show_weekends correctly (null follows view, true always shows, false always hides)", () => {
    expect(resolveCalendarShowWeekends(null, false)).toBe(false);
    expect(resolveCalendarShowWeekends(null, true)).toBe(true);
    expect(resolveCalendarShowWeekends(true, false)).toBe(true);
    expect(resolveCalendarShowWeekends(false, true)).toBe(false);
  });

  it("renders 5 vs 7 columns in BaseCalendarRoot according to tri-state calendar_show_weekends and orders by start_of_the_week", () => {
    mocks.startOfWeek = EStartOfTheWeek.MONDAY;

    // 1. Follow view (null) with viewShowWeekends=false -> 5 weekday columns
    mocks.calendarShowWeekends = null;
    mocks.viewShowWeekends = false;
    const { rerender } = render(<BaseCalendarRoot QuickActions={() => null} />);
    expect(screen.queryByText("Sun")).toBeNull();
    expect(screen.queryByText("Sat")).toBeNull();
    expect(screen.getAllByTestId(/^day-tile-/)).toHaveLength(5);

    // 2. Follow view (null) with viewShowWeekends=true -> 7 columns starting Monday
    mocks.viewShowWeekends = true;
    rerender(<BaseCalendarRoot QuickActions={() => null} />);
    expect(screen.getByText("Sun")).toBeTruthy();
    expect(screen.getByText("Sat")).toBeTruthy();
    const tilesAll = screen.getAllByTestId(/^day-tile-/);
    expect(tilesAll).toHaveLength(7);
    expect(tilesAll[0].getAttribute("data-testid")).toBe("day-tile-1"); // Monday first

    // 3. Always hide (false) overrides viewShowWeekends=true -> 5 columns
    mocks.calendarShowWeekends = false;
    mocks.viewShowWeekends = true;
    rerender(<BaseCalendarRoot QuickActions={() => null} />);
    expect(screen.queryByText("Sun")).toBeNull();
    expect(screen.getAllByTestId(/^day-tile-/)).toHaveLength(5);

    // 4. Always show (true) overrides viewShowWeekends=false -> 7 columns
    mocks.calendarShowWeekends = true;
    mocks.viewShowWeekends = false;
    rerender(<BaseCalendarRoot QuickActions={() => null} />);
    expect(screen.getByText("Sat")).toBeTruthy();
    expect(screen.getAllByTestId(/^day-tile-/)).toHaveLength(7);
  });

  it("orders CalendarWeekHeader and CalendarWeekDays by start_of_the_week", () => {
    mocks.startOfWeek = EStartOfTheWeek.MONDAY;
    const { container } = render(<CalendarWeekHeader isLoading={false} showWeekends />);
    const headers = Array.from(container.firstElementChild?.children ?? []).map((el) => el.textContent);
    expect(headers).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);

    const fakeFilterStore = {
      issueFilters: { displayFilters: { calendar: { layout: "week", show_weekends: true } } },
    } as unknown as IProjectIssuesFilter;
    const week = {
      "2026-12-06": {
        date: new Date(2026, 11, 6),
        year: 2026,
        month: 11,
        day: 6,
        week: 49,
        is_current_month: true,
        is_current_week: true,
        is_today: false,
      },
      "2026-12-07": {
        date: new Date(2026, 11, 7),
        year: 2026,
        month: 11,
        day: 7,
        week: 49,
        is_current_month: true,
        is_current_week: true,
        is_today: false,
      },
    };
    render(
      <CalendarWeekDays
        issuesFilterStore={fakeFilterStore}
        issues={{}}
        groupedIssueIds={{}}
        week={week}
        quickActions={() => null}
        loadMoreIssues={vi.fn()}
        getPaginationData={() => undefined}
        getGroupIssueCount={() => 0}
        handleDragAndDrop={vi.fn()}
        selectedDate={new Date(2026, 11, 7)}
        setSelectedDate={vi.fn()}
        canEditProperties={() => true}
      />
    );
    const renderedTiles = screen.getAllByTestId(/^day-tile-/);
    expect(renderedTiles.map((el) => el.getAttribute("data-testid"))).toEqual(["day-tile-1", "day-tile-0"]);
  });

  it("disables view weekend toggle in CalendarOptionsDropdown when overridden by profile preference", async () => {
    const fakeFilterStore = {
      issueFilters: { displayFilters: { calendar: { layout: "month", show_weekends: false } } },
    } as unknown as IProjectIssuesFilter;

    mocks.calendarShowWeekends = true;
    render(<CalendarOptionsDropdown issuesFilterStore={fakeFilterStore} updateFilters={mocks.updateFilters} />);

    fireEvent.click(screen.getByRole("button", { name: "Options" }));
    const checkbox = await screen.findByRole("menuitemcheckbox", { name: /Show weekends/ });
    expect(checkbox.getAttribute("aria-checked")).toBe("true");
    expect(checkbox.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("Controlled by profile preferences")).toBeTruthy();

    fireEvent.click(checkbox);
    expect(mocks.updateFilters).not.toHaveBeenCalled();
  });

  it("passes startOfWeek into Timeline monthView.generateChart", () => {
    const payload: ChartDataType = {
      key: "month",
      data: {
        currentDate: new Date(2026, 11, 10),
        startDate: new Date(2026, 11, 1),
        endDate: new Date(2026, 11, 31),
        approxFilterRange: 1,
        dayWidth: 32,
      },
    } as unknown as ChartDataType;

    const result = monthView.generateChart(payload, null, undefined, EStartOfTheWeek.MONDAY);
    const viewPayload = result.payload as IMonthView;
    expect(viewPayload.weeks.length).toBeGreaterThan(0);
    expect(viewPayload.weeks[0].startDate.getDay()).toBe(EStartOfTheWeek.MONDAY);
  });
});
