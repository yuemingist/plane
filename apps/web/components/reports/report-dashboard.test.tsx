/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { AxiosHeaders } from "axios";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { EUserProjectRoles } from "@plane/types";
import type { TReportBreakdownResponse, TReportIssueRow, TReportPage, TReportSummary } from "@plane/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import ReportsPage from "@/app/(all)/[workspaceSlug]/(projects)/reports/page";
import { issueTimeLogService } from "@/services/issue/issue-time-log.service";
import { workspaceReportService } from "@/services/workspace-report.service";
import { getReportDateRange, reportChartData } from "./chart-data";

const pushSpy = vi.hoisted(() => vi.fn());

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key, currentLocale: "en" }),
}));

vi.mock("@/hooks/use-app-router", () => ({
  useAppRouter: () => ({ push: pushSpy }),
}));

vi.mock("@/components/core/app-header", () => ({ AppHeader: () => null }));
vi.mock("@/components/core/page-title", () => ({ PageHead: () => null }));
vi.mock("@/components/common/breadcrumb-link", () => ({ BreadcrumbLink: () => null }));
const permissions = vi.hoisted(() => ({ allow: true }));
vi.mock("@/hooks/store/user", () => ({
  useUser: () => ({ data: { id: "u1" } }),
  useUserPermissions: () => ({ allowPermissions: () => permissions.allow }),
}));
vi.mock("@/hooks/store/use-project", async () => {
  const { computedFn } = await import("mobx-utils");
  const getPartialProjectById = computedFn(
    (id: string) => ({
      id,
      name: id === "p1" ? "First project" : "Joinable project",
      member_role: id === "p1" ? EUserProjectRoles.MEMBER : null,
    }),
    true
  );
  getPartialProjectById("p1");
  return { useProject: () => ({ workspaceProjectIds: ["p1", "open"], getPartialProjectById }) };
});

vi.mock("@/components/dropdowns/project/project-select", () => ({
  ProjectSelect: ({
    value,
    onChange,
    filterOption,
  }: {
    value: string[];
    onChange: (ids: string[]) => void;
    filterOption?: (id: string) => boolean;
  }) => (
    <select
      aria-label="common.project"
      value={value.join(",")}
      onChange={(event) => onChange(event.target.value ? event.target.value.split(",") : [])}
    >
      <option value="">All projects</option>
      {["p1", "open"]
        .filter((id) => (filterOption ? filterOption(id) : true))
        .map((id) => (
          <option key={id} value={id}>
            {id === "p1" ? "First project" : "Joinable project"}
          </option>
        ))}
    </select>
  ),
}));

vi.mock("@/components/dropdowns/member/member-select", () => ({
  MemberSelect: () => <div data-testid="workspace-timelog-member-select" />,
}));

vi.mock("@plane/blocks/property-select", () => ({
  DateRangeSelect: ({
    onChange,
  }: {
    value: { from: Date | null; to: Date | null };
    onChange: (range: { from: Date | null; to: Date | null }) => void;
  }) => (
    <button
      type="button"
      onClick={() =>
        onChange({
          from: new Date("2026-05-01T00:00:00Z"),
          to: new Date("2026-05-30T00:00:00Z"),
        })
      }
    >
      Pick report range
    </button>
  ),
}));

// JSDOM has no layout; keep the chart's accessible data representation and mock sizing only.
vi.mock("recharts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("recharts")>()),
  ResponsiveContainer: () => null,
}));

const empty: TReportSummary = {
  issues_by_type: [],
  issues_by_state_group: [],
  property_breakdown: [],
  timelog_by_type: [],
  timelog_by_day: [],
};

const summary: TReportSummary = {
  issues_by_type: [
    { type_id: "bug", type_name: "Bug", count: 3 },
    { type_id: null, type_name: null, count: 1 },
  ],
  issues_by_state_group: [{ group: "started", count: 4 }],
  property_breakdown: [
    { property_id: "impact", property_name: "Impact", options: [{ option_name: "High", count: 2 }] },
    { property_id: "region", property_name: "Region", options: [{ option_name: "Europe", count: 1 }] },
  ],
  timelog_by_type: [{ type_id: "bug", type_name: "Bug", total_minutes: 200 }],
  timelog_by_day: [{ date: "2026-06-01", total_minutes: 200 }],
};

const breakdown1D: TReportBreakdownResponse = {
  group_by: "project",
  group_by2: null,
  total_count: 4,
  next_cursor: null,
  results: [
    { bucket: { key: "p1", label: "First project" }, count: 3 },
    { bucket: { key: null, label: null }, count: 1 },
  ],
};

const breakdown2D: TReportBreakdownResponse = {
  group_by: "project",
  group_by2: "priority",
  total_count: 4,
  next_cursor: null,
  results: [{ bucket: { key: "p1", label: "First project" }, bucket2: { key: "high", label: "High" }, count: 2 }],
};

const workItemsPage: TReportPage<TReportIssueRow> = {
  next_cursor: null,
  results: [
    {
      id: "iss-1",
      project_id: "p1",
      project_name: "First project",
      identifier: "FP-12",
      name: "Fix report drilldown",
      state_id: "s1",
      state_name: "In Progress",
      state_group: "started",
      priority: "high",
      assignee_ids: [],
      created_at: "2026-06-01T00:00:00Z",
      target_date: null,
      archived_at: null,
    },
  ],
};

const summaryPath = "/api/workspaces/team/m2-reports/summary/";
const breakdownPath = "/api/workspaces/team/m2-reports/breakdown/";
const workItemsPath = "/api/workspaces/team/m2-reports/work-items/";

const ok = (data: unknown) => ({
  data,
  status: 200,
  statusText: "OK",
  headers: {},
  config: { headers: new AxiosHeaders() },
});

function mount(data: TReportSummary) {
  const reportGet = vi
    .spyOn(workspaceReportService, "get")
    .mockImplementation(async (url, config?: { params?: Record<string, unknown> }) => {
      if (url === summaryPath) return ok(data);
      if (url === breakdownPath) {
        return ok(config?.params?.group_by2 ? breakdown2D : breakdown1D);
      }
      if (url === workItemsPath) return ok(workItemsPage);
      throw new Error(`Unexpected report GET ${url}`);
    });
  vi.spyOn(issueTimeLogService, "get").mockImplementation(async (url) => {
    if (url === "/api/workspaces/team/issue-time-logs/") return ok({ results: [], next_cursor: null });
    if (url === "/api/workspaces/team/issue-time-logs/summary/") {
      return ok({
        total_minutes: 0,
        total_entries: 0,
        group_by: "member",
        buckets: { results: [], next_cursor: null },
      });
    }
    if (url === "/api/workspaces/team/issue-time-logs/exports/") return ok({ results: [], next_cursor: null });
    throw new Error(`Unexpected timelog GET ${url}`);
  });
  render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      <ReportsPage params={{ workspaceSlug: "team" }} />
    </SWRConfig>
  );
  return reportGet;
}

afterEach(() => {
  vi.restoreAllMocks();
  pushSpy.mockReset();
  permissions.allow = true;
});

describe("report charts", () => {
  it("maps all frozen response series and fills gaps in a seven-day time series", () => {
    const range = getReportDateRange(7, new Date(2026, 5, 4));
    expect(range).toEqual({ date_from: "2026-05-29", date_to: "2026-06-04" });
    const mapped = reportChartData(summary, 7, range.date_from, {
      untyped: "No type",
      stateGroup: (group) => `state.${group}`,
      date: (date) => date,
    });
    expect(mapped.issuesByType).toEqual([
      { id: "bug", label: "Bug", value: 3 },
      { id: "untyped", label: "No type", value: 1 },
    ]);
    expect(mapped.issuesByStateGroup).toEqual([expect.objectContaining({ label: "state.started", value: 4 })]);
    expect(mapped.propertyBreakdowns[0]).toEqual({
      id: "impact",
      label: "Impact",
      values: [{ id: "High", label: "High", value: 2 }],
    });
    expect(mapped.timeByType[0]).toEqual({ id: "bug", label: "Bug", value: 200 });
    expect(mapped.timeByDay.map(({ value }) => value)).toEqual([0, 0, 0, 200, 0, 0, 0]);
  });

  it("shows loading skeletons before four independent empty states", async () => {
    const get = mount(empty);
    expect(screen.getAllByRole("status", { name: "common.loading" }).length).toBeGreaterThan(0);
    expect(await screen.findAllByText("workspace_reports.no_data")).toHaveLength(4);
    expect(get).toHaveBeenCalledWith(summaryPath, { params: getReportDateRange(7) });
  });

  it("does not request reports when the workspace role is not permitted", () => {
    permissions.allow = false;
    const get = mount(empty);
    expect(screen.getByText("workspace_projects.error.permission")).toBeTruthy();
    expect(get).not.toHaveBeenCalled();
  });

  it("selects properties, runs 1D/2D breakdown with drill-down drawer, and filters with ProjectSelect + DateRangeSelect", async () => {
    const today = getReportDateRange(7).date_to;
    const get = mount({ ...summary, timelog_by_day: [{ date: today, total_minutes: 200 }] });
    expect(await screen.findByText("Bug: 3")).toBeTruthy();
    expect(screen.getByText("workspace_projects.state.started: 4")).toBeTruthy();
    expect(screen.getByText("High: 2")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("common.property"), { target: { value: "region" } });
    expect(screen.getByText("Europe: 1")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("workspace_reports.group_time"), { target: { value: "day" } });
    expect(screen.getByText(/: 200 min/).textContent).not.toContain("Bug");
    expect(screen.queryByRole("option", { name: "Joinable project" })).toBeNull();

    // 1D breakdown drill-down
    expect(await screen.findByText("First project: 3")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "3" }));
    expect(await screen.findByText("FP-12 Fix report drilldown")).toBeTruthy();
    expect(get).toHaveBeenCalledWith(workItemsPath, {
      params: expect.objectContaining({ group_by: "project", bucket: "p1", per_page: 25 }),
    });
    fireEvent.click(screen.getByRole("button", { name: "close" }));

    // 2D breakdown matrix
    fireEvent.change(screen.getByLabelText("workspace_reports.group_by2"), { target: { value: "priority" } });
    fireEvent.click(await screen.findByRole("button", { name: "2" }));
    await waitFor(() =>
      expect(get).toHaveBeenCalledWith(workItemsPath, {
        params: expect.objectContaining({
          group_by: "project",
          bucket: "p1",
          group_by2: "priority",
          bucket2: "high",
        }),
      })
    );
    fireEvent.click(screen.getByRole("button", { name: "close" }));

    // Filter with ProjectSelect + DateRangeSelect
    fireEvent.change(screen.getByLabelText("common.project"), { target: { value: "p1" } });
    fireEvent.click(screen.getByRole("button", { name: "Pick report range" }));
    await waitFor(() =>
      expect(get).toHaveBeenCalledWith(summaryPath, {
        params: { project_ids: "p1", date_from: "2026-05-01", date_to: "2026-05-30" },
      })
    );
  });
});
