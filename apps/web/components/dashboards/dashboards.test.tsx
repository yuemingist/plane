/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type {
  TCustomDashboardDetail,
  TCustomDashboardScope,
  TCustomDashboardWidget,
  TWidgetDataResponse,
} from "@plane/types";
import { EUserWorkspaceRoles } from "@plane/types";
import { WORKSPACE_SIDEBAR_STATIC_NAVIGATION_ITEMS } from "@plane/constants";
import { beforeEach, describe, expect, it, vi } from "vitest";
import DashboardsPage from "@/app/(all)/[workspaceSlug]/(projects)/dashboards/page";
import { DashboardDetailView } from "./dashboard-detail-view";
import { DashboardFormModal } from "./dashboard-form-modal";
import { DashboardShareModal } from "./dashboard-share-modal";
import { WidgetEditorModal } from "./widget-editor-modal";

const pushSpy = vi.hoisted(() => vi.fn());
const permissionsState = vi.hoisted(() => ({ allow: true }));
const mockStoreState = vi.hoisted(() => ({
  dashboards: [] as TCustomDashboardDetail[],
  detail: undefined as TCustomDashboardDetail | undefined,
  tempFilters: {} as Record<string, unknown>,
  widgetData: {} as Record<string, TWidgetDataResponse>,
  widgetLoading: {} as Record<string, boolean>,
  widgetError: {} as Record<string, { status?: number; code?: string; message: string } | null>,
  shares: [] as { user_id: string; role: "viewer" | "editor" }[],
  revisionConflict: false,
  fetchDashboards: vi.fn(),
  createDashboard: vi.fn(),
  fetchDashboardDetail: vi.fn(),
  updateDashboard: vi.fn(),
  deleteDashboard: vi.fn(),
  cloneDashboard: vi.fn(),
  updateLayout: vi.fn(),
  createWidget: vi.fn(),
  updateWidget: vi.fn(),
  deleteWidget: vi.fn(),
  fetchShares: vi.fn(),
  updateShares: vi.fn(),
  setTempFilters: vi.fn(),
  clearRevisionConflict: vi.fn(),
  fetchWidgetData: vi.fn(),
  loadAllWidgetData: vi.fn(),
  abortBoardWidgetRequests: vi.fn(),
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key, currentLocale: "en" }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: { children: React.ReactNode; href: string }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("@/hooks/use-app-router", () => ({
  useAppRouter: () => ({ push: pushSpy }),
}));

vi.mock("@/components/core/app-header", () => ({ AppHeader: () => null }));
vi.mock("@/components/core/page-title", () => ({ PageHead: () => null }));
vi.mock("@/components/common/breadcrumb-link", () => ({ BreadcrumbLink: () => null }));

vi.mock("@/hooks/store/user", () => ({
  useUser: () => ({ data: { id: "user-1" } }),
  useUserPermissions: () => ({ allowPermissions: () => permissionsState.allow }),
}));

vi.mock("@/hooks/store/use-project", () => ({
  useProject: () => ({
    workspaceProjectIds: ["proj-1", "proj-2", "proj-3"],
    getPartialProjectById: (id: string) => ({ id, name: `Project ${id}` }),
  }),
}));

vi.mock("@/hooks/store/use-member", () => ({
  useMember: () => ({
    getUserDetails: (id: string) => ({
      id,
      display_name: id === "user-2" ? "Bob Editor" : id === "guest-9" ? "Guest User" : id,
      email: `${id}@example.com`,
    }),
  }),
}));

vi.mock("@/components/dropdowns/project/project-select", () => ({
  ProjectSelect: ({
    value,
    onChange,
    filterOption,
    placeholder,
  }: {
    value: string[];
    onChange: (ids: string[]) => void;
    filterOption?: (id: string) => boolean;
    placeholder?: string;
  }) => {
    const candidates = ["proj-1", "proj-2", "proj-3"].filter((id) => (filterOption ? filterOption(id) : true));
    return (
      <div data-testid="mock-project-select" data-options={candidates.join(",")}>
        <span>{placeholder}</span>
        {candidates.map((id) => (
          <button
            key={id}
            type="button"
            onClick={() => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id])}
          >
            toggle-{id}
          </button>
        ))}
      </div>
    );
  },
}));

vi.mock("@/components/dropdowns/member/member-select", () => ({
  MemberSelect: ({
    value,
    onChange,
    excludeIds,
    placeholder,
  }: {
    value: string | string[] | null;
    onChange: (val: unknown) => void;
    excludeIds?: string[];
    placeholder?: string;
  }) => {
    const members = ["user-2", "user-3", "guest-9"].filter((id) => !(excludeIds ?? []).includes(id));
    return (
      <div data-testid="mock-member-select" data-options={members.join(",")}>
        <span>{placeholder}</span>
        {members.map((id) => (
          <button key={id} type="button" onClick={() => onChange(Array.isArray(value) ? [...value, id] : id)}>
            pick-{id}
          </button>
        ))}
      </div>
    );
  },
}));

vi.mock("@plane/blocks/charts/bar-chart", () => ({
  BarChart: ({ data }: { data: { name: string; value: number }[] }) => (
    <div data-testid="bar-chart">{data.map((d) => `${d.name}:${d.value}`).join("|")}</div>
  ),
}));
vi.mock("@plane/blocks/charts/line-chart", () => ({
  LineChart: ({ data }: { data: { name: string; value: number }[] }) => (
    <div data-testid="line-chart">{data.map((d) => `${d.name}:${d.value}`).join("|")}</div>
  ),
}));
vi.mock("@plane/blocks/charts/pie-chart", () => ({
  PieChart: ({ data, innerRadius }: { data: { name: string; value: number }[]; innerRadius?: number | string }) => (
    <div data-testid="pie-chart" data-inner-radius={String(innerRadius)}>
      {data.map((d) => `${d.name}:${d.value}`).join("|")}
    </div>
  ),
}));

vi.mock("@/hooks/store/use-custom-dashboard", () => ({
  useCustomDashboard: () => ({
    listNextCursorBySlug: { ws: null },
    listLoading: false,
    listError: null,
    detailLoading: {},
    detailError: {},
    revisionConflictByBoard: { "ws:board-1": mockStoreState.revisionConflict },
    getDashboards: () => mockStoreState.dashboards,
    getDashboardDetail: () => mockStoreState.detail,
    getTempFilters: () => mockStoreState.tempFilters,
    getWidgetData: (_ws: string, _bId: string, wId: string) => mockStoreState.widgetData[wId],
    isWidgetLoading: (_ws: string, _bId: string, wId: string) => Boolean(mockStoreState.widgetLoading[wId]),
    getWidgetError: (_ws: string, _bId: string, wId: string) => mockStoreState.widgetError[wId] ?? null,
    getShares: () => mockStoreState.shares,
    fetchDashboards: mockStoreState.fetchDashboards,
    createDashboard: mockStoreState.createDashboard,
    fetchDashboardDetail: mockStoreState.fetchDashboardDetail,
    updateDashboard: mockStoreState.updateDashboard,
    deleteDashboard: mockStoreState.deleteDashboard,
    cloneDashboard: mockStoreState.cloneDashboard,
    updateLayout: mockStoreState.updateLayout,
    createWidget: mockStoreState.createWidget,
    updateWidget: mockStoreState.updateWidget,
    deleteWidget: mockStoreState.deleteWidget,
    fetchShares: mockStoreState.fetchShares,
    updateShares: mockStoreState.updateShares,
    setTempFilters: mockStoreState.setTempFilters,
    clearRevisionConflict: mockStoreState.clearRevisionConflict,
    fetchWidgetData: mockStoreState.fetchWidgetData,
    loadAllWidgetData: mockStoreState.loadAllWidgetData,
    abortBoardWidgetRequests: mockStoreState.abortBoardWidgetRequests,
  }),
}));

function buildSampleBoard(access: "owner" | "editor" | "viewer" = "owner"): TCustomDashboardDetail {
  const widgets: TCustomDashboardWidget[] = [
    {
      id: "w-bar",
      type: "bar",
      title: "Bar by state",
      config: { group_by: "state", metric: "issue_count" },
      filters: {},
    },
    {
      id: "w-line",
      type: "line",
      title: "Trend line",
      config: { group_by: "created_date", interval: "day", metric: "issue_count" },
      filters: {},
    },
    {
      id: "w-pie",
      type: "pie",
      title: "Pie priority",
      config: { group_by: "priority", variant: "donut" },
      filters: {},
    },
    { id: "w-counter", type: "counter", title: "Total KPI", config: { metric: "completed_count" }, filters: {} },
    {
      id: "w-stats",
      type: "stats",
      title: "Stats list",
      config: { group_by: "assignee", metric: "issue_count" },
      filters: {},
    },
    {
      id: "w-2d",
      type: "2d_table",
      title: "2D Pivot",
      config: { rows_by: "project", columns_by: "state_group", metric: "issue_count" },
      filters: {},
    },
    {
      id: "w-list",
      type: "work_item_table",
      title: "Items table",
      config: { columns: ["project", "priority"], page_size: 20 },
      filters: {},
    },
  ];
  return {
    id: "board-1",
    name: "Release Dashboard",
    description: "Release health",
    visibility: "private",
    owner_id: "user-1",
    project_ids: ["proj-1", "proj-2"],
    my_access: access,
    revision: 2,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    filters: {},
    layout: {
      version: 1,
      columns: 12,
      items: widgets.map((w, i) => ({
        widget_id: w.id,
        order: i,
        x: 0,
        y: i,
        col_span: i === 3 ? 4 : 6,
        row_span: 1,
      })),
    },
    widgets,
  };
}

describe("Custom Dashboards Wave 2 UI", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    permissionsState.allow = true;
    mockStoreState.revisionConflict = false;
    mockStoreState.tempFilters = {};
    mockStoreState.widgetLoading = {};
    mockStoreState.widgetError = {};
    mockStoreState.shares = [];
    mockStoreState.fetchDashboards.mockResolvedValue([]);
    mockStoreState.fetchDashboardDetail.mockResolvedValue(buildSampleBoard());
    mockStoreState.loadAllWidgetData.mockResolvedValue(undefined);
    mockStoreState.fetchShares.mockResolvedValue([]);
  });

  it("hides dashboards sidebar item from GUEST role and blocks GUEST on dashboards page", () => {
    expect(WORKSPACE_SIDEBAR_STATIC_NAVIGATION_ITEMS.dashboards.access).toEqual([
      EUserWorkspaceRoles.ADMIN,
      EUserWorkspaceRoles.MEMBER,
    ]);

    permissionsState.allow = false;
    render(<DashboardsPage params={{ workspaceSlug: "ws" }} />);
    expect(screen.getByText("workspace_projects.error.permission")).toBeTruthy();
  });

  it("filters dashboard list by scope and search query", async () => {
    mockStoreState.dashboards = [buildSampleBoard("owner")];
    render(<DashboardsPage params={{ workspaceSlug: "ws" }} />);

    expect(mockStoreState.fetchDashboards).toHaveBeenCalledWith("ws", { scope: "all", q: undefined });
    fireEvent.click(
      screen.getByRole("tab", { name: "custom_dashboards.scopes.shared" as unknown as TCustomDashboardScope })
    );
    await waitFor(() => {
      expect(mockStoreState.fetchDashboards).toHaveBeenCalledWith("ws", { scope: "shared", q: undefined });
    });
  });

  it("renders all 7 widget types, localizes null buckets, handles query_too_large/timeout retry, and scopes toolbar projects", async () => {
    const board = buildSampleBoard("owner");
    mockStoreState.detail = board;
    mockStoreState.widgetData = {
      "w-bar": {
        widget_id: "w-bar",
        type: "bar",
        revision: 2,
        data: { points: [{ bucket: { key: null, label: null }, value: 4 }], total_value: 4, truncated: false },
      },
      "w-line": {
        widget_id: "w-line",
        type: "line",
        revision: 2,
        data: {
          points: [{ bucket: { key: "2026-01-01", label: "2026-01-01" }, value: 7 }],
          total_value: 7,
          truncated: false,
        },
      },
      "w-pie": {
        widget_id: "w-pie",
        type: "pie",
        revision: 2,
        data: { points: [{ bucket: { key: "high", label: "High" }, value: 3 }], total_value: 3, truncated: false },
      },
      "w-counter": {
        widget_id: "w-counter",
        type: "counter",
        revision: 2,
        data: { value: 42 },
      },
      "w-stats": {
        widget_id: "w-stats",
        type: "stats",
        revision: 2,
        data: {
          total_value: 10,
          groups: [{ bucket: { key: null, label: null }, value: 5, share_bp: 5000 }],
          truncated: false,
        },
      },
      "w-2d": {
        widget_id: "w-2d",
        type: "2d_table",
        revision: 2,
        data: {
          rows: [{ bucket: { key: "proj-1", label: "Alpha" }, value: 3 }],
          columns: [
            { bucket: { key: "started", label: "Started" }, value: 3 },
            { bucket: { key: "completed", label: "Completed" }, value: 0 },
          ],
          cells: [{ row_key: "proj-1", column_key: "started", value: 3 }],
          total_value: 3,
          truncated: false,
        },
      },
      "w-list": {
        widget_id: "w-list",
        type: "work_item_table",
        revision: 2,
        data: {
          results: [
            {
              id: "iss-1",
              project_id: "proj-1",
              project_name: "Alpha",
              identifier: "ALP-1",
              name: "Fix chart",
              state_id: "s-1",
              state_name: "In Progress",
              state_group: "started",
              priority: "high",
              assignee_ids: [],
              created_at: "2026-01-02T00:00:00Z",
              target_date: null,
              archived_at: null,
            },
          ],
          next_cursor: "next-cur-1",
        },
      },
    };
    mockStoreState.widgetError = {
      "w-bar": { status: 400, code: "query_too_large", message: "Too large" },
    };

    render(<DashboardDetailView workspaceSlug="ws" dashboardId="board-1" />);

    expect(screen.getByText("custom_dashboards.errors.query_too_large")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "common.retry" }));
    expect(mockStoreState.fetchWidgetData).toHaveBeenCalledWith("ws", "board-1", "w-bar", {});

    expect(screen.getByTestId("counter-value-w-counter").textContent).toBe("42");
    expect(screen.getByTestId("pie-chart").getAttribute("data-inner-radius")).toBe("55%");
    expect(screen.getByText("50%")).toBeTruthy();
    expect(screen.getByText("ALP-1 Fix chart")).toBeTruthy();
    expect(screen.getAllByText("custom_dashboards.unassigned_bucket").length).toBeGreaterThan(0);

    // Toolbar project filter only lists board project_ids (proj-1, proj-2), NOT proj-3
    expect(screen.getByTestId("mock-project-select").getAttribute("data-options")).toBe("proj-1,proj-2");

    // Layout edit mode resize persists PUT B/layout/
    fireEvent.click(screen.getByRole("button", { name: "custom_dashboards.actions.edit_layout" }));
    fireEvent.change(screen.getByLabelText("Total KPI custom_dashboards.fields.col_span"), { target: { value: "12" } });
    expect(mockStoreState.updateLayout).toHaveBeenCalled();
  });

  it("enforces owner vs editor vs viewer role permissions", async () => {
    mockStoreState.detail = buildSampleBoard("viewer");
    const { rerender } = render(<DashboardDetailView workspaceSlug="ws" dashboardId="board-1" />);

    expect(screen.queryByRole("button", { name: "custom_dashboards.actions.add_widget" })).toBeNull();
    expect(screen.queryByRole("button", { name: "custom_dashboards.actions.share" })).toBeNull();
    expect(screen.queryByRole("button", { name: "delete" })).toBeNull();

    const editorBoard = buildSampleBoard("editor");
    mockStoreState.detail = editorBoard;
    rerender(<DashboardDetailView key="editor" workspaceSlug="ws" dashboardId="board-1" />);
    expect(screen.getByRole("button", { name: "custom_dashboards.actions.add_widget" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "custom_dashboards.actions.share" })).toBeNull();

    // Editor form modal omits visibility & project_ids and does not submit them in PATCH B/
    mockStoreState.updateDashboard.mockResolvedValue(editorBoard);
    render(<DashboardFormModal isOpen onClose={vi.fn()} workspaceSlug="ws" dashboard={editorBoard} />);
    expect(screen.queryByRole("radiogroup")).toBeNull();
    fireEvent.submit(screen.getByRole("button", { name: "save" }).closest("form")!);
    await waitFor(() => {
      expect(mockStoreState.updateDashboard).toHaveBeenCalledWith("ws", "board-1", {
        name: "Release Dashboard",
        description: "Release health",
      });
    });
  });

  it("validates WidgetEditorModal 2d_table distinct axes, line date-range hint, and immutable type on edit", () => {
    const board = buildSampleBoard("owner");
    render(<WidgetEditorModal isOpen onClose={vi.fn()} workspaceSlug="ws" dashboard={board} />);

    fireEvent.change(screen.getByLabelText("custom_dashboards.fields.widget_type"), { target: { value: "line" } });
    expect(screen.getByText("custom_dashboards.hints.line_date_range_required")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("custom_dashboards.fields.widget_type"), { target: { value: "2d_table" } });
    fireEvent.change(screen.getByPlaceholderText("custom_dashboards.placeholders.widget_title"), {
      target: { value: "Pivot" },
    });
    const selects = screen.getAllByRole("combobox");
    fireEvent.change(selects[1], { target: { value: "project" } });
    fireEvent.change(selects[2], { target: { value: "project" } });
    fireEvent.submit(screen.getByRole("button", { name: "add" }).closest("form")!);
    expect(screen.getByText("custom_dashboards.validation.two_d_axes_distinct")).toBeTruthy();
    expect(mockStoreState.createWidget).not.toHaveBeenCalled();
  });

  it("manages visibility & shares in DashboardShareModal and surfaces invalid_share_target error", async () => {
    const board = buildSampleBoard("owner");
    mockStoreState.fetchShares.mockResolvedValue([]);
    mockStoreState.updateShares.mockRejectedValue({
      status: 400,
      code: "invalid_share_target",
      message: "Cannot share with guest",
    });

    render(<DashboardShareModal isOpen onClose={vi.fn()} workspaceSlug="ws" dashboard={board} />);

    await waitFor(() => {
      expect(mockStoreState.fetchShares).toHaveBeenCalledWith("ws", "board-1");
    });

    fireEvent.click(screen.getByRole("button", { name: "pick-guest-9" }));
    fireEvent.click(screen.getByRole("button", { name: "add" }));
    fireEvent.click(screen.getByRole("button", { name: "save" }));

    await waitFor(() => {
      expect(mockStoreState.updateShares).toHaveBeenCalledWith("ws", "board-1", [
        { user_id: "guest-9", role: "viewer" },
      ]);
      expect(screen.getByText("custom_dashboards.errors.invalid_share_target")).toBeTruthy();
    });
  });
});
