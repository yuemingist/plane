/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { AxiosHeaders } from "axios";
import { fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { EUserPermissions, EUserPermissionsLevel } from "@plane/constants";
import type { IExportData, TIssueTimeLogRow, TReportPage, TTimeLogAggregateSummary } from "@plane/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import ProjectTimeLogsPage from "@/app/(all)/[workspaceSlug]/(projects)/projects/(detail)/[projectId]/time-logs/page";
import { useNavigationItems } from "@/components/navigation/use-navigation-items";
import { issueTimeLogService } from "@/services/issue/issue-time-log.service";
import { ProjectTimeLogsView } from "./project-time-logs";
import {
  aggregateSummaryBucketsToChartData,
  formatTimeLogDuration,
  getTimeLogDateRange,
} from "./project-time-logs.utils";

const context = vi.hoisted(() => ({
  enabled: true,
  push: vi.fn(),
  allow: true,
  toast: vi.fn(),
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key, currentLocale: "en" }),
}));

vi.mock("@plane/blocks/toast", () => ({
  setToast: context.toast,
}));

vi.mock("@plane/blocks/property-select", () => ({
  DateRangeSelect: ({
    value,
    onChange,
  }: {
    value: { from: Date | null; to: Date | null };
    onChange: (range: { from: Date | null; to: Date | null }) => void;
  }) => (
    <div data-testid="date-range-select">
      <span>{value.from ? value.from.toISOString().slice(0, 10) : "all"}</span>
      <button
        type="button"
        onClick={() =>
          onChange({
            from: new Date("2026-01-01T00:00:00Z"),
            to: new Date("2026-12-31T00:00:00Z"),
          })
        }
      >
        Pick custom range
      </button>
    </div>
  ),
}));

vi.mock("@/components/dropdowns/member/member-select", () => ({
  MemberSelect: ({ value, onChange }: { value: string[]; onChange: (ids: string[]) => void }) => (
    <select
      aria-label="project_time_logs.member_filter"
      value={value.join(",")}
      onChange={(event) => onChange(event.target.value ? event.target.value.split(",") : [])}
    >
      <option value="">All</option>
      <option value="u1">Alice</option>
      <option value="u1,u2">Alice + 张三</option>
    </select>
  ),
}));

vi.mock("@/components/core/page-title", () => ({ PageHead: () => null }));

vi.mock("@/hooks/use-app-router", () => ({
  useAppRouter: () => ({ push: context.push }),
}));

vi.mock("@/hooks/store/user", () => ({
  useUser: () => ({ data: { id: "u1" } }),
  useUserPermissions: () => ({ allowPermissions: () => context.allow }),
}));

vi.mock("@/hooks/store/use-issue-type", () => ({
  useIssueType: () => ({
    hasEpicType: () => false,
    fetchProjectWorkItemTypes: async () => [],
    areTypesFetched: () => true,
  }),
}));

vi.mock("@/hooks/store/use-project", async () => {
  const { computedFn } = await import("mobx-utils");
  const getPartialProjectById = computedFn(
    (id: string) => ({
      id,
      name: "Apollo",
      identifier: "APL",
      is_time_tracking_enabled: context.enabled,
    }),
    true
  );
  return {
    useProject: () => ({
      currentProjectDetails: {
        id: "proj-1",
        name: "Apollo",
        identifier: "APL",
        is_time_tracking_enabled: context.enabled,
      },
      getPartialProjectById,
    }),
  };
});

// JSDOM has no layout; keep Recharts responsive sizing stubbed cleanly.
vi.mock("recharts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("recharts")>()),
  ResponsiveContainer: () => null,
}));

const okResponse = (data: unknown, status = 200) => ({
  data,
  status,
  statusText: "OK",
  headers: {},
  config: { headers: new AxiosHeaders() },
});

const sampleRows: TIssueTimeLogRow[] = [
  {
    id: "t1",
    project_id: "proj-1",
    project_name: "Apollo",
    issue_id: "iss-1",
    issue_identifier: "APL-7",
    issue_name: "后端接口联调",
    duration_minutes: 90,
    date: "2026-06-12",
    description: "完成接口对账",
    created_by: "u2",
    created_by_display_name: "张三",
    created_at: "2026-06-12T09:00:00Z",
  },
  {
    id: "t2",
    project_id: "proj-1",
    project_name: "Apollo",
    issue_id: "iss-2",
    issue_identifier: "APL-9",
    issue_name: "前端图表",
    duration_minutes: 30,
    date: "2026-06-10",
    description: "柱状图调优",
    created_by: null,
    created_by_display_name: null,
    created_at: "2026-06-10T11:00:00Z",
  },
];

const sampleSummary: TTimeLogAggregateSummary = {
  total_minutes: 120,
  total_entries: 2,
  group_by: "member",
  buckets: {
    results: [
      { bucket: { key: "u2", label: "张三" }, total_minutes: 90, entry_count: 1 },
      { bucket: { key: null, label: null }, total_minutes: 30, entry_count: 1 },
    ],
    next_cursor: null,
  },
};

const sampleDaySummary: TTimeLogAggregateSummary = {
  total_minutes: 120,
  total_entries: 2,
  group_by: "day",
  buckets: {
    results: [
      { bucket: { key: "2026-06-10", label: "2026-06-10" }, total_minutes: 30, entry_count: 1 },
      { bucket: { key: "2026-06-12", label: "2026-06-12" }, total_minutes: 90, entry_count: 1 },
    ],
    next_cursor: null,
  },
};

const emptyExportsPage: TReportPage<IExportData> = {
  results: [],
  next_cursor: null,
};

afterEach(() => {
  context.enabled = true;
  context.allow = true;
  context.push.mockReset();
  context.toast.mockReset();
  vi.restoreAllMocks();
});

describe("project time logs utilities", () => {
  it("computes ranges, formats duration, and maps summary buckets to chart points", () => {
    const range7 = getTimeLogDateRange(7, new Date("2026-06-12T00:00:00Z"));
    expect(range7).toEqual({ dateFrom: "2026-06-06", dateTo: "2026-06-12" });
    expect(formatTimeLogDuration(90, "en")).toBe("1h 30m");

    const chart = aggregateSummaryBucketsToChartData(sampleDaySummary.buckets.results, (date) => date);
    expect(chart).toEqual([
      { id: "2026-06-10", label: "2026-06-10", value: 30 },
      { id: "2026-06-12", label: "2026-06-12", value: 90 },
    ]);
  });
});

describe("ProjectTimeLogsView R07 flows", () => {
  it("queries server list/summary endpoints, supports multi-member + custom date range, edits via PATCH, and queues async CSV/XLSX exports", async () => {
    const get = vi
      .spyOn(issueTimeLogService, "get")
      .mockImplementation(async (url, config?: { params?: Record<string, unknown> }) => {
        if (url === "/api/workspaces/team/projects/proj-1/issue-time-logs/") {
          return okResponse({ results: sampleRows, next_cursor: null } satisfies TReportPage<TIssueTimeLogRow>);
        }
        if (url === "/api/workspaces/team/projects/proj-1/issue-time-logs/summary/") {
          return okResponse(config?.params?.group_by === "day" ? sampleDaySummary : sampleSummary);
        }
        if (url === "/api/workspaces/team/issue-time-logs/exports/") {
          return okResponse(emptyExportsPage);
        }
        throw new Error(`Unexpected GET ${url}`);
      });
    const patch = vi
      .spyOn(issueTimeLogService, "patch")
      .mockResolvedValue(okResponse({ ...sampleRows[0], duration_minutes: 105 }));
    const post = vi
      .spyOn(issueTimeLogService, "post")
      .mockResolvedValue(okResponse({ message: "Queued", export_id: "exp-tl-1", status: "queued" }, 202));

    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
        <ProjectTimeLogsView workspaceSlug="team" projectId="proj-1" />
      </SWRConfig>
    );

    expect(await screen.findByText("APL-7 后端接口联调")).toBeTruthy();
    expect(screen.getByText("完成接口对账")).toBeTruthy();
    expect(screen.getAllByText("unknown_user").length).toBeGreaterThan(0);

    const workItemLink = screen.getByRole("link", { name: "APL-7 后端接口联调" });
    expect(workItemLink.getAttribute("href")).toBe("/team/browse/APL-7/");

    // Multi-member filter + custom date range pass comma-separated member_ids and YYYY-MM-DD bounds
    fireEvent.change(screen.getByLabelText("project_time_logs.member_filter"), { target: { value: "u1,u2" } });
    fireEvent.click(screen.getByRole("button", { name: "Pick custom range" }));
    await waitFor(() =>
      expect(get).toHaveBeenCalledWith("/api/workspaces/team/projects/proj-1/issue-time-logs/", {
        params: expect.objectContaining({
          date_from: "2026-01-01",
          date_to: "2026-12-31",
          member_ids: "u1,u2",
        }),
      })
    );

    // Inline modal edit triggers PATCH on the work item's time log endpoint
    const editButtons = screen.getAllByRole("button", { name: "edit" });
    fireEvent.click(editButtons[0]);
    fireEvent.change(screen.getByLabelText("issue.time_logs.minutes"), { target: { value: "105" } });
    fireEvent.click(screen.getByRole("button", { name: "save" }));
    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith(
        "/api/workspaces/team/projects/proj-1/work-items/iss-1/issue-time-logs/t1/",
        expect.objectContaining({ duration_minutes: 105, date: "2026-06-12" })
      )
    );

    // Async XLSX export queues POST with single-element project_ids
    fireEvent.click(screen.getByRole("button", { name: "project_time_logs.export_xlsx" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        "/api/workspaces/team/issue-time-logs/exports/",
        expect.objectContaining({
          provider: "xlsx",
          project_ids: ["proj-1"],
          member_ids: ["u1", "u2"],
          date_from: "2026-01-01",
          date_to: "2026-12-31",
          locale: "en",
        })
      )
    );

    // Switch to "By day" grouping
    fireEvent.click(screen.getByRole("button", { name: "project_time_logs.view_by_day" }));
    const listItems = await screen.findAllByRole("listitem");
    expect(listItems.some((item) => item.textContent?.includes("90"))).toBe(true);
  });

  it("keeps historical logs and export available while hiding edit buttons when is_time_tracking_enabled is false", async () => {
    context.enabled = false;
    vi.spyOn(issueTimeLogService, "get").mockImplementation(async (url) => {
      if (url === "/api/workspaces/team/projects/proj-1/issue-time-logs/") {
        return okResponse({ results: sampleRows, next_cursor: null });
      }
      if (url === "/api/workspaces/team/projects/proj-1/issue-time-logs/summary/") {
        return okResponse(sampleSummary);
      }
      if (url === "/api/workspaces/team/issue-time-logs/exports/") {
        return okResponse(emptyExportsPage);
      }
      throw new Error(`Unexpected GET ${url}`);
    });

    const { result } = renderHook(() =>
      useNavigationItems({
        workspaceSlug: "team",
        projectId: "proj-1",
        project: {
          id: "proj-1",
          name: "Apollo",
          is_time_tracking_enabled: false,
        } as never,
        allowPermissions: () => true,
      })
    );
    expect(result.current.some((item) => item.key === "time_logs")).toBe(false);

    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
        <ProjectTimeLogsPage params={{ workspaceSlug: "team", projectId: "proj-1" }} />
      </SWRConfig>
    );

    expect(await screen.findByText("APL-7 后端接口联调")).toBeTruthy();
    expect(screen.getByText("project_time_logs.disabled_readonly_notice")).toBeTruthy();
    expect(screen.getByRole("button", { name: "project_time_logs.export_xlsx" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "edit" })).toBeNull();

    const enabledHook = renderHook(() =>
      useNavigationItems({
        workspaceSlug: "team",
        projectId: "proj-1",
        project: {
          id: "proj-1",
          name: "Apollo",
          is_time_tracking_enabled: true,
        } as never,
        allowPermissions: (access, level) =>
          level === EUserPermissionsLevel.PROJECT && (access as readonly unknown[]).includes(EUserPermissions.MEMBER),
      })
    );
    const timeLogsItem = enabledHook.result.current.find((item) => item.key === "time_logs");
    expect(timeLogsItem?.href).toBe("/team/projects/proj-1/time-logs");
  });
});
