/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// locales
import enNotification from "../../../../packages/i18n/src/locales/en/notification.json";
import enEmptyState from "../../../../packages/i18n/src/locales/en/empty-state.json";
import zhNotification from "../../../../packages/i18n/src/locales/zh-CN/notification.json";
import zhEmptyState from "../../../../packages/i18n/src/locales/zh-CN/empty-state.json";
// plane imports
import {
  ENotificationEntityFilter,
  ENotificationFilterType,
  ENotificationLoader,
  ENotificationOrderBy,
  ENotificationTab,
} from "@plane/constants";
import type { TNotification, TNotificationInboxDefaultView, TNotificationPaginatedInfo } from "@plane/types";
// store & utils
import {
  hasActiveInboxSearchOrFilters,
  normalizeInboxFilters,
  resolveInitialInboxView,
} from "@/store/notifications/inbox-view.utils";
import { WorkspaceNotificationStore } from "@/store/notifications/workspace-notifications.store";
import type { CoreRootStore } from "@/store/root.store";
// components
import { NotificationCardListRoot } from "./notification-card/root";
import { NotificationsSidebarRoot } from "./sidebar/root";

const mocks = vi.hoisted(() => ({
  fetchDefaultView: vi.fn(),
  updateDefaultView: vi.fn(),
  resetDefaultView: vi.fn(),
  fetchNotifications: vi.fn(),
  fetchUnreadNotificationsCount: vi.fn(),
  markAllNotificationsAsRead: vi.fn(),
  updateUserProfile: vi.fn(),
  setToast: vi.fn(),
  navigate: vi.fn(),
}));

let mockLocale: "en" | "zh-CN" = "zh-CN";
let mockWorkspaceSlug = "ws-alpha";
let mockUserProfile: { notification_view_mode: "full" | "compact" } = { notification_view_mode: "full" };
let activeStore: WorkspaceNotificationStore;

const localeDictionaries = {
  en: [enNotification, enEmptyState],
  "zh-CN": [zhNotification, zhEmptyState],
} as const;

function lookupTranslation(locale: "en" | "zh-CN", key: string): string {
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
    if (typeof cursor === "string") return cursor;
  }
  return key;
}

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => lookupTranslation(mockLocale, key),
    currentLocale: mockLocale,
  }),
}));

vi.mock("@plane/blocks/toast", () => ({
  setToast: mocks.setToast,
}));

vi.mock("@/services/workspace-notification.service", () => ({
  default: {
    fetchDefaultView: mocks.fetchDefaultView,
    updateDefaultView: mocks.updateDefaultView,
    resetDefaultView: mocks.resetDefaultView,
    fetchNotifications: mocks.fetchNotifications,
    fetchUnreadNotificationsCount: mocks.fetchUnreadNotificationsCount,
    markAllNotificationsAsRead: mocks.markAllNotificationsAsRead,
  },
}));

vi.mock("@/hooks/store/notifications", () => ({
  useWorkspaceNotifications: () => activeStore,
}));

vi.mock("@/hooks/store/notifications/use-notification", () => ({
  useNotification: (id: string) => ({
    asJson: activeStore.notifications[id],
    markNotificationAsRead: vi.fn(),
  }),
}));

vi.mock("@/hooks/store/use-workspace", () => ({
  useWorkspace: () => ({
    getWorkspaceBySlug: (slug: string) => ({ id: `id-${slug}`, slug }),
  }),
}));

vi.mock("@/hooks/store/user", () => ({
  useUserProfile: () => ({
    data: mockUserProfile,
    updateUserProfile: mocks.updateUserProfile,
  }),
}));

vi.mock("@/hooks/store/use-issue-detail", () => ({
  useIssueDetail: () => ({
    getIsIssuePeeked: () => false,
    setPeekIssue: vi.fn(),
  }),
}));

vi.mock("@/hooks/use-app-router", () => ({
  useAppRouter: () => ({ push: mocks.navigate }),
}));

vi.mock("@/hooks/use-platform-os", () => ({
  usePlatformOS: () => ({ isMobile: false }),
}));

vi.mock("@/components/workspace-notifications/sidebar/notification-card/options", () => ({
  NotificationOption: () => null,
}));

vi.mock("@makeplane/propel/components/scroll-area", () => ({
  ScrollArea: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

function makeNotification(id: string, overrides: Partial<TNotification> = {}): TNotification {
  return {
    id,
    title: `Notification ${id}`,
    data: {
      issue: {
        id: `issue-${id}`,
        sequence_id: 1,
        identifier: "WEB",
        name: `Issue ${id}`,
        state_name: "Todo",
        state_group: "unstarted",
      },
      issue_activity: {
        id: `act-${id}`,
        actor: "actor-1",
        field: "priority",
        issue_comment: "",
        verb: "updated",
        new_value: "high",
        old_value: "low",
      },
    },
    entity_identifier: `issue-${id}`,
    entity_name: "issue",
    message_html: "",
    message: undefined,
    message_stripped: undefined,
    sender: "in_app:issue_activities:subscribed",
    receiver: "user-1",
    triggered_by: "actor-1",
    triggered_by_details: {
      id: "actor-1",
      display_name: "Tester",
      first_name: "Test",
      last_name: "User",
      avatar_url: "",
      is_bot: false,
    },
    read_at: undefined,
    archived_at: undefined,
    snoozed_till: undefined,
    is_inbox_issue: false,
    is_mentioned_notification: false,
    workspace: "id-ws-alpha",
    project: "proj-1",
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    created_by: "actor-1",
    updated_by: "actor-1",
    ...overrides,
  };
}

function makePaginatedResponse(items: TNotification[]): TNotificationPaginatedInfo {
  return {
    next_cursor: "300:1:0",
    prev_cursor: "300:0:1",
    next_page_results: false,
    prev_page_results: false,
    total_pages: 1,
    extra_stats: undefined,
    count: items.length,
    total_count: items.length,
    results: items,
    grouped_by: undefined,
    sub_grouped_by: undefined,
  };
}

function createStore(slug = "ws-alpha"): WorkspaceNotificationStore {
  const rootStub = {
    router: { workspaceSlug: slug },
  } as unknown as CoreRootStore;
  return new WorkspaceNotificationStore(rootStub);
}

function renderSidebar(slug = "ws-alpha") {
  mockWorkspaceSlug = slug;
  return render(
    <MemoryRouter initialEntries={[`/${slug}/notifications/`]}>
      <Routes>
        <Route path="/:workspaceSlug/notifications/" element={<NotificationsSidebarRoot />} />
      </Routes>
    </MemoryRouter>
  );
}

describe("Step05 N02 Workspace Notifications", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    if (typeof globalThis.ResizeObserver === "undefined") {
      globalThis.ResizeObserver = class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    }
    if (typeof Element !== "undefined" && !Element.prototype.getAnimations) {
      // jsdom does not implement Web Animations API used internally by Base UI ScrollArea
      // oxlint-disable-next-line no-extend-native
      Object.defineProperty(Element.prototype, "getAnimations", {
        value: () => [],
        configurable: true,
      });
    }
    mockLocale = "zh-CN";
    mockWorkspaceSlug = "ws-alpha";
    mockUserProfile = { notification_view_mode: "full" };
    activeStore = createStore(mockWorkspaceSlug);
    mocks.fetchUnreadNotificationsCount.mockResolvedValue({
      total_unread_notifications_count: 2,
      mention_unread_notifications_count: 1,
    });
    mocks.fetchDefaultView.mockResolvedValue({
      default_tab: "all",
      default_order_by: "-created_at",
      default_filters: {
        type: { assigned: false, created: false, subscribed: false },
        entity: "all",
        snoozed: false,
        archived: false,
        read: false,
      },
      is_default: true,
    });
    mocks.fetchNotifications.mockResolvedValue(makePaginatedResponse([]));
    mocks.updateDefaultView.mockImplementation(async (_slug, payload) => ({
      default_tab: payload.default_tab ?? "all",
      default_order_by: payload.default_order_by ?? "-created_at",
      default_filters: payload.default_filters ?? {
        type: { assigned: false, created: false, subscribed: false },
        entity: "all",
        snoozed: false,
        archived: false,
        read: false,
      },
      is_default: false,
    }));
    mocks.resetDefaultView.mockResolvedValue({
      default_tab: "all",
      default_order_by: "-created_at",
      default_filters: {
        type: { assigned: false, created: false, subscribed: false },
        entity: "all",
        snoozed: false,
        archived: false,
        read: false,
      },
      is_default: true,
    });
    mocks.updateUserProfile.mockResolvedValue({ notification_view_mode: "compact" });
    mocks.markAllNotificationsAsRead.mockResolvedValue({});
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("resolves initial view with priority: explicit URL > saved workspace default > system default", () => {
    const saved: TNotificationInboxDefaultView = {
      default_tab: "mentions",
      default_order_by: "unread",
      default_filters: {
        type: { assigned: true, created: false, subscribed: false },
        entity: ENotificationEntityFilter.PAGE,
        snoozed: false,
        archived: false,
        read: true,
      },
      is_default: false,
    };

    // 1. No URL, no saved -> system default
    const systemOnly = resolveInitialInboxView({});
    expect(systemOnly.tab).toBe(ENotificationTab.ALL);
    expect(systemOnly.orderBy).toBe(ENotificationOrderBy.NEWEST_FIRST);
    expect(systemOnly.filters.read).toBe(false);

    // 2. Saved default overrides system default
    const fromSaved = resolveInitialInboxView({ savedDefaultView: saved });
    expect(fromSaved.tab).toBe(ENotificationTab.MENTIONS);
    expect(fromSaved.orderBy).toBe(ENotificationOrderBy.UNREAD_FIRST);
    expect(fromSaved.filters.entity).toBe(ENotificationEntityFilter.PAGE);
    expect(fromSaved.filters.type.assigned).toBe(true);
    expect(fromSaved.filters.read).toBe(true);

    // 3. Explicit URL overrides saved default
    const fromUrl = resolveInitialInboxView({
      savedDefaultView: saved,
      urlSearchParams: new URLSearchParams("tab=all&order_by=created_at&read=true&search=调研"),
    });
    expect(fromUrl.tab).toBe(ENotificationTab.ALL);
    expect(fromUrl.orderBy).toBe(ENotificationOrderBy.OLDEST_FIRST);
    expect(fromUrl.filters.read).toBe(false);
    expect(fromUrl.searchQuery).toBe("调研");
    // Unspecified URL fields still inherit saved default
    expect(fromUrl.filters.entity).toBe(ENotificationEntityFilter.PAGE);
  });

  it("cancels in-flight workspace requests on workspace switch and ignores stale responses", async () => {
    let resolveAlphaList!: (value: TNotificationPaginatedInfo) => void;
    let alphaSignal: AbortSignal | undefined;

    mocks.fetchDefaultView.mockImplementation(async (slug: string) => ({
      default_tab: slug === "ws-alpha" ? "mentions" : "all",
      default_order_by: slug === "ws-alpha" ? "created_at" : "-created_at",
      default_filters: {
        type: { assigned: false, created: false, subscribed: false },
        entity: "all",
        snoozed: false,
        archived: false,
        read: false,
      },
      is_default: false,
    }));

    mocks.fetchNotifications.mockImplementation((slug: string, _params, signal?: AbortSignal) => {
      if (slug === "ws-alpha") {
        alphaSignal = signal;
        return new Promise<TNotificationPaginatedInfo>((resolve) => {
          resolveAlphaList = resolve;
        });
      }
      return Promise.resolve(makePaginatedResponse([makeNotification("beta-1", { workspace: "id-ws-beta" })]));
    });

    const alphaInit = activeStore.initializeWorkspaceInbox("ws-alpha");
    await waitFor(() => expect(alphaSignal).toBeDefined());

    // Switch to ws-beta before ws-alpha resolves
    await activeStore.initializeWorkspaceInbox("ws-beta");
    expect(alphaSignal?.aborted).toBe(true);

    // Resolve stale ws-alpha response after switching -> must NOT pollute ws-beta store
    resolveAlphaList(makePaginatedResponse([makeNotification("alpha-stale", { workspace: "id-ws-alpha" })]));
    await alphaInit;

    expect(activeStore.activeWorkspaceSlug).toBe("ws-beta");
    expect(activeStore.notificationIdsByWorkspaceId("id-ws-beta")).toEqual(["beta-1"]);
    expect(activeStore.notifications["alpha-stale"]).toBeUndefined();
  });

  it("debounces search by 300ms, supports Esc/clear, and preserves server ordering", async () => {
    vi.useFakeTimers();

    const older = makeNotification("n-old", { created_at: "2026-12-01T00:00:00Z" });
    const newer = makeNotification("n-new", { created_at: "2026-12-02T00:00:00Z" });
    // Server returns [older, newer] for created_at ascending
    mocks.fetchNotifications.mockResolvedValue(makePaginatedResponse([older, newer]));

    activeStore.orderBy = ENotificationOrderBy.OLDEST_FIRST;
    await activeStore.getNotifications("ws-alpha", ENotificationLoader.INIT_LOADER);

    // Must preserve server order [n-old, n-new] instead of forcing created_at desc on client!
    expect(activeStore.notificationIdsByWorkspaceId("id-ws-alpha")).toEqual(["n-old", "n-new"]);

    renderSidebar("ws-alpha");

    // Click search icon -> expands input and focuses
    const searchToggle = screen.getByRole("button", { name: "搜索通知" });
    fireEvent.click(searchToggle);

    const searchInput = screen.getByPlaceholderText("搜索通知…");
    expect(document.activeElement).toBe(searchInput);

    // Rapid typing should debounce 300ms and only fire once with final value
    mocks.fetchNotifications.mockClear();
    fireEvent.change(searchInput, { target: { value: "调" } });
    fireEvent.change(searchInput, { target: { value: "调研" } });
    expect(mocks.fetchNotifications).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(300);
    });
    expect(mocks.fetchNotifications).toHaveBeenCalledTimes(1);
    expect(mocks.fetchNotifications.mock.calls[0][1].search).toBe("调研");

    // Escape clears search and cancels pending debounce
    mocks.fetchNotifications.mockClear();
    fireEvent.change(searchInput, { target: { value: "pending" } });
    fireEvent.keyDown(searchInput, { key: "Escape" });
    await act(async () => {
      vi.advanceTimersByTime(350);
    });
    expect(activeStore.searchQuery).toBe("");
    // Cleared previous committed "调研" -> triggered 1 fetch without search
    expect(mocks.fetchNotifications).toHaveBeenCalledTimes(1);
    expect(mocks.fetchNotifications.mock.calls[0][1].search).toBeUndefined();
  });

  it("renders mentions empty copy and search no-match empty state with clear button", async () => {
    activeStore.currentNotificationTab = ENotificationTab.MENTIONS;
    renderSidebar("ws-alpha");

    // Mentions empty copy
    expect(screen.getByText("您的工作项的提及将显示在此处")).toBeTruthy();

    // Activate search with 0 hits -> resolves from loader to search/filter empty state with clear action
    act(() => {
      activeStore.setSearchQuery("不存在关键词");
      activeStore.updateFilters("entity", ENotificationEntityFilter.PAGE);
    });

    expect(await screen.findByText("没有找到匹配的通知")).toBeTruthy();
    const clearBtn = screen.getByRole("button", { name: "清除搜索和筛选" });
    fireEvent.click(clearBtn);

    await waitFor(() => expect(activeStore.searchQuery).toBe(""));
    expect(activeStore.filters.entity).toBe(ENotificationEntityFilter.ALL);
    expect(activeStore.filters.type[ENotificationFilterType.ASSIGNED]).toBe(false);

    // When search is active, Mark All as Read clarifies scope and sends mentioned without search
    act(() => {
      activeStore.setSearchQuery("调研");
    });
    await screen.findByText("没有找到匹配的通知");
    const markAllBtn = screen.getByRole("button", {
      name: "将当前视图通知全部标记为已读（不含搜索词限制）",
    });
    fireEvent.click(markAllBtn);
    await waitFor(() => expect(mocks.markAllNotificationsAsRead).toHaveBeenCalledTimes(1));
    expect(mocks.markAllNotificationsAsRead.mock.calls[0][1]).toMatchObject({
      mentioned: true,
    });
    expect(mocks.markAllNotificationsAsRead.mock.calls[0][1].search).toBeUndefined();
  });

  it("saves current view as default excluding search/cursor and restores system default", async () => {
    activeStore.currentNotificationTab = ENotificationTab.MENTIONS;
    activeStore.orderBy = ENotificationOrderBy.UNREAD_FIRST;
    activeStore.filters.read = true;
    activeStore.searchQuery = "临时搜索词";

    await activeStore.saveCurrentAsDefaultView("ws-alpha");
    expect(mocks.updateDefaultView).toHaveBeenCalledWith("ws-alpha", {
      default_tab: ENotificationTab.MENTIONS,
      default_order_by: ENotificationOrderBy.UNREAD_FIRST,
      default_filters: {
        type: { assigned: false, created: false, subscribed: false },
        entity: "all",
        snoozed: false,
        archived: false,
        read: true,
      },
    });
    // Ensure search/cursor are never persisted
    const savedPayload = mocks.updateDefaultView.mock.calls[0][1];
    expect(savedPayload.search).toBeUndefined();
    expect(savedPayload.q).toBeUndefined();
    expect(savedPayload.cursor).toBeUndefined();

    // Restore system default
    await activeStore.resetDefaultView("ws-alpha");
    expect(mocks.resetDefaultView).toHaveBeenCalledWith("ws-alpha");
    expect(activeStore.currentNotificationTab).toBe(ENotificationTab.ALL);
    expect(activeStore.orderBy).toBe(ENotificationOrderBy.NEWEST_FIRST);
    expect(activeStore.filters.read).toBe(false);
  });

  it("interacts with Default View menu, density mode, and Sort dropdown in UI", async () => {
    const item1 = makeNotification("n-1", { workspace: "id-ws-alpha" });
    mocks.fetchNotifications.mockResolvedValue(makePaginatedResponse([item1]));
    await activeStore.getNotifications("ws-alpha", ENotificationLoader.INIT_LOADER);

    renderSidebar("ws-alpha");

    // Open Default View menu
    const defaultViewBtn = screen.getByRole("button", { name: "默认视图" });
    fireEvent.click(defaultViewBtn);

    // Click "将当前视图设为默认"
    const saveItem = await screen.findByText("将当前视图设为默认");
    fireEvent.click(saveItem);
    await waitFor(() => expect(mocks.updateDefaultView).toHaveBeenCalledTimes(1));
    expect(mocks.setToast).toHaveBeenCalledWith(
      expect.objectContaining({ type: "success", message: "已保存为默认收件箱视图" })
    );

    // Re-open menu and switch density to compact
    fireEvent.click(defaultViewBtn);
    const compactOption = await screen.findByText("紧凑");
    fireEvent.click(compactOption);
    await waitFor(() => expect(mocks.updateUserProfile).toHaveBeenCalledWith({ notification_view_mode: "compact" }));

    // Open Sort dropdown and select "未读优先"
    const sortBtn = screen.getByRole("button", { name: "排序方式" });
    fireEvent.click(sortBtn);
    const unreadFirstOption = await screen.findByText("未读优先");
    fireEvent.click(unreadFirstOption);
    await waitFor(() => expect(activeStore.orderBy).toBe(ENotificationOrderBy.UNREAD_FIRST));
  });

  it("strictly preserves issue-only entity preference from saved default view and URL params", async () => {
    const normalized = normalizeInboxFilters({ entity: ENotificationEntityFilter.ISSUE });
    expect(normalized.entity).toBe(ENotificationEntityFilter.ISSUE);
    expect(hasActiveInboxSearchOrFilters(normalized, "")).toBe(true);

    const savedIssueDefault: TNotificationInboxDefaultView = {
      default_tab: "all",
      default_order_by: "-created_at",
      default_filters: {
        type: { assigned: false, created: false, subscribed: false },
        entity: ENotificationEntityFilter.ISSUE,
        snoozed: false,
        archived: false,
        read: false,
      },
      is_default: false,
    };

    const resolvedFromSaved = resolveInitialInboxView({ savedDefaultView: savedIssueDefault });
    expect(resolvedFromSaved.filters.entity).toBe(ENotificationEntityFilter.ISSUE);

    const resolvedFromUrl = resolveInitialInboxView({
      savedDefaultView: {
        ...savedIssueDefault,
        default_filters: { ...savedIssueDefault.default_filters, entity: ENotificationEntityFilter.ALL },
      },
      urlSearchParams: new URLSearchParams("entity=issue"),
    });
    expect(resolvedFromUrl.filters.entity).toBe(ENotificationEntityFilter.ISSUE);

    mocks.fetchDefaultView.mockResolvedValue(savedIssueDefault);
    const issueNotif = makeNotification("issue-1", { entity_name: "issue", workspace: "id-ws-alpha" });
    const pageNotif = makeNotification("page-1", { entity_name: "page", workspace: "id-ws-alpha" });
    mocks.fetchNotifications.mockResolvedValue(makePaginatedResponse([issueNotif, pageNotif]));

    await activeStore.initializeWorkspaceInbox("ws-alpha");
    expect(activeStore.filters.entity).toBe(ENotificationEntityFilter.ISSUE);
    expect(mocks.fetchNotifications).toHaveBeenCalledWith(
      "ws-alpha",
      expect.objectContaining({ entity: "issue" }),
      expect.anything()
    );
    expect(activeStore.notificationIdsByWorkspaceId("id-ws-alpha")).toEqual(["issue-1"]);
  });

  it("prevents slow Load More responses from overwriting a newer query or workspace", async () => {
    const page1Item = makeNotification("p1-item", { workspace: "id-ws-alpha" });
    const newQueryItem = makeNotification("new-query-item", { workspace: "id-ws-alpha" });
    const stalePage2Item = makeNotification("stale-p2-item", { workspace: "id-ws-alpha" });

    let resolveSlowLoadMore!: (value: TNotificationPaginatedInfo) => void;
    let slowLoadMoreSignal: AbortSignal | undefined;

    mocks.fetchNotifications.mockImplementation((_slug, params, signal?: AbortSignal) => {
      if (params.search === "新查询") {
        return Promise.resolve(makePaginatedResponse([newQueryItem]));
      }
      if (params.cursor === "300:1:0") {
        slowLoadMoreSignal = signal;
        return new Promise<TNotificationPaginatedInfo>((resolve) => {
          resolveSlowLoadMore = resolve;
        });
      }
      return Promise.resolve({
        ...makePaginatedResponse([page1Item]),
        next_cursor: "300:1:0",
        next_page_results: true,
      });
    });

    await activeStore.getNotifications("ws-alpha", ENotificationLoader.INIT_LOADER, "init" as never);
    expect(activeStore.notificationIdsByWorkspaceId("id-ws-alpha")).toEqual(["p1-item"]);

    // Start slow Load More (NEXT)
    const slowLoadMorePromise = activeStore.getNotifications(
      "ws-alpha",
      ENotificationLoader.PAGINATION_LOADER,
      "next" as never
    );
    await waitFor(() => expect(slowLoadMoreSignal).toBeDefined());

    // User triggers a new search query before slow Load More returns
    activeStore.setSearchQuery("新查询");
    await waitFor(() => expect(activeStore.notificationIdsByWorkspaceId("id-ws-alpha")).toEqual(["new-query-item"]));
    expect(slowLoadMoreSignal?.aborted).toBe(true);

    // Resolve slow Load More late -> MUST NOT append or overwrite new query results
    resolveSlowLoadMore(makePaginatedResponse([stalePage2Item]));
    await slowLoadMorePromise;

    expect(activeStore.notificationIdsByWorkspaceId("id-ws-alpha")).toEqual(["new-query-item"]);
    expect(activeStore.notifications["stale-p2-item"]).toBeUndefined();
  });

  it("ignores stale save/resetDefaultView responses after switching workspace", async () => {
    let resolveSlowSave!: (value: TNotificationInboxDefaultView) => void;
    let resolveSlowReset!: (value: TNotificationInboxDefaultView) => void;

    const betaDefault: TNotificationInboxDefaultView = {
      default_tab: "mentions",
      default_order_by: "unread",
      default_filters: {
        type: { assigned: false, created: true, subscribed: false },
        entity: ENotificationEntityFilter.ALL,
        snoozed: false,
        archived: false,
        read: false,
      },
      is_default: false,
    };

    mocks.fetchDefaultView.mockImplementation(async (slug: string) =>
      slug === "ws-beta"
        ? betaDefault
        : {
            default_tab: "all",
            default_order_by: "-created_at",
            default_filters: {
              type: { assigned: false, created: false, subscribed: false },
              entity: ENotificationEntityFilter.ALL,
              snoozed: false,
              archived: false,
              read: false,
            },
            is_default: true,
          }
    );
    mocks.fetchNotifications.mockImplementation(async (slug: string) =>
      slug === "ws-beta"
        ? makePaginatedResponse([
            makeNotification("beta-mention", {
              workspace: "id-ws-beta",
              is_mentioned_notification: true,
            }),
          ])
        : makePaginatedResponse([])
    );

    mocks.updateDefaultView.mockImplementation(
      () =>
        new Promise<TNotificationInboxDefaultView>((resolve) => {
          resolveSlowSave = resolve;
        })
    );
    mocks.resetDefaultView.mockImplementation(
      () =>
        new Promise<TNotificationInboxDefaultView>((resolve) => {
          resolveSlowReset = resolve;
        })
    );

    await activeStore.initializeWorkspaceInbox("ws-alpha");
    const alphaSavePromise = activeStore.saveCurrentAsDefaultView("ws-alpha");
    const alphaResetPromise = activeStore.resetDefaultView("ws-alpha");

    // Switch to ws-beta while ws-alpha save/reset are still in flight
    await activeStore.initializeWorkspaceInbox("ws-beta");
    expect(activeStore.activeWorkspaceSlug).toBe("ws-beta");
    expect(activeStore.currentNotificationTab).toBe(ENotificationTab.MENTIONS);
    expect(activeStore.defaultView).toEqual(betaDefault);
    expect(activeStore.notificationIdsByWorkspaceId("id-ws-beta")).toEqual(["beta-mention"]);

    // Late resolution of ws-alpha save and reset MUST NOT overwrite ws-beta state
    resolveSlowSave({
      default_tab: "all",
      default_order_by: "created_at",
      default_filters: {
        type: { assigned: false, created: false, subscribed: false },
        entity: ENotificationEntityFilter.ALL,
        snoozed: false,
        archived: false,
        read: false,
      },
      is_default: false,
    });
    resolveSlowReset({
      default_tab: "all",
      default_order_by: "-created_at",
      default_filters: {
        type: { assigned: false, created: false, subscribed: false },
        entity: ENotificationEntityFilter.ALL,
        snoozed: false,
        archived: false,
        read: false,
      },
      is_default: true,
    });

    const [saveRes, resetRes] = await Promise.all([alphaSavePromise, alphaResetPromise]);
    expect(saveRes).toBeUndefined();
    expect(resetRes).toBeUndefined();
    expect(activeStore.activeWorkspaceSlug).toBe("ws-beta");
    expect(activeStore.currentNotificationTab).toBe(ENotificationTab.MENTIONS);
    expect(activeStore.orderBy).toBe(ENotificationOrderBy.UNREAD_FIRST);
    expect(activeStore.defaultView).toEqual(betaDefault);
    expect(activeStore.notificationIdsByWorkspaceId("id-ws-beta")).toEqual(["beta-mention"]);
    expect(activeStore.isSavingDefaultView).toBe(false);
  });

  it("prevents stale workspace A Load More from aborting workspace B, reusing B's cursor, or sticking B's loader", async () => {
    let resolveBetaLoadMore!: (value: TNotificationPaginatedInfo) => void;
    let betaLoadMoreSignal: AbortSignal | undefined;
    let resolveStaleAlphaNext!: (value: TNotificationPaginatedInfo) => void;

    mocks.fetchDefaultView.mockResolvedValue({
      default_tab: "all",
      default_order_by: "-created_at",
      default_filters: {
        type: { assigned: false, created: false, subscribed: false },
        entity: ENotificationEntityFilter.ALL,
        snoozed: false,
        archived: false,
        read: false,
      },
      is_default: true,
    });

    mocks.fetchNotifications.mockImplementation((slug: string, params, signal?: AbortSignal) => {
      if (slug === "ws-alpha" && params.cursor === "cursor-alpha-2") {
        return new Promise<TNotificationPaginatedInfo>((resolve) => {
          resolveStaleAlphaNext = resolve;
        });
      }
      if (slug === "ws-alpha") {
        return Promise.resolve({
          ...makePaginatedResponse([makeNotification("alpha-1", { workspace: "id-ws-alpha" })]),
          next_cursor: "cursor-alpha-2",
          next_page_results: true,
        });
      }
      if (slug === "ws-beta" && params.cursor === "cursor-beta-2") {
        betaLoadMoreSignal = signal;
        return new Promise<TNotificationPaginatedInfo>((resolve) => {
          resolveBetaLoadMore = resolve;
        });
      }
      return Promise.resolve({
        ...makePaginatedResponse([makeNotification("beta-1", { workspace: "id-ws-beta" })]),
        next_cursor: "cursor-beta-2",
        next_page_results: true,
      });
    });

    // 1. Workspace A initializes page 1 and starts an in-flight NEXT
    await activeStore.initializeWorkspaceInbox("ws-alpha");
    const staleInFlightAlphaNext = activeStore.getNotifications(
      "ws-alpha",
      ENotificationLoader.PAGINATION_LOADER,
      "next" as never,
      "cursor-alpha-2"
    );

    // 2. Switch to Workspace B and start B's own Load More
    await activeStore.initializeWorkspaceInbox("ws-beta");
    expect(activeStore.activeWorkspaceSlug).toBe("ws-beta");
    expect(activeStore.paginationInfo?.next_cursor).toBe("cursor-beta-2");

    const fetchCountBeforeBetaNext = mocks.fetchNotifications.mock.calls.length;
    const betaNextPromise = activeStore.getNotifications(
      "ws-beta",
      ENotificationLoader.PAGINATION_LOADER,
      "next" as never,
      "cursor-beta-2"
    );
    await waitFor(() => expect(betaLoadMoreSignal).toBeDefined());
    expect(activeStore.loader).toBe(ENotificationLoader.PAGINATION_LOADER);
    expect(mocks.fetchNotifications.mock.calls.length).toBe(fetchCountBeforeBetaNext + 1);

    // 3. Stale workspace A callback fires AFTER B is active (without & with stale cursor)
    const afterSwitchAlphaNext = await activeStore.getNotifications(
      "ws-alpha",
      ENotificationLoader.PAGINATION_LOADER,
      "next" as never
    );
    const afterSwitchWrongCursor = await activeStore.getNotifications(
      "ws-beta",
      ENotificationLoader.PAGINATION_LOADER,
      "next" as never,
      "cursor-alpha-2"
    );

    expect(afterSwitchAlphaNext).toBeUndefined();
    expect(afterSwitchWrongCursor).toBeUndefined();
    expect(betaLoadMoreSignal?.aborted).toBe(false);
    // Must not issue a duplicate request reusing B's cursor
    expect(mocks.fetchNotifications.mock.calls.length).toBe(fetchCountBeforeBetaNext + 1);
    expect(activeStore.loader).toBe(ENotificationLoader.PAGINATION_LOADER);

    // 4. Late arrival of pre-switch A NEXT must not clear or pollute B
    resolveStaleAlphaNext(makePaginatedResponse([makeNotification("alpha-stale", { workspace: "id-ws-alpha" })]));
    await expect(staleInFlightAlphaNext).resolves.toBeUndefined();
    expect(activeStore.loader).toBe(ENotificationLoader.PAGINATION_LOADER);

    // 5. B completes normally and clears its own loader
    resolveBetaLoadMore(makePaginatedResponse([makeNotification("beta-2", { workspace: "id-ws-beta" })]));
    await betaNextPromise;
    expect(activeStore.loader).toBeUndefined();
    expect(activeStore.notificationIdsByWorkspaceId("id-ws-beta")).toEqual(["beta-1", "beta-2"]);
    expect(activeStore.notifications["alpha-stale"]).toBeUndefined();
  });

  it("silently discards Reset tail completion in UI when workspace switches during trailing refresh", async () => {
    mockUserProfile = { notification_view_mode: "compact" };
    let resolveAlphaResetRefresh!: (value: TNotificationPaginatedInfo) => void;
    let resetRefreshAttempted = false;

    const betaDefault: TNotificationInboxDefaultView = {
      default_tab: "mentions",
      default_order_by: "unread",
      default_filters: {
        type: { assigned: false, created: false, subscribed: false },
        entity: ENotificationEntityFilter.PAGE,
        snoozed: false,
        archived: false,
        read: false,
      },
      is_default: false,
    };

    mocks.fetchDefaultView.mockImplementation(async (slug: string) =>
      slug === "ws-beta"
        ? betaDefault
        : {
            default_tab: "all",
            default_order_by: "-created_at",
            default_filters: {
              type: { assigned: false, created: false, subscribed: false },
              entity: ENotificationEntityFilter.ALL,
              snoozed: false,
              archived: false,
              read: false,
            },
            is_default: false,
          }
    );

    let alphaFetchCount = 0;
    mocks.fetchNotifications.mockImplementation((slug: string) => {
      if (slug === "ws-beta") {
        return Promise.resolve(
          makePaginatedResponse([
            makeNotification("beta-only", {
              workspace: "id-ws-beta",
              is_mentioned_notification: true,
              entity_name: "page",
            }),
          ])
        );
      }
      alphaFetchCount += 1;
      if (alphaFetchCount >= 2) {
        resetRefreshAttempted = true;
        return new Promise<TNotificationPaginatedInfo>((resolve) => {
          resolveAlphaResetRefresh = resolve;
        });
      }
      return Promise.resolve(makePaginatedResponse([makeNotification("alpha-1", { workspace: "id-ws-alpha" })]));
    });

    mocks.resetDefaultView.mockResolvedValue({
      default_tab: "all",
      default_order_by: "-created_at",
      default_filters: {
        type: { assigned: false, created: false, subscribed: false },
        entity: ENotificationEntityFilter.ALL,
        snoozed: false,
        archived: false,
        read: false,
      },
      is_default: true,
    });

    await activeStore.initializeWorkspaceInbox("ws-alpha");
    renderSidebar("ws-alpha");

    const defaultViewBtn = screen.getByRole("button", { name: "默认视图" });
    fireEvent.click(defaultViewBtn);
    const resetItem = await screen.findByText("恢复系统默认");
    fireEvent.click(resetItem);

    // Wait until resetDefaultView API succeeded and the trailing getNotifications refresh is in flight
    await waitFor(() => expect(resetRefreshAttempted).toBe(true));

    // Switch to ws-beta BEFORE the trailing getNotifications inside resetDefaultView finishes
    await activeStore.initializeWorkspaceInbox("ws-beta");
    expect(activeStore.activeWorkspaceSlug).toBe("ws-beta");
    expect(activeStore.defaultView).toEqual(betaDefault);

    // Resolve the stale alpha reset refresh tail (even if service mock didn't reject on abort)
    resolveAlphaResetRefresh(
      makePaginatedResponse([makeNotification("alpha-reset-item", { workspace: "id-ws-alpha" })])
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Must NOT trigger global density update or toast side effects after switching workspace
    expect(mocks.updateUserProfile).not.toHaveBeenCalled();
    expect(mocks.setToast).not.toHaveBeenCalled();
    expect(activeStore.activeWorkspaceSlug).toBe("ws-beta");
    expect(activeStore.defaultView).toEqual(betaDefault);
    expect(activeStore.notificationIdsByWorkspaceId("id-ws-beta")).toEqual(["beta-only"]);
  });

  it("recovers isSavingDefaultView on same-workspace re-init and guards against stale finally overwrite", async () => {
    const saveResolvers: Array<(value: TNotificationInboxDefaultView) => void> = [];
    mocks.fetchDefaultView.mockResolvedValue({
      default_tab: "all",
      default_order_by: "-created_at",
      default_filters: {
        type: { assigned: false, created: false, subscribed: false },
        entity: ENotificationEntityFilter.ALL,
        snoozed: false,
        archived: false,
        read: false,
      },
      is_default: true,
    });
    mocks.fetchNotifications.mockResolvedValue(makePaginatedResponse([]));
    mocks.updateDefaultView.mockImplementation(
      () =>
        new Promise<TNotificationInboxDefaultView>((resolve) => {
          saveResolvers.push(resolve);
        })
    );

    await activeStore.initializeWorkspaceInbox("ws-alpha");

    // 1. Start old save in ws-alpha (saving state becomes true)
    const staleSavePromise = activeStore.saveCurrentAsDefaultView("ws-alpha");
    expect(activeStore.isSavingDefaultView).toBe(true);

    // 2. Same-workspace re-init MUST invalidate old save and recover isSavingDefaultView to false
    await activeStore.initializeWorkspaceInbox("ws-alpha");
    expect(activeStore.isSavingDefaultView).toBe(false);

    // 3. Start a new save after re-init
    const freshSavePromise = activeStore.saveCurrentAsDefaultView("ws-alpha");
    expect(activeStore.isSavingDefaultView).toBe(true);

    // 4. Old pre-re-init save resolves first -> MUST return undefined and NOT clear fresh save's loading state
    const staleResult: TNotificationInboxDefaultView = {
      default_tab: "mentions",
      default_order_by: "created_at",
      default_filters: {
        type: { assigned: true, created: false, subscribed: false },
        entity: ENotificationEntityFilter.ALL,
        snoozed: false,
        archived: false,
        read: false,
      },
      is_default: false,
    };
    saveResolvers[0](staleResult);
    expect(await staleSavePromise).toBeUndefined();
    expect(activeStore.isSavingDefaultView).toBe(true);
    expect(activeStore.defaultView?.default_tab).toBe("all");

    // 5. Fresh post-re-init save resolves -> updates defaultView and resets isSavingDefaultView to false
    const freshResult: TNotificationInboxDefaultView = {
      default_tab: "all",
      default_order_by: "unread",
      default_filters: {
        type: { assigned: false, created: false, subscribed: false },
        entity: ENotificationEntityFilter.ALL,
        snoozed: false,
        archived: false,
        read: false,
      },
      is_default: false,
    };
    saveResolvers[1](freshResult);
    expect(await freshSavePromise).toEqual(freshResult);
    expect(activeStore.isSavingDefaultView).toBe(false);
    expect(activeStore.defaultView).toEqual(freshResult);
  });

  it("blocks stale same-slug NEXT callback even when filter toggle produces identical offset cursor", async () => {
    let page2QueryCount = 0;
    let resolveCurrentLoadMore!: (value: TNotificationPaginatedInfo) => void;
    let activeNextSignal: AbortSignal | undefined;

    mocks.fetchDefaultView.mockResolvedValue({
      default_tab: "all",
      default_order_by: "-created_at",
      default_filters: {
        type: { assigned: false, created: false, subscribed: false },
        entity: ENotificationEntityFilter.ALL,
        snoozed: false,
        archived: false,
        read: false,
      },
      is_default: true,
    });

    mocks.fetchNotifications.mockImplementation((_slug: string, params, signal?: AbortSignal) => {
      if (params.cursor === "20:0:0") {
        page2QueryCount += 1;
        activeNextSignal = signal;
        return new Promise<TNotificationPaginatedInfo>((resolve) => {
          resolveCurrentLoadMore = resolve;
        });
      }
      return Promise.resolve({
        ...makePaginatedResponse([makeNotification("first-page-1", { workspace: "id-ws-alpha" })]),
        next_cursor: "20:0:0",
        next_page_results: true,
      });
    });

    await activeStore.initializeWorkspaceInbox("ws-alpha");
    const staleListSessionId = activeStore.activeListSessionId;
    expect(activeStore.paginationInfo?.next_cursor).toBe("20:0:0");

    // Toggle filter on then back off -> same slug, same filterKey, AND same offset cursor "20:0:0"
    activeStore.updateFilters("read", true);
    await waitFor(() => expect(activeStore.activeListSessionId).toBeGreaterThan(staleListSessionId));
    activeStore.updateFilters("read", false);
    await waitFor(() => expect(activeStore.loader).toBeUndefined());
    const freshListSessionId = activeStore.activeListSessionId;
    expect(freshListSessionId).toBeGreaterThan(staleListSessionId);
    expect(activeStore.paginationInfo?.next_cursor).toBe("20:0:0");

    // Render NotificationCardListRoot so UI Load More binds fresh listSessionId, while an active NEXT starts
    render(<NotificationCardListRoot workspaceSlug="ws-alpha" workspaceId="id-ws-alpha" />);
    const loadMoreBtn = await screen.findByRole("button", { name: "load_more" });
    fireEvent.click(loadMoreBtn);
    await waitFor(() => expect(page2QueryCount).toBe(1));
    expect(activeNextSignal).toBeDefined();

    // Old callback from stale generation holding SAME workspaceSlug and SAME offset cursor "20:0:0"
    const staleNextRes = await activeStore.getNotifications(
      "ws-alpha",
      ENotificationLoader.PAGINATION_LOADER,
      "next" as never,
      "20:0:0",
      staleListSessionId
    );

    expect(staleNextRes).toBeUndefined();
    expect(activeNextSignal?.aborted).toBe(false);
    expect(page2QueryCount).toBe(1);

    // Finish fresh generation Load More cleanly
    resolveCurrentLoadMore(makePaginatedResponse([makeNotification("page-2-fresh", { workspace: "id-ws-alpha" })]));
    await waitFor(() => expect(activeStore.loader).toBeUndefined());
    expect(activeStore.notificationIdsByWorkspaceId("id-ws-alpha")).toEqual(["first-page-1", "page-2-fresh"]);
  });

  it("never lets NEXT pagination abort an in-flight CURRENT first-page refresh", async () => {
    let resolveCurrentRefresh!: (value: TNotificationPaginatedInfo) => void;
    let currentRefreshSignal: AbortSignal | undefined;
    let nextFetchCalls = 0;

    mocks.fetchDefaultView.mockResolvedValue({
      default_tab: "all",
      default_order_by: "-created_at",
      default_filters: {
        type: { assigned: false, created: false, subscribed: false },
        entity: ENotificationEntityFilter.ALL,
        snoozed: false,
        archived: false,
        read: false,
      },
      is_default: true,
    });

    let initCompleted = false;
    mocks.fetchNotifications.mockImplementation((_slug: string, params, signal?: AbortSignal) => {
      if (params.cursor === "20:0:0") {
        nextFetchCalls += 1;
        return Promise.resolve(makePaginatedResponse([]));
      }
      if (!initCompleted) {
        initCompleted = true;
        return Promise.resolve({
          ...makePaginatedResponse([makeNotification("initial-1", { workspace: "id-ws-alpha" })]),
          next_cursor: "20:0:0",
          next_page_results: true,
        });
      }
      currentRefreshSignal = signal;
      return new Promise<TNotificationPaginatedInfo>((resolve) => {
        resolveCurrentRefresh = resolve;
      });
    });

    await activeStore.initializeWorkspaceInbox("ws-alpha");
    const sessionBeforeRefresh = activeStore.activeListSessionId;

    // Trigger CURRENT first-page refresh (e.g., header refresh / markAllNotificationsAsRead MUTATION_LOADER)
    const currentRefreshPromise = activeStore.getNotifications(
      "ws-alpha",
      ENotificationLoader.MUTATION_LOADER,
      "current" as never
    );
    await waitFor(() => expect(currentRefreshSignal).toBeDefined());
    expect(activeStore.loader).toBe(ENotificationLoader.MUTATION_LOADER);

    // Concurrent NEXT pagination attempts (with stale session ID or omitted session ID) MUST be ignored cleanly
    const resWithSession = await activeStore.getNotifications(
      "ws-alpha",
      ENotificationLoader.PAGINATION_LOADER,
      "next" as never,
      "20:0:0",
      sessionBeforeRefresh
    );
    const resWithoutSession = await activeStore.getNotifications(
      "ws-alpha",
      ENotificationLoader.PAGINATION_LOADER,
      "next" as never,
      "20:0:0"
    );

    expect(resWithSession).toBeUndefined();
    expect(resWithoutSession).toBeUndefined();
    expect(currentRefreshSignal?.aborted).toBe(false);
    expect(nextFetchCalls).toBe(0);

    // Complete CURRENT refresh -> first page updates cleanly without being swallowed
    resolveCurrentRefresh(
      makePaginatedResponse([makeNotification("refreshed-first-page", { workspace: "id-ws-alpha" })])
    );
    await currentRefreshPromise;

    expect(activeStore.loader).toBeUndefined();
    expect(activeStore.notificationIdsByWorkspaceId("id-ws-alpha")).toEqual(["refreshed-first-page"]);
  });

  it("keeps stale Save failure and Reset completion silent without toast or density change after same-workspace re-init and A->B->A re-entry", async () => {
    mockUserProfile = { notification_view_mode: "compact" };
    let rejectStaleSave!: (reason?: unknown) => void;
    let resolveStaleResetRefresh!: (value: TNotificationPaginatedInfo) => void;
    let staleResetRefreshStarted = false;

    const alphaDefault: TNotificationInboxDefaultView = {
      default_tab: "all",
      default_order_by: "-created_at",
      default_filters: {
        type: { assigned: false, created: false, subscribed: false },
        entity: ENotificationEntityFilter.ALL,
        snoozed: false,
        archived: false,
        read: false,
      },
      is_default: false,
    };

    mocks.fetchDefaultView.mockResolvedValue(alphaDefault);

    let phase: "alpha-init" | "alpha-reset-tail" | "reentry" = "alpha-init";
    mocks.fetchNotifications.mockImplementation((slug: string) => {
      if (slug === "ws-alpha" && phase === "alpha-reset-tail") {
        staleResetRefreshStarted = true;
        phase = "reentry";
        return new Promise<TNotificationPaginatedInfo>((resolve) => {
          resolveStaleResetRefresh = resolve;
        });
      }
      return Promise.resolve(makePaginatedResponse([makeNotification(`${slug}-item`, { workspace: `id-${slug}` })]));
    });

    mocks.updateDefaultView.mockImplementation(
      () =>
        new Promise<TNotificationInboxDefaultView>((_resolve, reject) => {
          rejectStaleSave = reject;
        })
    );
    mocks.resetDefaultView.mockResolvedValue({ ...alphaDefault, is_default: true });

    await activeStore.initializeWorkspaceInbox("ws-alpha");
    renderSidebar("ws-alpha");

    // Part 1: Trigger Save in ws-alpha session 1, then SAME-WORKSPACE re-init ws-alpha -> ws-alpha
    const defaultViewBtn = screen.getByRole("button", { name: "默认视图" });
    fireEvent.click(defaultViewBtn);
    fireEvent.click(await screen.findByText("将当前视图设为默认"));
    await waitFor(() => expect(mocks.updateDefaultView).toHaveBeenCalledTimes(1));

    await activeStore.initializeWorkspaceInbox("ws-alpha");
    expect(activeStore.isSavingDefaultView).toBe(false);

    // Reject pre-re-init Save AFTER same-workspace re-init -> MUST NOT emit stale save_error toast
    rejectStaleSave(new Error("network timeout"));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.setToast).not.toHaveBeenCalled();

    // Part 2: Trigger Reset (in trailing refresh), switch A -> B -> A, then settle Reset tail
    phase = "alpha-reset-tail";
    fireEvent.click(defaultViewBtn);
    fireEvent.click(await screen.findByText("恢复系统默认"));
    await waitFor(() => expect(staleResetRefreshStarted).toBe(true));

    await activeStore.initializeWorkspaceInbox("ws-beta");
    await activeStore.initializeWorkspaceInbox("ws-alpha");
    expect(activeStore.activeWorkspaceSlug).toBe("ws-alpha");
    expect(activeStore.isSavingDefaultView).toBe(false);

    resolveStaleResetRefresh(makePaginatedResponse([makeNotification("stale-reset", { workspace: "id-ws-alpha" })]));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.setToast).not.toHaveBeenCalled();
    expect(mocks.updateUserProfile).not.toHaveBeenCalled();

    // Part 3: Trigger Save via UI, switch A -> B -> A, then reject Save
    fireEvent.click(defaultViewBtn);
    fireEvent.click(await screen.findByText("将当前视图设为默认"));
    await waitFor(() => expect(mocks.updateDefaultView).toHaveBeenCalledTimes(2));

    await activeStore.initializeWorkspaceInbox("ws-beta");
    await activeStore.initializeWorkspaceInbox("ws-alpha");
    expect(activeStore.activeWorkspaceSlug).toBe("ws-alpha");
    expect(activeStore.isSavingDefaultView).toBe(false);

    rejectStaleSave(new Error("stale save failed after A->B->A"));
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.setToast).not.toHaveBeenCalled();
    expect(mocks.updateUserProfile).not.toHaveBeenCalled();
    expect(activeStore.notificationIdsByWorkspaceId("id-ws-alpha")).toEqual(["ws-alpha-item"]);
    expect(activeStore.isSavingDefaultView).toBe(false);
  });

  it("atomically restores paginationOwner after CURRENT 503 failure so Load More triggers a live request and recovers", async () => {
    mocks.fetchDefaultView.mockResolvedValue({
      default_tab: "all",
      default_order_by: "-created_at",
      default_filters: {
        type: { assigned: false, created: false, subscribed: false },
        entity: ENotificationEntityFilter.ALL,
        snoozed: false,
        archived: false,
        read: false,
      },
      is_default: true,
    });

    let rejectCurrentRefresh!: (reason?: unknown) => void;
    let phase: "init" | "current-503" | "next-recover" = "init";
    let nextRequestCount = 0;

    mocks.fetchNotifications.mockImplementation((_slug: string, params) => {
      if (params.cursor === "20:0:0") {
        nextRequestCount += 1;
        return Promise.resolve({
          ...makePaginatedResponse([makeNotification("page-2-recovered", { workspace: "id-ws-alpha" })]),
          next_cursor: undefined,
          next_page_results: false,
        });
      }
      if (phase === "init") {
        return Promise.resolve({
          ...makePaginatedResponse([makeNotification("page-1-existing", { workspace: "id-ws-alpha" })]),
          next_cursor: "20:0:0",
          next_page_results: true,
        });
      }
      return new Promise<TNotificationPaginatedInfo>((_resolve, reject) => {
        rejectCurrentRefresh = reject;
      });
    });

    await activeStore.initializeWorkspaceInbox("ws-alpha");
    const sessionBefore503 = activeStore.activeListSessionId;

    render(<NotificationCardListRoot workspaceSlug="ws-alpha" workspaceId="id-ws-alpha" />);
    const initialLoadMore = (await screen.findByRole("button", { name: "load_more" })) as HTMLButtonElement;
    expect(initialLoadMore.disabled).toBe(false);

    // Trigger CURRENT refresh that will return 503
    phase = "current-503";
    const currentRefreshPromise = activeStore
      .getNotifications("ws-alpha", ENotificationLoader.MUTATION_LOADER, "current" as never)
      .catch((err) => err);

    await waitFor(() => expect(activeStore.loader).toBe(ENotificationLoader.MUTATION_LOADER));
    // While CURRENT refresh is in-flight (paginationOwner cleared), Load More button is hidden so no dead click occurs
    expect(screen.queryByRole("button", { name: "load_more" })).toBeNull();

    // Simulate 503 failure
    const err503 = Object.assign(new Error("Service Unavailable"), { response: { status: 503 } });
    rejectCurrentRefresh(err503);
    const caughtErr = await currentRefreshPromise;
    expect(caughtErr).toBe(err503);
    expect(activeStore.loader).toBeUndefined();

    // Old callback bound to pre-503 session STILL cannot fire
    const stalePre503Next = await activeStore.getNotifications(
      "ws-alpha",
      ENotificationLoader.PAGINATION_LOADER,
      "next" as never,
      "20:0:0",
      sessionBefore503
    );
    expect(stalePre503Next).toBeUndefined();
    expect(nextRequestCount).toBe(0);

    // Rendered Load More button is re-enabled and bound to updated activeListSessionId -> clicking MUST fire NEXT request
    phase = "next-recover";
    const loadMoreAfter503 = screen.getByRole("button", { name: "load_more" }) as HTMLButtonElement;
    expect(loadMoreAfter503.disabled).toBe(false);
    fireEvent.click(loadMoreAfter503);

    await waitFor(() => expect(nextRequestCount).toBe(1));
    await waitFor(() => expect(activeStore.loader).toBeUndefined());
    expect(activeStore.notificationIdsByWorkspaceId("id-ws-alpha")).toEqual(["page-1-existing", "page-2-recovered"]);
  });

  it("reconciles paginationOwner when CURRENT returns undefined so Load More remains live or hides without dead state", async () => {
    mocks.fetchDefaultView.mockResolvedValue({
      default_tab: "all",
      default_order_by: "-created_at",
      default_filters: {
        type: { assigned: false, created: false, subscribed: false },
        entity: ENotificationEntityFilter.ALL,
        snoozed: false,
        archived: false,
        read: false,
      },
      is_default: true,
    });

    let phase: "init" | "current-empty" | "next-recover" = "init";
    let nextRequestCount = 0;

    mocks.fetchNotifications.mockImplementation((_slug: string, params) => {
      if (params.cursor === "20:0:0") {
        nextRequestCount += 1;
        return Promise.resolve({
          ...makePaginatedResponse([makeNotification("page-2-after-empty", { workspace: "id-ws-alpha" })]),
          next_cursor: undefined,
          next_page_results: false,
        });
      }
      if (phase === "init") {
        return Promise.resolve({
          ...makePaginatedResponse([makeNotification("page-1-existing", { workspace: "id-ws-alpha" })]),
          next_cursor: "20:0:0",
          next_page_results: true,
        });
      }
      // Empty API payload mapped to undefined (as in workspace-notification.service.ts: return data || undefined)
      return Promise.resolve(undefined);
    });

    await activeStore.initializeWorkspaceInbox("ws-alpha");
    render(<NotificationCardListRoot workspaceSlug="ws-alpha" workspaceId="id-ws-alpha" />);
    expect(await screen.findByRole("button", { name: "load_more" })).toBeTruthy();

    // CURRENT returns undefined in the same active scope/generation
    phase = "current-empty";
    const emptyRes = await activeStore.getNotifications(
      "ws-alpha",
      ENotificationLoader.MUTATION_LOADER,
      "current" as never
    );
    expect(emptyRes).toBeUndefined();
    expect(activeStore.loader).toBeUndefined();
    expect(activeStore.paginationOwner).toBeDefined();
    expect(activeStore.paginationOwner?.listSessionId).toBe(activeStore.activeListSessionId);

    // Clicking Load More genuinely sends NEXT request (no dead button)
    phase = "next-recover";
    const loadMoreBtn = screen.getByRole("button", { name: "load_more" });
    fireEvent.click(loadMoreBtn);
    await waitFor(() => expect(nextRequestCount).toBe(1));
    await waitFor(() => expect(activeStore.loader).toBeUndefined());
    expect(activeStore.notificationIdsByWorkspaceId("id-ws-alpha")).toEqual(["page-1-existing", "page-2-after-empty"]);
    // Without next_page_results / paginationOwner, no Load More button renders
    expect(screen.queryByRole("button", { name: "load_more" })).toBeNull();
  });

  it("reconciles paginationOwner on un-superseded external cancel during CURRENT and hides button if owner is absent", async () => {
    mocks.fetchDefaultView.mockResolvedValue({
      default_tab: "all",
      default_order_by: "-created_at",
      default_filters: {
        type: { assigned: false, created: false, subscribed: false },
        entity: ENotificationEntityFilter.ALL,
        snoozed: false,
        archived: false,
        read: false,
      },
      is_default: true,
    });

    let phase: "init" | "current-external-abort" | "next-recover" | "init-empty" = "init";
    let nextRequestCount = 0;

    mocks.fetchNotifications.mockImplementation((_slug: string, params) => {
      if (params.cursor === "20:0:0") {
        nextRequestCount += 1;
        return Promise.resolve({
          ...makePaginatedResponse([makeNotification("page-2-after-abort", { workspace: "id-ws-alpha" })]),
          next_cursor: undefined,
          next_page_results: false,
        });
      }
      if (phase === "init") {
        return Promise.resolve({
          ...makePaginatedResponse([makeNotification("page-1-existing", { workspace: "id-ws-alpha" })]),
          next_cursor: "20:0:0",
          next_page_results: true,
        });
      }
      if (phase === "current-external-abort") {
        // External abort in same un-superseded generation (inboxSessionSeq & requestSeq unchanged)
        const abortErr = Object.assign(new Error("The operation was aborted"), { name: "AbortError" });
        return Promise.reject(abortErr);
      }
      return Promise.resolve(undefined);
    });

    await activeStore.initializeWorkspaceInbox("ws-alpha");
    render(<NotificationCardListRoot workspaceSlug="ws-alpha" workspaceId="id-ws-alpha" />);
    expect(await screen.findByRole("button", { name: "load_more" })).toBeTruthy();

    // CURRENT experiences external AbortError while scope and session remain active
    phase = "current-external-abort";
    const abortedRes = await activeStore.getNotifications(
      "ws-alpha",
      ENotificationLoader.MUTATION_LOADER,
      "current" as never
    );
    expect(abortedRes).toBeUndefined();
    expect(activeStore.loader).toBeUndefined();
    expect(activeStore.paginationOwner).toBeDefined();
    expect(activeStore.paginationOwner?.listSessionId).toBe(activeStore.activeListSessionId);

    // Load More recovers cleanly and issues a real NEXT request
    phase = "next-recover";
    fireEvent.click(screen.getByRole("button", { name: "load_more" }));
    await waitFor(() => expect(nextRequestCount).toBe(1));
    await waitFor(() => expect(activeStore.loader).toBeUndefined());
    expect(activeStore.notificationIdsByWorkspaceId("id-ws-alpha")).toEqual(["page-1-existing", "page-2-after-abort"]);

    // Structural UI check: even if paginationInfo is present manually without paginationOwner, Load More is hidden
    act(() => {
      activeStore.paginationInfo = {
        next_cursor: "20:0:0",
        next_page_results: true,
        prev_cursor: "",
        prev_page_results: false,
        total_pages: 2,
        total_results: 2,
        count: 2,
        extra_stats: null,
      } as never;
      activeStore.paginationOwner = undefined;
    });
    expect(screen.queryByRole("button", { name: "load_more" })).toBeNull();

    // INIT returning undefined clears both paginationInfo and paginationOwner atomically
    phase = "init-empty";
    await activeStore.getNotifications("ws-alpha", ENotificationLoader.INIT_LOADER, "init" as never);
    expect(activeStore.paginationInfo).toBeUndefined();
    expect(activeStore.paginationOwner).toBeUndefined();
    expect(screen.queryByRole("button", { name: "load_more" })).toBeNull();
  });
});
