/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, within } from "@testing-library/react";
import { WORKSPACE_SIDEBAR_STATIC_PINNED_NAVIGATION_ITEMS_LINKS } from "@plane/constants";
import { EUserWorkspaceRoles } from "@plane/types";
import type { ICycle } from "@plane/types";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { WorkspaceActiveCycleHeader } from "@/app/(all)/[workspaceSlug]/(projects)/active-cycles/header";
import WorkspaceActiveCyclesPage from "@/app/(all)/[workspaceSlug]/(projects)/active-cycles/page";
import { SidebarItemBase } from "@/components/workspace/sidebar/sidebar-item";
import { CycleStore } from "@/store/cycle.store";
import {
  buildActiveCycleProgressSegments,
  getActiveCycleProgressSummary,
  groupActiveCyclesByProject,
} from "./active-cycles-utils";
import { WorkspaceActiveCyclesView } from "./workspace-active-cycles-view";

const mockState = vi.hoisted(() => ({
  workspaceSlug: "demo-ws",
  cycleMap: {} as Record<string, ICycle>,
  activeCycleIds: null as string[] | null,
  loader: false,
  error: false,
  fetchWorkspaceActiveCycles: vi.fn(async () => [] as ICycle[]),
  addCycleToFavorites: vi.fn(async () => undefined),
  removeCycleFromFavorites: vi.fn(async () => undefined),
  projectsMap: {} as Record<string, { id: string; name: string; logo_props?: unknown }>,
  allowPermissions: vi.fn(() => true),
  pathname: "/demo-ws/active-cycles/",
  searchParams: new URLSearchParams(),
  routerPush: vi.fn(),
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key, currentLocale: "en" }),
}));

vi.mock("react-router", async () => {
  const actual = await vi.importActual<typeof import("react-router")>("react-router");
  return {
    ...actual,
    useParams: () => ({ workspaceSlug: mockState.workspaceSlug }),
  };
});

vi.mock("next/navigation", () => ({
  useParams: () => ({ workspaceSlug: mockState.workspaceSlug }),
  usePathname: () => mockState.pathname,
  useSearchParams: () => mockState.searchParams,
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: any) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("@/components/core/page-title", () => ({
  PageHead: () => null,
}));

vi.mock("@/hooks/use-app-router", () => ({
  useAppRouter: () => ({ push: mockState.routerPush }),
}));

vi.mock("@/hooks/store/use-workspace", () => ({
  useWorkspace: () => ({
    currentWorkspace: { id: "ws-1", slug: mockState.workspaceSlug, name: "Demo Workspace" },
  }),
}));

vi.mock("@/hooks/store/use-app-theme", () => ({
  useAppTheme: () => ({
    toggleSidebar: vi.fn(),
    isExtendedSidebarOpened: false,
    toggleExtendedSidebar: vi.fn(),
  }),
}));

vi.mock("@/hooks/store/use-cycle", () => ({
  useCycle: () => ({
    fetchWorkspaceActiveCycles: mockState.fetchWorkspaceActiveCycles,
    getWorkspaceActiveCycleIds: () => mockState.activeCycleIds,
    getWorkspaceActiveCycles: () =>
      (mockState.activeCycleIds ?? []).map((id) => mockState.cycleMap[id]).filter(Boolean),
    getCycleById: (id: string) => mockState.cycleMap[id] ?? null,
    addCycleToFavorites: mockState.addCycleToFavorites,
    removeCycleFromFavorites: mockState.removeCycleFromFavorites,
    workspaceActiveCyclesLoader: mockState.loader,
    workspaceActiveCyclesError: mockState.error,
  }),
}));

vi.mock("@/hooks/store/use-project", () => ({
  useProject: () => ({
    getProjectById: (projectId: string) => mockState.projectsMap[projectId],
  }),
}));

vi.mock("@/hooks/store/use-member", () => ({
  useMember: () => ({
    getUserDetails: () => ({ id: "user-1", display_name: "Alice" }),
  }),
}));

vi.mock("@/hooks/store/user", () => ({
  useUser: () => ({ data: { id: "user-1" } }),
  useUserProfile: () => ({ data: { start_of_the_week: 1 } }),
  useUserPermissions: () => ({ allowPermissions: mockState.allowPermissions }),
}));

vi.mock("@/hooks/use-navigation-preferences", () => ({
  useWorkspaceNavigationPreferences: () => ({
    isWorkspaceItemPinned: () => false,
  }),
}));

vi.mock("@/hooks/use-timezone-converter", () => ({
  useTimeZoneConverter: () => ({
    isProjectTimeZoneDifferent: () => false,
    getProjectUTCOffset: () => null,
    renderFormattedDateInUserTimezone: (date: string) => date,
  }),
}));

vi.mock("@/components/cycles/cycle-peek-overview", () => ({
  CyclePeekOverview: () => null,
}));

vi.mock("@/components/cycles/quick-actions", () => ({
  CycleQuickActions: () => <span data-testid="cycle-quick-actions" />,
}));

vi.mock("@/components/cycles/transfer-issues-modal", () => ({
  TransferIssuesModal: () => null,
}));

beforeAll(() => {
  const storage = new Map<string, string>();
  const mockLocalStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storage.set(key, String(value));
    },
    removeItem: (key: string) => {
      storage.delete(key);
    },
    clear: () => {
      storage.clear();
    },
    key: (index: number) => Array.from(storage.keys())[index] ?? null,
    get length() {
      return storage.size;
    },
  };
  Object.defineProperty(globalThis, "localStorage", { value: mockLocalStorage, configurable: true });
  Object.defineProperty(window, "localStorage", { value: mockLocalStorage, configurable: true });
});

const makeCycle = (overrides: Partial<ICycle> = {}): ICycle => ({
  id: "cycle-1",
  name: "Sprint 1",
  description: "",
  start_date: "2026-11-25",
  end_date: "2026-12-08",
  owned_by_id: "user-1",
  project_id: "proj-1",
  workspace_id: "ws-1",
  status: "current",
  sort_order: 1,
  archived_at: null,
  view_props: { filters: {} },
  progress: [],
  version: 1,
  is_favorite: false,
  project_detail: {
    id: "proj-1",
    name: "Core Platform",
    identifier: "CORE",
    logo_props: null,
  },
  total_issues: 10,
  completed_issues: 4,
  started_issues: 3,
  unstarted_issues: 2,
  backlog_issues: 1,
  cancelled_issues: 0,
  backlog_estimate_points: 0,
  started_estimate_points: 0,
  unstarted_estimate_points: 0,
  cancelled_estimate_points: 0,
  progress_snapshot: undefined,
  ...overrides,
});

afterEach(() => {
  vi.clearAllMocks();
  mockState.cycleMap = {};
  mockState.activeCycleIds = null;
  mockState.loader = false;
  mockState.error = false;
  mockState.projectsMap = {};
  mockState.allowPermissions.mockImplementation(() => true);
});

describe("active-cycles-utils", () => {
  it("groups active cycles by project_detail while preserving order", () => {
    const c1 = makeCycle({
      id: "c1",
      project_id: "p1",
      project_detail: { id: "p1", name: "Alpha", identifier: "ALP" },
    });
    const c2 = makeCycle({ id: "c2", project_id: "p2", project_detail: { id: "p2", name: "Beta", identifier: "BET" } });
    const c3 = makeCycle({
      id: "c3",
      project_id: "p1",
      project_detail: { id: "p1", name: "Alpha", identifier: "ALP" },
    });

    const groups = groupActiveCyclesByProject([c1, c2, c3]);
    expect(groups).toHaveLength(2);
    expect(groups[0].projectId).toBe("p1");
    expect(groups[0].projectDetail.name).toBe("Alpha");
    expect(groups[0].cycles.map((c) => c.id)).toEqual(["c1", "c3"]);
    expect(groups[1].projectId).toBe("p2");
    expect(groups[1].cycles.map((c) => c.id)).toEqual(["c2"]);
  });

  it("computes progress summary & segments from cycle snapshot metrics", () => {
    const cycle = makeCycle({
      total_issues: 12,
      completed_issues: 5,
      started_issues: 3,
      unstarted_issues: 2,
      backlog_issues: 0,
      cancelled_issues: 2,
    });

    const summary = getActiveCycleProgressSummary(cycle);
    expect(summary).toEqual({
      totalIssues: 12,
      completedIssues: 5,
      cancelledIssues: 2,
      activeScope: 10,
      percentage: 50,
    });

    const segments = buildActiveCycleProgressSegments(cycle, (group) => group);
    expect(segments.map((s) => ({ id: s.id, value: s.value }))).toEqual([
      { id: "completed_issues", value: 5 },
      { id: "started_issues", value: 3 },
      { id: "unstarted_issues", value: 2 },
      { id: "backlog_issues", value: 0 },
    ]);
  });
});

describe("CycleStore.fetchWorkspaceActiveCycles", () => {
  it("paginates active cycles, hydrates cycleMap, and preserves order", async () => {
    const store = new CycleStore({
      router: {},
      favorite: {},
      projectEstimate: {},
    } as any);

    const page1 = makeCycle({ id: "c-page-1", name: "Cycle Page 1" });
    const page2 = makeCycle({ id: "c-page-2", name: "Cycle Page 2", project_id: "proj-2" });

    const workspaceActiveCycles = vi
      .fn()
      .mockResolvedValueOnce({
        results: [page1],
        next_page_results: true,
        next_cursor: "100:1:0",
      })
      .mockResolvedValueOnce({
        results: [page2],
        next_page_results: false,
        next_cursor: "",
      });

    store.cycleService = { workspaceActiveCycles } as any;

    const fetched = await store.fetchWorkspaceActiveCycles("demo-ws");
    expect(fetched.map((c) => c.id)).toEqual(["c-page-1", "c-page-2"]);
    expect(workspaceActiveCycles).toHaveBeenCalledTimes(2);
    expect(workspaceActiveCycles).toHaveBeenNthCalledWith(1, "demo-ws", undefined, 100);
    expect(workspaceActiveCycles).toHaveBeenNthCalledWith(2, "demo-ws", "100:1:0", 100);
    expect(store.getWorkspaceActiveCycleIds("demo-ws")).toEqual(["c-page-1", "c-page-2"]);
    expect(store.getWorkspaceActiveCycles("demo-ws").map((c) => c.name)).toEqual(["Cycle Page 1", "Cycle Page 2"]);
    expect(store.getCycleById("c-page-1")?.name).toBe("Cycle Page 1");
    expect(store.workspaceActiveCyclesLoader).toBe(false);
    expect(store.workspaceActiveCyclesError).toBe(false);
  });

  it("sets workspaceActiveCyclesError when request fails", async () => {
    const store = new CycleStore({
      router: {},
      favorite: {},
      projectEstimate: {},
    } as any);

    store.cycleService = {
      workspaceActiveCycles: vi.fn().mockRejectedValue(new Error("Network error")),
    } as any;

    await expect(store.fetchWorkspaceActiveCycles("demo-ws")).rejects.toThrow("Network error");
    expect(store.workspaceActiveCyclesLoader).toBe(false);
    expect(store.workspaceActiveCyclesError).toBe(true);
  });
});

describe("WorkspaceActiveCyclesView & navigation", () => {
  it("renders loading skeleton while loading initial workspace active cycles", () => {
    mockState.loader = true;
    mockState.activeCycleIds = null;

    render(<WorkspaceActiveCyclesView workspaceSlug="demo-ws" />);

    expect(screen.getByTestId("workspace-active-cycles-skeleton")).toBeTruthy();
  });

  it("renders empty state when joined projects have no active cycles", () => {
    mockState.loader = false;
    mockState.activeCycleIds = [];

    render(<WorkspaceActiveCyclesView workspaceSlug="demo-ws" />);

    const emptyRoot = screen.getByTestId("workspace-active-cycles-empty");
    expect(within(emptyRoot).getByText("workspace_empty_state.active_cycles.title")).toBeTruthy();
    expect(within(emptyRoot).getByText("workspace_empty_state.active_cycles.description")).toBeTruthy();
  });

  it("groups cycles by project_detail and renders progress, dates, and favorite toggle", () => {
    const c1 = makeCycle({
      id: "cycle-alpha-1",
      name: "Alpha Sprint 12",
      project_id: "proj-alpha",
      project_detail: { id: "proj-alpha", name: "Alpha Project", identifier: "ALP", logo_props: null },
      completed_issues: 3,
      total_issues: 6,
      cancelled_issues: 0,
      is_favorite: true,
    });
    const c2 = makeCycle({
      id: "cycle-beta-1",
      name: "Beta Sprint 4",
      project_id: "proj-beta",
      project_detail: { id: "proj-beta", name: "Beta Project", identifier: "BET", logo_props: null },
      completed_issues: 1,
      total_issues: 4,
      cancelled_issues: 0,
      is_favorite: false,
    });

    mockState.cycleMap = {
      [c1.id]: c1,
      [c2.id]: c2,
    };
    mockState.activeCycleIds = [c1.id, c2.id];

    render(<WorkspaceActiveCyclesPage />);

    expect(mockState.fetchWorkspaceActiveCycles).toHaveBeenCalledWith("demo-ws");
    expect(screen.getByText("Alpha Project")).toBeTruthy();
    expect(screen.getByText("Beta Project")).toBeTruthy();
    expect(screen.getByText("Alpha Sprint 12")).toBeTruthy();
    expect(screen.getByText("Beta Sprint 4")).toBeTruthy();
    expect(screen.getByText("3/6 (50%)")).toBeTruthy();
    expect(screen.getByText("1/4 (25%)")).toBeTruthy();
    expect(screen.getByLabelText("Alpha Sprint 12 project_cycles.active_cycle.progress")).toBeTruthy();
    expect(screen.getByLabelText("Beta Sprint 4 project_cycles.active_cycle.progress")).toBeTruthy();

    const alphaCard = screen.getByTestId("active-cycle-card-cycle-alpha-1");
    expect(within(alphaCard).getByText(/Nov 25/)).toBeTruthy();

    const betaCard = screen.getByTestId("active-cycle-card-cycle-beta-1");
    const betaButtons = within(betaCard).getAllByRole("button");
    fireEvent.click(betaButtons[betaButtons.length - 1]);
    expect(mockState.addCycleToFavorites).toHaveBeenCalledWith("demo-ws", "proj-beta", "cycle-beta-1");
  });

  it("renders error state with retry action when fetch fails", () => {
    mockState.error = true;
    mockState.activeCycleIds = [];

    render(<WorkspaceActiveCyclesView workspaceSlug="demo-ws" />);

    expect(screen.getByText("common.error.message")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "common.retry" }));
    expect(mockState.fetchWorkspaceActiveCycles).toHaveBeenCalledTimes(2);
  });

  it("removes upgrade badge from header and exposes active cycles to workspace viewer in sidebar", () => {
    render(<WorkspaceActiveCycleHeader />);
    expect(screen.getByText("active_cycles")).toBeTruthy();
    expect(screen.queryByText("sidebar.pro")).toBeNull();

    const activeCyclesItem = WORKSPACE_SIDEBAR_STATIC_PINNED_NAVIGATION_ITEMS_LINKS.find(
      (item) => item.key === "active_cycles"
    );
    expect(activeCyclesItem).toBeDefined();
    expect(activeCyclesItem?.access).toContain(EUserWorkspaceRoles.GUEST);
    expect(activeCyclesItem?.href).toBe("/active-cycles/");

    render(<SidebarItemBase item={activeCyclesItem!} />);
    const sidebarLink = screen.getByRole("link", { name: "active_cycles" });
    expect(sidebarLink.getAttribute("href")).toBe("/demo-ws/active-cycles/");
    expect(screen.queryByText("sidebar.pro")).toBeNull();
    expect(mockState.allowPermissions).toHaveBeenCalledWith(
      expect.arrayContaining([EUserWorkspaceRoles.GUEST]),
      expect.anything(),
      "demo-ws"
    );
  });
});
