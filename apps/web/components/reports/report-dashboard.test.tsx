/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { AxiosHeaders } from "axios";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { EUserProjectRoles } from "@plane/types";
import ReportsPage from "@/app/(all)/[workspaceSlug]/(projects)/reports/page";
import { afterEach, describe, expect, it, vi } from "vitest";
import { workspaceReportService } from "@/services/workspace-report.service";
import type { TReportSummary } from "@/services/workspace-report.service";
import { getReportDateRange, reportChartData } from "./chart-data";

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key, currentLocale: "en" }),
}));

vi.mock("@/components/core/app-header", () => ({ AppHeader: () => null }));
vi.mock("@/components/core/page-title", () => ({ PageHead: () => null }));
vi.mock("@/components/common/breadcrumb-link", () => ({ BreadcrumbLink: () => null }));
const permissions = vi.hoisted(() => ({ allow: true }));
vi.mock("@/hooks/store/user", () => ({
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

const path = "/api/workspaces/team/m2-reports/summary/";
const response = (data: TReportSummary) => ({
  data,
  status: 200,
  statusText: "OK",
  headers: {},
  config: { headers: new AxiosHeaders() },
});

function mount(data: TReportSummary) {
  const get = vi.spyOn(workspaceReportService, "get").mockResolvedValue(response(data));
  render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      <ReportsPage params={{ workspaceSlug: "team" }} />
    </SWRConfig>
  );
  return get;
}

afterEach(() => {
  vi.restoreAllMocks();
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
    expect(screen.getByRole("status", { name: "common.loading" })).toBeTruthy();
    expect(await screen.findAllByText("workspace_reports.no_data")).toHaveLength(4);
    expect(get).toHaveBeenCalledWith(path, { params: getReportDateRange(7) });
  });

  it("does not request reports when the workspace role is not permitted", () => {
    permissions.allow = false;
    const get = mount(empty);
    expect(screen.getByText("workspace_projects.error.permission")).toBeTruthy();
    expect(get).not.toHaveBeenCalled();
  });

  it("selects a property, groups time by day, and requests filters for eligible projects", async () => {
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
    fireEvent.change(screen.getByLabelText("common.project"), { target: { value: "p1" } });
    fireEvent.change(screen.getByLabelText("workspace_reports.date_range"), { target: { value: "30" } });
    await waitFor(() =>
      expect(get).toHaveBeenCalledWith(path, {
        params: { project_id: "p1", ...getReportDateRange(30) },
      })
    );
    await screen.findByText("Bug: 3");
  });
});
