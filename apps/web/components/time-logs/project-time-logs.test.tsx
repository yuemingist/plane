/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { AxiosHeaders } from "axios";
import { fireEvent, render, renderHook, screen, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { EUserPermissions, EUserPermissionsLevel } from "@plane/constants";
import { afterEach, describe, expect, it, vi } from "vitest";
import ProjectTimeLogsPage from "@/app/(all)/[workspaceSlug]/(projects)/projects/(detail)/[projectId]/time-logs/page";
import { useNavigationItems } from "@/components/navigation/use-navigation-items";
import { issueTimeLogService } from "@/services/issue/issue-time-log.service";
import { ProjectTimeLogsView } from "./project-time-logs";
import {
  aggregateTimeLogsByDay,
  aggregateTimeLogsByMember,
  buildTimeLogsCsv,
  filterProjectTimeLogs,
  getTimeLogDateRange,
} from "./project-time-logs.utils";
import type { TProjectTimeLogEntry } from "./project-time-logs.utils";

const context = vi.hoisted(() => ({
  enabled: true,
  push: vi.fn(),
  allow: true,
  fetchProjectMembers: vi.fn(async () => undefined),
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key, currentLocale: "en" }),
}));

vi.mock("@/components/core/page-title", () => ({ PageHead: () => null }));

vi.mock("@/hooks/use-app-router", () => ({
  useAppRouter: () => ({ push: context.push }),
}));

vi.mock("@/hooks/store/user", () => ({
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

vi.mock("@/hooks/store/use-member", () => ({
  useMember: () => ({
    getUserDetails: (id: string) => {
      if (id === "u1") return { id: "u1", display_name: "Alice" };
      if (id === "u2") return { id: "u2", display_name: "张三" };
      return undefined;
    },
    project: {
      fetchProjectMembers: context.fetchProjectMembers,
      getProjectMemberIds: () => ["u1", "u2"],
    },
  }),
}));

// JSDOM has no layout; keep Recharts responsive sizing stubbed cleanly.
vi.mock("recharts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("recharts")>()),
  ResponsiveContainer: () => null,
}));

const okResponse = (data: unknown) => ({
  data,
  status: 200,
  statusText: "OK",
  headers: {},
  config: { headers: new AxiosHeaders() },
});

const todayIso = new Date().toISOString().slice(0, 10);
const daysAgoIso = (daysAgo: number) => {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - daysAgo);
  return date.toISOString().slice(0, 10);
};

const sampleEntries: TProjectTimeLogEntry[] = [
  {
    id: "log-1",
    issueId: "iss-1",
    issueName: "修复登录状态",
    issueSequenceId: 12,
    projectIdentifier: "APL",
    memberId: "u2",
    memberName: "张三",
    date: "2026-06-10",
    durationMinutes: 90,
    description: "排查鉴权, 修复跳转",
    createdAt: "2026-06-10T10:00:00Z",
  },
  {
    id: "log-2",
    issueId: "iss-2",
    issueName: "Design schema",
    issueSequenceId: 18,
    projectIdentifier: "APL",
    memberId: "u1",
    memberName: "Alice",
    date: "2026-06-12",
    durationMinutes: 45,
    description: 'Notes with "quotes"',
    createdAt: "2026-06-12T08:00:00Z",
  },
  {
    id: "log-3",
    issueId: "iss-1",
    issueName: "修复登录状态",
    issueSequenceId: 12,
    projectIdentifier: "APL",
    memberId: "u2",
    memberName: "张三",
    date: "2026-06-12",
    durationMinutes: 30,
    description: "补充单测",
    createdAt: "2026-06-12T12:00:00Z",
  },
];

afterEach(() => {
  context.enabled = true;
  context.allow = true;
  context.push.mockReset();
  context.fetchProjectMembers.mockClear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("project time logs utilities", () => {
  it("computes ranges, filters by date/member in descending date order, and aggregates by member and day", () => {
    const range7 = getTimeLogDateRange(7, new Date("2026-06-12T00:00:00Z"));
    expect(range7).toEqual({ dateFrom: "2026-06-06", dateTo: "2026-06-12" });

    const filteredAll = filterProjectTimeLogs(sampleEntries, {
      dateFrom: "2026-06-11",
      dateTo: "2026-06-12",
    });
    expect(filteredAll.map((entry) => entry.id)).toEqual(["log-3", "log-2"]);

    const filteredMember = filterProjectTimeLogs(sampleEntries, {
      dateFrom: "2026-06-01",
      dateTo: "2026-06-12",
      memberId: "u2",
    });
    expect(filteredMember.map((entry) => entry.id)).toEqual(["log-3", "log-1"]);

    expect(aggregateTimeLogsByMember(sampleEntries)).toEqual([
      { memberId: "u2", memberName: "张三", totalMinutes: 120, entryCount: 2 },
      { memberId: "u1", memberName: "Alice", totalMinutes: 45, entryCount: 1 },
    ]);

    const byDay = aggregateTimeLogsByDay(filteredAll, {
      dateFrom: "2026-06-10",
      days: 7,
      formatDate: (date) => date,
    });
    expect(byDay).toHaveLength(7);
    expect(byDay.find((point) => point.id === "2026-06-12")?.value).toBe(75);
    expect(byDay.find((point) => point.id === "2026-06-11")?.value).toBe(0);
  });

  it("builds UTF-8 BOM CSV content preserving Chinese characters, escaping, and a total row", () => {
    const csv = buildTimeLogsCsv(sampleEntries, {
      headers: {
        date: "日期",
        workItem: "工作项",
        member: "负责人",
        durationMinutes: "时长（分钟）",
        duration: "时长",
        notes: "备注",
        totalLabel: "合计",
      },
      formatDuration: (minutes) => `${minutes}m`,
    });

    expect(csv.startsWith("\uFEFF日期,工作项,负责人,时长（分钟）,时长,备注\r\n")).toBe(true);
    expect(csv).toContain('2026-06-10,APL-12 修复登录状态,张三,90,90m,"排查鉴权, 修复跳转"');
    expect(csv).toContain('2026-06-12,APL-18 Design schema,Alice,45,45m,"Notes with ""quotes"""');
    expect(csv.endsWith("\r\n合计,,,165,165m,")).toBe(true);
  });
});

describe("ProjectTimeLogsView and feature gating", () => {
  it("loads project issues + logs, aggregates members/days, filters, and exports BOM CSV", async () => {
    const twoDaysAgo = daysAgoIso(2);
    const fortyDaysAgo = daysAgoIso(40);
    const get = vi.spyOn(issueTimeLogService, "get").mockImplementation(async (url) => {
      if (url === "/api/workspaces/team/projects/proj-1/issues/") {
        return okResponse({
          results: [
            { id: "iss-1", name: "后端接口联调", sequence_id: 7 },
            { id: "iss-2", name: "前端图表", sequence_id: 9 },
          ],
          next_page_results: false,
          next_cursor: "",
        });
      }
      if (url === "/api/workspaces/team/projects/proj-1/work-items/iss-1/issue-time-logs/") {
        return okResponse([
          {
            id: "t1",
            duration_minutes: 90,
            date: todayIso,
            description: "完成接口对账",
            created_by: "u2",
            created_at: `${todayIso}T09:00:00Z`,
          },
          {
            id: "t2",
            duration_minutes: 60,
            date: fortyDaysAgo,
            description: "历史调研",
            created_by: "u1",
            created_at: `${fortyDaysAgo}T09:00:00Z`,
          },
        ]);
      }
      if (url === "/api/workspaces/team/projects/proj-1/work-items/iss-2/issue-time-logs/") {
        return okResponse([
          {
            id: "t3",
            duration_minutes: 30,
            date: twoDaysAgo,
            description: "柱状图调优",
            created_by: "u1",
            created_at: `${twoDaysAgo}T11:00:00Z`,
          },
        ]);
      }
      throw new Error(`Unexpected GET ${url}`);
    });

    const createObjectUrl = vi.fn((_blob: Blob | MediaSource) => "blob:time-logs");
    const revokeObjectUrl = vi.fn();
    vi.stubGlobal("URL", {
      createObjectURL: createObjectUrl,
      revokeObjectURL: revokeObjectUrl,
    });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);

    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
        <ProjectTimeLogsView workspaceSlug="team" projectId="proj-1" />
      </SWRConfig>
    );

    expect(await screen.findByText("APL-7 后端接口联调")).toBeTruthy();
    expect(screen.getByText("完成接口对账")).toBeTruthy();
    // 40-day entry is hidden under default 30-day window
    expect(screen.queryByText("历史调研")).toBeNull();
    // Work item link points to project browse URL
    const workItemLink = screen.getByRole("link", { name: "APL-7 后端接口联调" });
    expect(workItemLink.getAttribute("href")).toBe("/team/browse/APL-7/");

    // Export CSV captures Blob with UTF-8 BOM + Chinese description
    fireEvent.click(screen.getByRole("button", { name: "project_time_logs.export_csv" }));
    expect(createObjectUrl).toHaveBeenCalledTimes(1);
    const exportedBlob = createObjectUrl.mock.calls[0][0] as Blob;
    const csvBuffer = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.addEventListener("load", () => resolve(reader.result as ArrayBuffer));
      reader.addEventListener("error", () => reject(reader.error));
      reader.readAsArrayBuffer(exportedBlob);
    });
    const csvBytes = new Uint8Array(csvBuffer);
    expect(Array.from(csvBytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    const csvText = new TextDecoder("utf-8").decode(csvBytes.slice(3));
    expect(csvText).toContain("完成接口对账");
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectUrl).toHaveBeenCalledWith("blob:time-logs");

    // Expand date range to 90 days -> reveals 40-day-old entry
    fireEvent.change(screen.getByLabelText("workspace_reports.date_range"), { target: { value: "90" } });
    expect(await screen.findByText("历史调研")).toBeTruthy();

    // Filter by member 张三 (u2) -> excludes Alice's entries
    fireEvent.change(screen.getByLabelText("project_time_logs.member_filter"), { target: { value: "u2" } });
    expect(screen.getByText("完成接口对账")).toBeTruthy();
    expect(screen.queryByText("历史调研")).toBeNull();
    expect(screen.queryByText("柱状图调优")).toBeNull();

    // Switch to "By day" view -> displays Chart sr-only summary values
    fireEvent.click(screen.getByRole("button", { name: "project_time_logs.view_by_day" }));
    const listItems = await screen.findAllByRole("listitem");
    expect(listItems.some((item) => item.textContent?.includes("90"))).toBe(true);

    expect(get).toHaveBeenCalledTimes(3);
  });

  it("hides navigation entry and shows disabled empty state when is_time_tracking_enabled is false", () => {
    context.enabled = false;
    const get = vi.spyOn(issueTimeLogService, "get");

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

    expect(screen.getByText("project_time_logs.disabled_title")).toBeTruthy();
    expect(get).not.toHaveBeenCalled();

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
    expect(within(document.body).getByText("project_time_logs.open_settings")).toBeTruthy();
  });
});
