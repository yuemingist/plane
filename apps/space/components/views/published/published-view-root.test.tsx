/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PublishedViewRoot } from "@/components/views/published";

const setThemeMock = vi.fn();

vi.mock("next-themes", () => ({
  useTheme: () => ({
    resolvedTheme: "light",
    setTheme: setThemeMock,
  }),
}));

vi.mock("@plane/i18n", () => ({
  LANGUAGE_STORAGE_KEY: "userLanguage",
  useTranslation: () => ({
    t: (key: string) => key,
    currentLocale: "en",
    changeLanguage: vi.fn(),
    languages: [],
  }),
}));

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const DEFAULT_META = {
  name: "Q4 Release Snapshot",
  project_identifier: "REL",
  filters: {
    priority: ["high"],
    assignees: ["secret-assignee-uuid"],
  },
  rich_filters: { state_group__exact: "started" },
  filters_redacted: true,
  display_filters: {
    layout: "list",
    group_by: null,
    order_by: "sequence_id",
    sub_issue: true,
  },
  display_properties: {
    key: true,
    state: true,
    priority: true,
    start_date: true,
    due_date: true,
  },
  published_at: "2026-12-07T08:30:00Z",
  read_only: true,
};

const PAGE_1_ITEMS = [
  {
    id: "uuid-secret-1",
    name: "Release <script>alert(1)</script> checklist",
    sequence_id: 101,
    priority: "high",
    state_group: "started",
    start_date: "2026-12-01",
    target_date: "2026-12-12",
    assignees: [{ display_name: "Private Assignee", email: "private@example.com" }],
    description_html: "<p>Internal secret description</p>",
    attachments: [{ name: "secret-attachment.pdf" }],
    comments: [{ comment_html: "Internal comment text" }],
  },
  {
    id: "uuid-secret-2",
    name: "Verify rollback plan",
    sequence_id: 102,
    priority: "urgent",
    state_group: "completed",
    start_date: null,
    target_date: null,
  },
];

describe("PublishedViewRoot", () => {
  beforeEach(() => {
    setThemeMock.mockClear();
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("only calls public view meta and issues endpoints with credentials: omit and renders strict allowlist fields", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/public/anchor/anchor-1/view/meta/")) {
        return jsonResponse(DEFAULT_META);
      }
      if (url.includes("/api/public/anchor/anchor-1/view/issues/?per_page=50")) {
        return jsonResponse({
          next_cursor: "cursor-page-2",
          next_page_results: true,
          total_results: 3,
          results: PAGE_1_ITEMS,
        });
      }
      throw new Error(`Unexpected network call: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { container } = render(<PublishedViewRoot anchor="anchor-1" />);

    await waitFor(() => {
      expect(screen.getByTestId("published-view-title").textContent).toBe("Q4 Release Snapshot");
    });

    // Only the two snapshot endpoints are called
    const calledUrls = fetchMock.mock.calls.map((call) => String(call[0]));
    expect(calledUrls).toHaveLength(2);
    expect(calledUrls.every((u) => u.includes("/view/meta/") || u.includes("/view/issues/"))).toBe(true);
    expect(calledUrls.some((u) => u.includes("/settings/") || u.includes("/members/") || u.endsWith("/issues/"))).toBe(
      false
    );
    for (const [, init] of fetchMock.mock.calls) {
      expect((init as RequestInit | undefined)?.credentials).toBe("omit");
    }

    // Header & redaction notice
    expect(screen.getByTestId("published-view-project-identifier").textContent).toBe("REL");
    expect(screen.getByTestId("published-view-readonly-badge")).toBeTruthy();
    expect(screen.getByTestId("published-view-published-at")).toBeTruthy();
    expect(screen.getByTestId("published-view-redacted-banner")).toBeTruthy();

    // Minimal fields rendered as plain text (non-clickable)
    expect(screen.getByText("REL-101")).toBeTruthy();
    expect(screen.getByText("Release <script>alert(1)</script> checklist")).toBeTruthy();
    expect(screen.getByText("REL-102")).toBeTruthy();
    expect(container.querySelectorAll("a").length).toBe(0);

    // Sensitive fields and internal UUIDs must never appear anywhere in DOM
    const domHtml = container.innerHTML;
    expect(domHtml).not.toContain("uuid-secret-1");
    expect(domHtml).not.toContain("uuid-secret-2");
    expect(domHtml).not.toContain("secret-assignee-uuid");
    expect(domHtml).not.toContain("Private Assignee");
    expect(domHtml).not.toContain("private@example.com");
    expect(domHtml).not.toContain("Internal secret description");
    expect(domHtml).not.toContain("secret-attachment.pdf");
    expect(domHtml).not.toContain("Internal comment text");

    // Theme toggle works locally
    fireEvent.click(screen.getByTestId("published-view-theme-toggle"));
    expect(setThemeMock).toHaveBeenCalledWith("dark");
  });

  it("paginates strictly by next_page_results and ignores non-empty next_cursor when next_page_results is false", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/view/meta/")) {
        return jsonResponse({ ...DEFAULT_META, filters_redacted: false });
      }
      if (url.endsWith("/view/issues/?per_page=50")) {
        return jsonResponse({
          next_cursor: "cursor-2",
          next_page_results: true,
          total_results: 3,
          results: PAGE_1_ITEMS,
        });
      }
      if (url.endsWith("/view/issues/?per_page=50&cursor=cursor-2")) {
        return jsonResponse({
          // Backend paginator can still include a cursor string even on the final page
          next_cursor: "stale-cursor-string",
          next_page_results: false,
          total_results: 3,
          results: [
            PAGE_1_ITEMS[1], // duplicate should be deduplicated
            {
              id: "uuid-secret-3",
              name: "Final milestone item",
              sequence_id: 103,
              priority: "low",
              state_group: "unstarted",
              start_date: null,
              target_date: null,
            },
          ],
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<PublishedViewRoot anchor="anchor-page" />);

    await waitFor(() => {
      expect(screen.getByTestId("published-view-load-more")).toBeTruthy();
    });
    expect(screen.queryByTestId("published-view-redacted-banner")).toBeNull();

    fireEvent.click(screen.getByTestId("published-view-load-more"));

    await waitFor(() => {
      expect(screen.getByText("Final milestone item")).toBeTruthy();
    });

    expect(screen.getAllByTestId("published-view-item-row")).toHaveLength(3);
    expect(screen.queryByTestId("published-view-load-more")).toBeNull();
  });

  it("filters loaded snapshot items locally by keyword, state group, and priority and supports reset", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/view/meta/")) return jsonResponse(DEFAULT_META);
        return jsonResponse({
          next_cursor: "c2",
          next_page_results: true,
          total_results: 10,
          results: PAGE_1_ITEMS,
        });
      })
    );

    render(<PublishedViewRoot anchor="anchor-filter" />);

    await waitFor(() => {
      expect(screen.getAllByTestId("published-view-item-row")).toHaveLength(2);
    });

    // Scope hint is visible when more pages exist
    expect(screen.getByTestId("published-view-filter-scope-hint").textContent).toContain(
      "Filters apply to loaded items"
    );

    // Search by identifier key
    fireEvent.change(screen.getByTestId("published-view-search-input"), { target: { value: "REL-102" } });
    expect(screen.getAllByTestId("published-view-item-row")).toHaveLength(1);
    expect(screen.getByText("Verify rollback plan")).toBeTruthy();

    // Combine with state group that yields zero matches
    fireEvent.change(screen.getByTestId("published-view-state-filter"), { target: { value: "backlog" } });
    expect(screen.getByTestId("published-view-empty-filter")).toBeTruthy();

    // Clear filters from empty-filter state
    fireEvent.click(screen.getByTestId("published-view-clear-filters-btn"));
    expect(screen.getAllByTestId("published-view-item-row")).toHaveLength(2);

    // Filter by priority
    fireEvent.change(screen.getByTestId("published-view-priority-filter"), { target: { value: "high" } });
    expect(screen.getAllByTestId("published-view-item-row")).toHaveLength(1);
    fireEvent.click(screen.getByTestId("published-view-reset-filters"));
    expect(screen.getAllByTestId("published-view-item-row")).toHaveLength(2);
  });

  it("clears previously loaded snapshot immediately when loadMore or focus revalidation returns 404", async () => {
    let revoked = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (revoked) {
          return jsonResponse({ detail: "Not found" }, 404);
        }
        if (url.endsWith("/view/meta/")) return jsonResponse(DEFAULT_META);
        return jsonResponse({
          next_cursor: "cursor-next",
          next_page_results: true,
          total_results: 4,
          results: PAGE_1_ITEMS,
        });
      })
    );

    render(<PublishedViewRoot anchor="anchor-revoke" />);

    await waitFor(() => {
      expect(screen.getByText("Verify rollback plan")).toBeTruthy();
    });

    // Admin revokes publication before guest clicks Load more
    revoked = true;
    fireEvent.click(screen.getByTestId("published-view-load-more"));

    await waitFor(() => {
      expect(screen.getByTestId("published-view-not-found")).toBeTruthy();
    });

    expect(screen.queryByText("Verify rollback plan")).toBeNull();
    expect(screen.queryByTestId("published-view-title")).toBeNull();
  });

  it("clears snapshot immediately on focus revalidation 404 and when switching anchors", async () => {
    let anchor1Revoked = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/anchor/anchor-1/")) {
          if (anchor1Revoked) return jsonResponse({ detail: "Not found" }, 404);
          if (url.endsWith("/view/meta/")) return jsonResponse(DEFAULT_META);
          return jsonResponse({
            next_cursor: null,
            next_page_results: false,
            total_results: 2,
            results: PAGE_1_ITEMS,
          });
        }
        if (url.includes("/anchor/anchor-2/")) {
          return jsonResponse({ detail: "Not found" }, 404);
        }
        throw new Error(`Unexpected URL: ${url}`);
      })
    );

    const { rerender } = render(<PublishedViewRoot anchor="anchor-1" />);

    await waitFor(() => {
      expect(screen.getByText("Q4 Release Snapshot")).toBeTruthy();
    });

    // Focus revalidation detects revocation
    anchor1Revoked = true;
    fireEvent(window, new Event("focus"));

    await waitFor(() => {
      expect(screen.getByTestId("published-view-not-found")).toBeTruthy();
    });
    expect(screen.queryByText("Q4 Release Snapshot")).toBeNull();

    // Switching to another invalid anchor keeps clean 404 state without stale data
    rerender(<PublishedViewRoot anchor="anchor-2" />);
    await waitFor(() => {
      expect(screen.getByTestId("published-view-not-found")).toBeTruthy();
    });
    expect(screen.queryByText("Q4 Release Snapshot")).toBeNull();
  });

  it("renders empty snapshot state for 0 items and supports retry on server errors", async () => {
    let failInitial = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (failInitial) {
          return jsonResponse({ detail: "Upstream error" }, 503);
        }
        if (url.endsWith("/view/meta/")) return jsonResponse(DEFAULT_META);
        return jsonResponse({
          next_cursor: null,
          next_page_results: false,
          total_results: 0,
          results: [],
        });
      })
    );

    render(<PublishedViewRoot anchor="anchor-empty" />);

    await waitFor(() => {
      expect(screen.getByTestId("published-view-error")).toBeTruthy();
    });

    failInitial = false;
    fireEvent.click(screen.getByTestId("published-view-retry-btn"));

    await waitFor(() => {
      expect(screen.getByTestId("published-view-empty-snapshot")).toBeTruthy();
    });
  });

  it("renders Chinese UI strings when browser navigator.language is zh-CN", async () => {
    const originalLanguage = navigator.language;
    const originalLanguages = navigator.languages;
    Object.defineProperty(navigator, "language", { value: "zh-CN", configurable: true });
    Object.defineProperty(navigator, "languages", { value: ["zh-CN"], configurable: true });

    try {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
          const url = String(input);
          if (url.endsWith("/view/meta/")) return jsonResponse(DEFAULT_META);
          return jsonResponse({
            next_cursor: "c2",
            next_page_results: true,
            total_results: 3,
            results: PAGE_1_ITEMS,
          });
        })
      );

      render(<PublishedViewRoot anchor="anchor-zh" />);

      await waitFor(() => {
        expect(screen.getByTestId("published-view-readonly-badge").textContent).toContain("只读快照");
      });

      expect(screen.getByTestId("published-view-redacted-banner").textContent).toContain("部分内部筛选条件已隐去");
      expect(screen.getByTestId("published-view-load-more").textContent).toContain("加载更多");
    } finally {
      Object.defineProperty(navigator, "language", { value: originalLanguage, configurable: true });
      Object.defineProperty(navigator, "languages", { value: originalLanguages, configurable: true });
    }
  });

  it("keeps Load more visible when local filter matches 0 loaded items and next_page_results is true", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/view/meta/")) return jsonResponse(DEFAULT_META);
        if (url.endsWith("/view/issues/?per_page=50")) {
          return jsonResponse({
            next_cursor: "cursor-page-2",
            next_page_results: true,
            total_results: 3,
            results: PAGE_1_ITEMS,
          });
        }
        if (url.endsWith("/view/issues/?per_page=50&cursor=cursor-page-2")) {
          return jsonResponse({
            next_cursor: null,
            next_page_results: false,
            total_results: 3,
            results: [
              {
                id: "uuid-secret-3",
                name: "Hotfix on page 2",
                sequence_id: 103,
                priority: "low",
                state_group: "backlog",
                start_date: null,
                target_date: null,
              },
            ],
          });
        }
        throw new Error(`Unexpected URL: ${url}`);
      })
    );

    render(<PublishedViewRoot anchor="anchor-empty-filter-more" />);

    await waitFor(() => {
      expect(screen.getAllByTestId("published-view-item-row")).toHaveLength(2);
    });

    // Apply a filter that matches 0 items on page 1, while page 2 exists
    fireEvent.change(screen.getByTestId("published-view-state-filter"), { target: { value: "backlog" } });

    expect(screen.getByTestId("published-view-empty-filter")).toBeTruthy();
    const loadMoreBtn = screen.getByTestId("published-view-load-more");
    expect(loadMoreBtn).toBeTruthy();

    // Clicking Load more fetches page 2 and reveals the matching item
    fireEvent.click(loadMoreBtn);

    await waitFor(() => {
      expect(screen.getByText("Hotfix on page 2")).toBeTruthy();
    });
    expect(screen.queryByTestId("published-view-empty-filter")).toBeNull();
    expect(screen.getAllByTestId("published-view-item-row")).toHaveLength(1);
    expect(screen.queryByTestId("published-view-load-more")).toBeNull();
  });

  it("refreshes and replaces loaded snapshot pages on focus and visibilitychange to drop archived/moved items", async () => {
    let backendRemovedItem = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/view/meta/")) return jsonResponse(DEFAULT_META);
        if (url.endsWith("/view/issues/?per_page=50")) {
          return jsonResponse({
            next_cursor: "cursor-page-2",
            next_page_results: true,
            total_results: backendRemovedItem ? 2 : 3,
            results: backendRemovedItem ? [PAGE_1_ITEMS[0]] : PAGE_1_ITEMS,
          });
        }
        if (url.endsWith("/view/issues/?per_page=50&cursor=cursor-page-2")) {
          return jsonResponse({
            next_cursor: null,
            next_page_results: false,
            total_results: backendRemovedItem ? 2 : 3,
            results: [
              {
                id: "uuid-secret-3",
                name: "Page 2 remaining item",
                sequence_id: 103,
                priority: "medium",
                state_group: "unstarted",
                start_date: null,
                target_date: null,
              },
            ],
          });
        }
        throw new Error(`Unexpected URL: ${url}`);
      })
    );

    render(<PublishedViewRoot anchor="anchor-revalidate-replace" />);

    await waitFor(() => {
      expect(screen.getByText("Verify rollback plan")).toBeTruthy();
    });

    // Load page 2 so two pages are active
    fireEvent.click(screen.getByTestId("published-view-load-more"));
    await waitFor(() => {
      expect(screen.getByText("Page 2 remaining item")).toBeTruthy();
    });
    expect(screen.getAllByTestId("published-view-item-row")).toHaveLength(3);

    // Backend archives/moves "Verify rollback plan"; trigger visibilitychange to visible
    backendRemovedItem = true;
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    fireEvent(document, new Event("visibilitychange"));

    await waitFor(() => {
      expect(screen.queryByText("Verify rollback plan")).toBeNull();
    });
    expect(screen.getByText("Release <script>alert(1)</script> checklist")).toBeTruthy();
    expect(screen.getByText("Page 2 remaining item")).toBeTruthy();
    expect(screen.getAllByTestId("published-view-item-row")).toHaveLength(2);
  });

  it("discards stale late loadMore responses when visibilitychange revalidation completes first and continues with fresh cursor", async () => {
    let revalidated = false;
    let resolveSlowLoadMore!: (res: Response) => void;
    const slowLoadMorePromise = new Promise<Response>((resolve) => {
      resolveSlowLoadMore = resolve;
    });

    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, _init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/view/meta/")) {
          return Promise.resolve(jsonResponse(DEFAULT_META));
        }
        if (url.endsWith("/view/issues/?per_page=50")) {
          return Promise.resolve(
            jsonResponse({
              next_cursor: revalidated ? "cursor-fresh-2" : "cursor-stale-2",
              next_page_results: true,
              total_results: revalidated ? 2 : 3,
              results: revalidated ? [PAGE_1_ITEMS[0]] : PAGE_1_ITEMS,
            })
          );
        }
        if (url.endsWith("/view/issues/?per_page=50&cursor=cursor-stale-2")) {
          return slowLoadMorePromise;
        }
        if (url.endsWith("/view/issues/?per_page=50&cursor=cursor-fresh-2")) {
          return Promise.resolve(
            jsonResponse({
              next_cursor: null,
              next_page_results: false,
              total_results: 2,
              results: [
                {
                  id: "uuid-secret-fresh-2",
                  name: "Fresh page 2 item",
                  sequence_id: 202,
                  priority: "low",
                  state_group: "unstarted",
                  start_date: null,
                  target_date: null,
                },
              ],
            })
          );
        }
        return Promise.reject(new Error(`Unexpected URL: ${url}`));
      })
    );

    render(<PublishedViewRoot anchor="anchor-race-revalidate" />);

    await waitFor(() => {
      expect(screen.getByText("Verify rollback plan")).toBeTruthy();
    });

    // 1. Trigger slow loadMore with stale cursor
    fireEvent.click(screen.getByTestId("published-view-load-more"));

    // 2. Before slow loadMore resolves, backend archives item and visibilitychange triggers revalidation
    revalidated = true;
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    fireEvent(document, new Event("visibilitychange"));

    await waitFor(() => {
      expect(screen.queryByText("Verify rollback plan")).toBeNull();
    });

    // 3. Stale slow loadMore finally resolves with an archived item; must be discarded
    resolveSlowLoadMore(
      jsonResponse({
        next_cursor: null,
        next_page_results: false,
        total_results: 3,
        results: [
          {
            id: "uuid-archived-stale",
            name: "Archived stale item from old cursor",
            sequence_id: 999,
            priority: "urgent",
            state_group: "started",
            start_date: null,
            target_date: null,
          },
        ],
      })
    );

    await Promise.resolve();
    await Promise.resolve();

    expect(screen.queryByText("Archived stale item from old cursor")).toBeNull();
    expect(screen.getAllByTestId("published-view-item-row")).toHaveLength(1);

    // 4. Load more button is unlocked and uses the fresh cursor from revalidation
    const loadMoreBtn = screen.getByTestId("published-view-load-more") as HTMLButtonElement;
    expect(loadMoreBtn.disabled).toBe(false);
    fireEvent.click(loadMoreBtn);

    await waitFor(() => {
      expect(screen.getByText("Fresh page 2 item")).toBeTruthy();
    });
    expect(screen.queryByText("Archived stale item from old cursor")).toBeNull();
    expect(screen.getAllByTestId("published-view-item-row")).toHaveLength(2);
  });

  it("remains on 404 state when a slow loadMore resolves 200 after revalidation returned 404", async () => {
    let revoked = false;
    let resolveSlowLoadMore!: (res: Response) => void;
    const slowLoadMorePromise = new Promise<Response>((resolve) => {
      resolveSlowLoadMore = resolve;
    });

    vi.stubGlobal(
      "fetch",
      vi.fn((input: RequestInfo | URL, _init?: RequestInit) => {
        const url = String(input);
        if (revoked) {
          return Promise.resolve(jsonResponse({ detail: "Not found" }, 404));
        }
        if (url.endsWith("/view/meta/")) {
          return Promise.resolve(jsonResponse(DEFAULT_META));
        }
        if (url.endsWith("/view/issues/?per_page=50")) {
          return Promise.resolve(
            jsonResponse({
              next_cursor: "cursor-slow-2",
              next_page_results: true,
              total_results: 3,
              results: PAGE_1_ITEMS,
            })
          );
        }
        if (url.endsWith("/view/issues/?per_page=50&cursor=cursor-slow-2")) {
          return slowLoadMorePromise;
        }
        return Promise.reject(new Error(`Unexpected URL: ${url}`));
      })
    );

    render(<PublishedViewRoot anchor="anchor-race-404" />);

    await waitFor(() => {
      expect(screen.getByText("Q4 Release Snapshot")).toBeTruthy();
    });

    // 1. Trigger slow loadMore
    fireEvent.click(screen.getByTestId("published-view-load-more"));

    // 2. Publication is revoked and revalidation returns 404
    revoked = true;
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    fireEvent(document, new Event("visibilitychange"));

    await waitFor(() => {
      expect(screen.getByTestId("published-view-not-found")).toBeTruthy();
    });

    // 3. Old slow loadMore resolves 200; must NOT resurrect the revoked view
    resolveSlowLoadMore(
      jsonResponse({
        next_cursor: null,
        next_page_results: false,
        total_results: 3,
        results: [
          {
            id: "uuid-resurrect-attempt",
            name: "Should never resurrect",
            sequence_id: 303,
            priority: "high",
            state_group: "started",
            start_date: null,
            target_date: null,
          },
        ],
      })
    );

    await Promise.resolve();
    await Promise.resolve();

    expect(screen.getByTestId("published-view-not-found")).toBeTruthy();
    expect(screen.queryByText("Should never resurrect")).toBeNull();
    expect(screen.queryByTestId("published-view-title")).toBeNull();
  });

  it("prioritizes in-flight revalidation over loadMore, keeps button disabled, and paginates with fresh cursor after completion", async () => {
    let metaCallCount = 0;
    let revalidateSignal: AbortSignal | undefined;
    let resolveRevalidateMeta!: (res: Response) => void;
    const pendingRevalidateMeta = new Promise<Response>((resolve) => {
      resolveRevalidateMeta = resolve;
    });

    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/view/meta/")) {
        metaCallCount += 1;
        if (metaCallCount === 1) {
          return Promise.resolve(jsonResponse(DEFAULT_META));
        }
        revalidateSignal = init?.signal ?? undefined;
        return pendingRevalidateMeta;
      }
      if (url.endsWith("/view/issues/?per_page=50")) {
        return Promise.resolve(
          jsonResponse({
            next_cursor: metaCallCount >= 2 ? "cursor-fresh-2" : "cursor-old-2",
            next_page_results: true,
            total_results: metaCallCount >= 2 ? 2 : 3,
            results: metaCallCount >= 2 ? [PAGE_1_ITEMS[0]] : PAGE_1_ITEMS,
          })
        );
      }
      if (url.endsWith("/view/issues/?per_page=50&cursor=cursor-fresh-2")) {
        return Promise.resolve(
          jsonResponse({
            next_cursor: null,
            next_page_results: false,
            total_results: 2,
            results: [
              {
                id: "uuid-fresh-page-2",
                name: "New page 2 after revalidation",
                sequence_id: 404,
                priority: "medium",
                state_group: "started",
                start_date: null,
                target_date: null,
              },
            ],
          })
        );
      }
      return Promise.reject(new Error(`Unexpected URL: ${url}`));
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<PublishedViewRoot anchor="anchor-reverse-race" />);

    await waitFor(() => {
      expect(screen.getByText("Verify rollback plan")).toBeTruthy();
    });

    // 1. Trigger revalidation and hold it in flight
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    fireEvent(document, new Event("visibilitychange"));

    await waitFor(() => {
      expect(metaCallCount).toBe(2);
    });

    // Load more button must be disabled while revalidation is in flight
    const loadMoreDuringRevalidate = screen.getByTestId("published-view-load-more") as HTMLButtonElement;
    expect(loadMoreDuringRevalidate.disabled).toBe(true);

    // Even attempting to fire click cannot abort revalidation or request cursor-old-2
    fireEvent.click(loadMoreDuringRevalidate);
    expect(revalidateSignal?.aborted).toBe(false);
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("cursor=cursor-old-2"))).toBe(false);

    // 2. Complete revalidation (drops archived item and rotates cursor to cursor-fresh-2)
    resolveRevalidateMeta(jsonResponse(DEFAULT_META));

    await waitFor(() => {
      expect(screen.queryByText("Verify rollback plan")).toBeNull();
    });

    // 3. Load more unlocks and uses cursor-fresh-2
    const loadMoreAfterRevalidate = screen.getByTestId("published-view-load-more") as HTMLButtonElement;
    await waitFor(() => {
      expect(loadMoreAfterRevalidate.disabled).toBe(false);
    });
    fireEvent.click(loadMoreAfterRevalidate);

    await waitFor(() => {
      expect(screen.getByText("New page 2 after revalidation")).toBeTruthy();
    });
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("cursor=cursor-fresh-2"))).toBe(true);
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes("cursor=cursor-old-2"))).toBe(false);
    expect(screen.getAllByTestId("published-view-item-row")).toHaveLength(2);
  });
});
