/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import enCommon from "../../../../packages/i18n/src/locales/en/common.json";
import enPowerK from "../../../../packages/i18n/src/locales/en/power-k.json";
import zhCommon from "../../../../packages/i18n/src/locales/zh-CN/common.json";
import zhPowerK from "../../../../packages/i18n/src/locales/zh-CN/power-k.json";
import type { IAdvancedSearchResponse, IWorkspaceSearchResults } from "@plane/types";
import { PowerKCommandRegistry } from "@/components/power-k/core/registry";
import type { TPowerKCommandConfig, TPowerKContext } from "@/components/power-k/core/types";
import { ProjectsAppPowerKCommandsList } from "@/components/power-k/ui/modal/commands-list";
import { ProjectsAppPowerKModalWrapper } from "@/components/power-k/ui/modal/wrapper";
import { AdvancedSearchRoot } from "./advanced-search-root";
import {
  buildSearchParams,
  normalizeSearchInput,
  parseSearchEntity,
  parseSearchProjects,
  splitHighlightSegments,
} from "./search-helpers";

const { mockSearchWorkspaceResults, mockSearchWorkspace, mockPush, mockTogglePowerKModal, mockSetToast } = vi.hoisted(
  () => ({
    mockSearchWorkspaceResults: vi.fn(),
    mockSearchWorkspace: vi.fn(),
    mockPush: vi.fn(),
    mockTogglePowerKModal: vi.fn(),
    mockSetToast: vi.fn(),
  })
);

let mockLocale: "en" | "zh-CN" = "zh-CN";
let mockParams: Record<string, string | undefined> = { workspaceSlug: "team-alpha", projectId: "proj-1" };
let mockActivePage: any = null;
const mockCommandRegistry = new PowerKCommandRegistry();

const BASE_COMMANDS: TPowerKCommandConfig[] = [
  {
    id: "nav-home",
    i18n_title: "power_k.navigation_actions.nav_home",
    group: "navigation",
    keySequence: "gh",
    closeOnSelect: true,
    isVisible: () => true,
    isEnabled: () => true,
    type: "action",
    action: vi.fn(),
  },
  {
    id: "create-issue",
    i18n_title: "power_k.creation_actions.create_work_item",
    group: "create",
    shortcut: "c",
    closeOnSelect: true,
    isVisible: () => true,
    isEnabled: () => true,
    type: "action",
    action: vi.fn(),
  },
  {
    id: "pref-theme",
    i18n_title: "power_k.preferences_actions.update_theme",
    group: "preferences",
    closeOnSelect: false,
    isVisible: () => true,
    isEnabled: () => true,
    type: "action",
    action: vi.fn(),
  },
  {
    id: "help-shortcuts",
    i18n_title: "power_k.help_actions.open_keyboard_shortcuts",
    group: "help",
    shortcut: "?",
    closeOnSelect: true,
    isVisible: () => true,
    isEnabled: () => true,
    type: "action",
    action: vi.fn(),
  },
  {
    id: "acc-signout",
    i18n_title: "power_k.account_actions.sign_out",
    group: "account",
    closeOnSelect: true,
    isVisible: () => true,
    isEnabled: () => true,
    type: "action",
    action: vi.fn(),
  },
  {
    id: "misc-sidebar",
    i18n_title: "power_k.miscellaneous_actions.toggle_app_sidebar",
    group: "miscellaneous",
    shortcut: "b",
    closeOnSelect: true,
    isVisible: () => true,
    isEnabled: () => true,
    type: "action",
    action: vi.fn(),
  },
];

const localeDictionaries = {
  en: [enCommon, enPowerK],
  "zh-CN": [zhCommon, zhPowerK],
} as const;

function lookupTranslation(locale: "en" | "zh-CN", key: string, vars?: Record<string, unknown>): string {
  const parts = key.split(".");
  for (const dict of localeDictionaries[locale]) {
    let cursor: unknown = dict;
    for (const part of parts) {
      if (cursor && typeof cursor === "object" && part in cursor) {
        cursor = (cursor as Record<string, unknown>)[part];
      } else {
        cursor = undefined;
        break;
      }
    }
    if (typeof cursor === "string") {
      if (!vars) return cursor;
      return cursor.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? `{${k}}`));
    }
  }
  return key;
}

const stableTranslate = (key: string, vars?: Record<string, unknown>) => lookupTranslation(mockLocale, key, vars);

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: stableTranslate,
    currentLocale: mockLocale,
  }),
}));

vi.mock("@/services/workspace.service", () => {
  class MockWorkspaceService {
    searchWorkspaceResults = mockSearchWorkspaceResults;
    searchWorkspace = mockSearchWorkspace;
  }
  return {
    WorkspaceService: MockWorkspaceService,
  };
});

vi.mock("@/hooks/store/use-project", () => ({
  useProject: () => ({
    joinedProjectIds: ["proj-1", "proj-2"],
    getProjectById: (id: string) =>
      id === "proj-1"
        ? { id: "proj-1", name: "Web App", identifier: "WEB" }
        : id === "proj-2"
          ? { id: "proj-2", name: "Mobile App", identifier: "MOB" }
          : undefined,
  }),
}));

vi.mock("@/hooks/store/use-power-k", () => ({
  usePowerK: () => ({
    activePage: mockActivePage,
    setActivePage: (p: any) => {
      mockActivePage = p;
    },
    togglePowerKModal: mockTogglePowerKModal,
    commandRegistry: mockCommandRegistry,
  }),
}));

vi.mock("@/hooks/use-app-router", () => ({
  useAppRouter: () => ({ push: mockPush }),
}));

vi.mock("next/navigation", () => ({
  useParams: () => mockParams,
}));

vi.mock("@plane/blocks/toast", () => ({
  setToast: mockSetToast,
}));

function LocationEcho() {
  const loc = useLocation();
  return <div data-testid="current-location">{`${loc.pathname}${loc.search}`}</div>;
}

function makeResponse(overrides: Partial<IAdvancedSearchResponse> = {}): IAdvancedSearchResponse {
  return {
    query: "调研",
    entity: "all",
    results: [],
    counts: {
      all: 0,
      issue: 0,
      project: 0,
      page: 0,
      comment: 0,
      cycle: 0,
      module: 0,
      issue_view: 0,
      intake: 0,
    },
    next_cursor: null,
    next_page_results: false,
    ...overrides,
  };
}

describe("Q02 Advanced Search & Power K integration", () => {
  beforeAll(() => {
    if (typeof globalThis.ResizeObserver === "undefined") {
      globalThis.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      } as unknown as typeof ResizeObserver;
    }
    if (typeof Element.prototype.scrollIntoView !== "function") {
      Reflect.set(Element.prototype, "scrollIntoView", vi.fn());
    }
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mockLocale = "zh-CN";
    mockParams = { workspaceSlug: "team-alpha", projectId: "proj-1" };
    mockActivePage = null;
    mockCommandRegistry.clear();
    mockCommandRegistry.registerMultiple(BASE_COMMANDS);
    mockSearchWorkspace.mockResolvedValue({
      results: { workspace: [], project: [], issue: [], cycle: [], module: [], issue_view: [], page: [] },
    } satisfies IWorkspaceSearchResults);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("normalizes CJK/full-width input, validates entity/projects, and splits safe highlight segments", () => {
    expect(normalizeSearchInput("  调研\u3000\u3000进度  ")).toBe("调研 进度");
    expect(parseSearchEntity("page")).toBe("page");
    expect(parseSearchEntity("unknown")).toBe("all");
    expect(parseSearchProjects("proj-1, proj-2 ,proj-1")).toEqual(["proj-1", "proj-2"]);
    expect(buildSearchParams({ q: "调研", entity: "issue", projects: ["proj-1"] }).toString()).toBe(
      "q=%E8%B0%83%E7%A0%94&entity=issue&projects=proj-1"
    );

    const segments = splitHighlightSegments('前置 <script>alert("xss")</script> 调研 进度 后置', ["调研", "进度"]);
    expect(segments.filter((s) => s.highlighted).map((s) => s.text)).toEqual(["调研", "进度"]);
  });

  it("hydrates URL params, syncs entity chip selection, and renders plain-text highlight without HTML execution", async () => {
    mockSearchWorkspaceResults.mockResolvedValue(
      makeResponse({
        query: "调研",
        entity: "page",
        counts: {
          all: 2,
          issue: 1,
          project: 0,
          page: 1,
          comment: 0,
          cycle: 0,
          module: 0,
          issue_view: 0,
          intake: 0,
        },
        results: [
          {
            kind: "page",
            id: "page-1",
            title: "年度调研文档 <img src=x onerror=alert(1)>",
            excerpt: '包含 <script>alert("xss")</script> 调研 安全正文片段',
            match_source: "body",
            updated_at: "2026-12-08T00:00:00Z",
            project: { id: "proj-1", identifier: "WEB", name: "Web App" },
            link: "/team-alpha/projects/proj-1/pages/page-1",
          },
        ],
      })
    );

    render(
      <MemoryRouter initialEntries={["/team-alpha/search?q=%E8%B0%83%E7%A0%94&entity=page&projects=proj-1,proj-2"]}>
        <Routes>
          <Route
            path="/:workspaceSlug/search"
            element={
              <>
                <LocationEcho />
                <AdvancedSearchRoot workspaceSlug="team-alpha" />
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    );

    const input = screen.getByLabelText("搜索") as HTMLInputElement;
    expect(input.value).toBe("调研");
    expect(screen.getByTestId("search-project-filter-badge").textContent).toBe("2");
    expect(screen.getByTestId("search-entity-chip-page").getAttribute("aria-selected")).toBe("true");

    await waitFor(() => {
      expect(mockSearchWorkspaceResults).toHaveBeenCalledWith(
        "team-alpha",
        { q: "调研", entity: "page", projects: "proj-1,proj-2" },
        expect.any(AbortSignal)
      );
    });

    const card = await screen.findByTestId("search-result-card-page-page-1");
    expect(card).toBeTruthy();
    // HTML tags remain inert text: zero script or img nodes executed/injected in DOM
    expect(card.querySelectorAll("script").length).toBe(0);
    expect(card.querySelectorAll("img").length).toBe(0);
    const marks = card.querySelectorAll("mark");
    expect(Array.from(marks).map((m) => m.textContent)).toEqual(["调研", "调研"]);
    expect(screen.getByTestId("search-result-excerpt").textContent).toContain('<script>alert("xss")</script>');

    // Switching entity chip updates URL and fetches new entity
    fireEvent.click(screen.getByTestId("search-entity-chip-issue"));
    await waitFor(() => {
      expect(screen.getByTestId("current-location").textContent).toContain("entity=issue");
      expect(mockSearchWorkspaceResults).toHaveBeenLastCalledWith(
        "team-alpha",
        { q: "调研", entity: "issue", projects: "proj-1,proj-2" },
        expect.any(AbortSignal)
      );
    });
  });

  it("shows empty state without API calls when q is empty and guards against stale out-of-order responses", async () => {
    let resolveFirst!: (val: IAdvancedSearchResponse) => void;
    let firstSignal!: AbortSignal;
    let callCount = 0;

    mockSearchWorkspaceResults.mockImplementation((_slug: string, _params: any, signal: AbortSignal) => {
      callCount += 1;
      if (callCount === 1) {
        firstSignal = signal;
        return new Promise<IAdvancedSearchResponse>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve(
        makeResponse({
          query: "新词",
          counts: { ...makeResponse().counts, all: 1, issue: 1 },
          results: [
            {
              kind: "issue",
              id: "newer-issue",
              title: "新词 最新结果",
              excerpt: null,
              match_source: "title",
              updated_at: "2026-12-08T00:00:00Z",
              sequence_id: 99,
              project: { id: "proj-1", identifier: "WEB", name: "Web App" },
              link: "/team-alpha/browse/WEB-99",
            },
          ],
        })
      );
    });

    render(
      <MemoryRouter initialEntries={["/team-alpha/search"]}>
        <Routes>
          <Route path="/:workspaceSlug/search" element={<AdvancedSearchRoot workspaceSlug="team-alpha" />} />
        </Routes>
      </MemoryRouter>
    );

    // Empty q -> initial empty state, 0 API requests
    expect(screen.getByTestId("search-empty-initial")).toBeTruthy();
    expect(mockSearchWorkspaceResults).not.toHaveBeenCalled();

    const input = screen.getByLabelText("搜索");

    // Request 1 via Enter
    fireEvent.change(input, { target: { value: "旧词" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(callCount).toBe(1));

    // Request 2 supersedes Request 1 immediately
    fireEvent.change(input, { target: { value: "新词" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(callCount).toBe(2));

    expect(firstSignal.aborted).toBe(true);
    expect(await screen.findByTestId("search-result-card-issue-newer-issue")).toBeTruthy();

    // Even if Request 1 resolves late, it must NOT overwrite Request 2's results
    await act(async () => {
      resolveFirst(
        makeResponse({
          query: "旧词",
          counts: { ...makeResponse().counts, all: 1, issue: 1 },
          results: [
            {
              kind: "issue",
              id: "stale-issue",
              title: "旧词 过期结果",
              excerpt: null,
              match_source: "title",
              updated_at: "2026-12-08T00:00:00Z",
              sequence_id: 1,
              project: { id: "proj-1", identifier: "WEB", name: "Web App" },
              link: "/team-alpha/browse/WEB-1",
            },
          ],
        })
      );
    });

    expect(screen.queryByTestId("search-result-card-issue-stale-issue")).toBeNull();
    expect(screen.getByTestId("search-result-card-issue-newer-issue")).toBeTruthy();
  });

  it("preserves Power K 6 command groups & shortcuts and navigates to advanced search on non-empty query", async () => {
    const context: TPowerKContext = {
      params: { workspaceSlug: "team-alpha", projectId: "proj-1" },
      currentUserId: "user-1",
      activeCommand: null,
      activeContext: null,
      shouldShowContextBasedActions: true,
      setShouldShowContextBasedActions: vi.fn(),
      router: { push: mockPush } as any,
      closePalette: mockTogglePowerKModal,
      setActiveCommand: vi.fn(),
      setActivePage: vi.fn(),
    };

    render(
      <ProjectsAppPowerKModalWrapper
        commandsListComponent={ProjectsAppPowerKCommandsList}
        context={context}
        isOpen
        onClose={mockTogglePowerKModal}
      />
    );

    // 1. All 6 command groups and shortcuts remain visible when query is empty
    expect(screen.getByText("转到主页")).toBeTruthy();
    expect(screen.getByText("新建工作项")).toBeTruthy();
    expect(screen.getByText("更改界面主题")).toBeTruthy();
    expect(screen.getByText("打开键盘快捷键")).toBeTruthy();
    expect(screen.getByText("退出登录")).toBeTruthy();
    expect(screen.getByText("切换应用侧边栏")).toBeTruthy();
    expect(screen.queryByText("转到高级搜索")).toBeNull();

    // 2. Typing a query reveals "Go to advanced search" entry and clicking navigates with q & projects
    const cmdInput = screen.getByPlaceholderText("输入命令或搜索");
    fireEvent.change(cmdInput, { target: { value: "调研" } });

    const goToAdvancedItem = await screen.findByText("转到高级搜索");
    expect(goToAdvancedItem).toBeTruthy();

    fireEvent.click(goToAdvancedItem);
    expect(mockTogglePowerKModal).toHaveBeenCalledWith(false);
    expect(mockPush).toHaveBeenCalledWith("/team-alpha/search?q=%E8%B0%83%E7%A0%94&projects=proj-1");
  });

  it("cancels pending debounce and preserves newly selected entity & project filters without stale overwrites", async () => {
    vi.useFakeTimers();
    mockSearchWorkspaceResults.mockResolvedValue(makeResponse({ query: "新词", entity: "page" }));

    render(
      <MemoryRouter initialEntries={["/team-alpha/search?q=%E6%97%A7%E8%AF%8D&entity=all&projects=proj-1"]}>
        <Routes>
          <Route
            path="/:workspaceSlug/search"
            element={
              <>
                <LocationEcho />
                <AdvancedSearchRoot workspaceSlug="team-alpha" />
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    );

    await act(async () => {
      await Promise.resolve();
    });

    const input = screen.getByLabelText("搜索") as HTMLInputElement;
    // 1. User types new keyword (debounce timer pending), then immediately clicks "page" entity chip before 300ms
    fireEvent.change(input, { target: { value: "新词" } });
    fireEvent.click(screen.getByTestId("search-entity-chip-page"));

    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.getByTestId("current-location").textContent).toBe(
      "/team-alpha/search?q=%E6%96%B0%E8%AF%8D&entity=page&projects=proj-1"
    );

    // Advancing past 300ms must NOT allow any pending timer to overwrite entity=page back to entity=all
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });

    expect(screen.getByTestId("current-location").textContent).toBe(
      "/team-alpha/search?q=%E6%96%B0%E8%AF%8D&entity=page&projects=proj-1"
    );
    expect(mockSearchWorkspaceResults).toHaveBeenLastCalledWith(
      "team-alpha",
      { q: "新词", entity: "page", projects: "proj-1" },
      expect.any(AbortSignal)
    );

    // 2. User types another keyword (debounce pending) and immediately clears project filters before 300ms
    fireEvent.change(input, { target: { value: "迭代" } });
    fireEvent.click(screen.getByRole("button", { name: "清除" }));

    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });

    expect(screen.getByTestId("current-location").textContent).toBe(
      "/team-alpha/search?q=%E8%BF%AD%E4%BB%A3&entity=page"
    );
    expect(mockSearchWorkspaceResults).toHaveBeenLastCalledWith(
      "team-alpha",
      { q: "迭代", entity: "page" },
      expect.any(AbortSignal)
    );
  });
});
