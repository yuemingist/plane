/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { IPublishedViewItem, IPublishedViewMeta } from "@/services/published-view.service";
import {
  DEFAULT_PUBLISHED_VIEW_PER_PAGE,
  PublishedViewHttpError,
  fetchPublishedViewIssues,
  fetchPublishedViewMeta,
  isValidPublishedViewAnchor,
} from "@/services/published-view.service";
import type { IPublishedViewLocalFilters } from "./filters";
import { DEFAULT_PUBLISHED_VIEW_LOCAL_FILTERS, filterPublishedViewItems } from "./filters";
import { usePublishedViewStrings } from "./locales";
import { PublishedViewHeader } from "./published-view-header";
import { PublishedViewList } from "./published-view-list";
import { PublishedViewError, PublishedViewLoadingSkeleton, PublishedViewNotFound } from "./published-view-states";
import { PublishedViewToolbar } from "./published-view-toolbar";

type ViewStatus = "loading" | "ready" | "not_found" | "error";

interface SnapshotState {
  anchor: string | undefined;
  status: ViewStatus;
  meta: IPublishedViewMeta | null;
  items: IPublishedViewItem[];
  nextCursor: string | null;
  hasNextPage: boolean;
  totalResults: number | null;
  pagesLoaded: number;
  isLoadingMore: boolean;
  loadMoreError: string | null;
}

function createEmptySnapshotState(anchor: string | undefined, status: ViewStatus = "loading"): SnapshotState {
  return {
    anchor,
    status,
    meta: null,
    items: [],
    nextCursor: null,
    hasNextPage: false,
    totalResults: null,
    pagesLoaded: 0,
    isLoadingMore: false,
    loadMoreError: null,
  };
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function isNotFoundError(error: unknown): boolean {
  return error instanceof PublishedViewHttpError && error.status === 404;
}

function mergeUniqueItems(existing: IPublishedViewItem[], incoming: IPublishedViewItem[]): IPublishedViewItem[] {
  if (existing.length === 0) return incoming;
  const seenIds = new Set(existing.map((item) => item.id));
  const merged = [...existing];
  for (const item of incoming) {
    if (!seenIds.has(item.id)) {
      seenIds.add(item.id);
      merged.push(item);
    }
  }
  return merged;
}

interface RefreshedPagesResult {
  items: IPublishedViewItem[];
  nextCursor: string | null;
  hasNextPage: boolean;
  totalResults: number | null;
  pagesLoaded: number;
}

async function fetchSnapshotPages(
  anchor: string,
  targetPages: number,
  signal: AbortSignal,
  shouldAbort: () => boolean
): Promise<RefreshedPagesResult | null> {
  const step = async (
    pageIndex: number,
    cursor: string | null,
    accItems: IPublishedViewItem[],
    accTotalResults: number | null
  ): Promise<RefreshedPagesResult | null> => {
    const page = await fetchPublishedViewIssues(anchor, {
      perPage: DEFAULT_PUBLISHED_VIEW_PER_PAGE,
      cursor,
      signal,
    });
    if (signal.aborted || shouldAbort()) {
      return null;
    }

    const items = mergeUniqueItems(accItems, page.results);
    const nextCursor = page.next_cursor;
    const hasNextPage = page.next_page_results && Boolean(page.next_cursor);
    const totalResults = page.total_results ?? accTotalResults;
    const pagesLoaded = pageIndex + 1;

    if (pagesLoaded >= targetPages || !hasNextPage || !nextCursor) {
      return { items, nextCursor, hasNextPage, totalResults, pagesLoaded };
    }

    return step(pagesLoaded, nextCursor, items, totalResults);
  };

  return step(0, null, [], null);
}

export function PublishedViewRoot({ anchor }: { anchor: string | undefined }) {
  const { strings } = usePublishedViewStrings();
  const [snapshot, setSnapshot] = useState<SnapshotState>(() => createEmptySnapshotState(anchor, "loading"));
  const [filters, setFilters] = useState<IPublishedViewLocalFilters>(DEFAULT_PUBLISHED_VIEW_LOCAL_FILTERS);

  const requestEpochRef = useRef(0);
  const revalidateSeqRef = useRef(0);
  const activeAbortRef = useRef<AbortController | null>(null);
  const revalidateAbortRef = useRef<AbortController | null>(null);
  const pagesLoadedRef = useRef(0);
  pagesLoadedRef.current = snapshot.pagesLoaded;

  const clearToNotFound = useCallback((targetAnchor: string | undefined) => {
    setSnapshot(createEmptySnapshotState(targetAnchor, "not_found"));
  }, []);

  const loadSnapshot = useCallback(
    async (targetAnchor: string | undefined) => {
      activeAbortRef.current?.abort();
      revalidateAbortRef.current?.abort();

      requestEpochRef.current += 1;
      const epoch = requestEpochRef.current;

      if (!isValidPublishedViewAnchor(targetAnchor)) {
        setSnapshot(createEmptySnapshotState(targetAnchor, "not_found"));
        return;
      }

      const controller = new AbortController();
      activeAbortRef.current = controller;
      setSnapshot(createEmptySnapshotState(targetAnchor, "loading"));
      setFilters(DEFAULT_PUBLISHED_VIEW_LOCAL_FILTERS);

      try {
        const [meta, firstPage] = await Promise.all([
          fetchPublishedViewMeta(targetAnchor, controller.signal),
          fetchPublishedViewIssues(targetAnchor, {
            perPage: DEFAULT_PUBLISHED_VIEW_PER_PAGE,
            signal: controller.signal,
          }),
        ]);

        if (controller.signal.aborted || requestEpochRef.current !== epoch) return;

        setSnapshot({
          anchor: targetAnchor,
          status: "ready",
          meta,
          items: firstPage.results,
          nextCursor: firstPage.next_cursor,
          hasNextPage: firstPage.next_page_results && Boolean(firstPage.next_cursor),
          totalResults: firstPage.total_results,
          pagesLoaded: 1,
          isLoadingMore: false,
          loadMoreError: null,
        });
      } catch (error) {
        if (controller.signal.aborted || isAbortError(error) || requestEpochRef.current !== epoch) return;

        if (isNotFoundError(error)) {
          clearToNotFound(targetAnchor);
          return;
        }

        setSnapshot(createEmptySnapshotState(targetAnchor, "error"));
      }
    },
    [clearToNotFound]
  );

  useEffect(() => {
    void loadSnapshot(anchor);
    return () => {
      activeAbortRef.current?.abort();
      revalidateAbortRef.current?.abort();
    };
  }, [anchor, loadSnapshot]);

  // Revalidate meta + loaded snapshot pages on focus / visibility / bfcache restore
  // so revoked views clear immediately and moved/archived/deleted items disappear
  useEffect(() => {
    if (!isValidPublishedViewAnchor(anchor) || snapshot.status !== "ready") return;

    const revalidatePublication = async () => {
      revalidateAbortRef.current?.abort();
      const controller = new AbortController();
      revalidateAbortRef.current = controller;
      const epoch = requestEpochRef.current;
      revalidateSeqRef.current += 1;
      const revalidateSeq = revalidateSeqRef.current;
      const targetPages = Math.max(1, pagesLoadedRef.current);

      try {
        const freshMeta = await fetchPublishedViewMeta(anchor, controller.signal);
        if (
          controller.signal.aborted ||
          requestEpochRef.current !== epoch ||
          revalidateSeqRef.current !== revalidateSeq
        ) {
          return;
        }

        const refreshed = await fetchSnapshotPages(
          anchor,
          targetPages,
          controller.signal,
          () => requestEpochRef.current !== epoch || revalidateSeqRef.current !== revalidateSeq
        );
        if (!refreshed) return;

        setSnapshot((prev) =>
          prev.anchor === anchor && prev.status === "ready"
            ? {
                ...prev,
                meta: freshMeta,
                items: refreshed.items,
                nextCursor: refreshed.nextCursor,
                hasNextPage: refreshed.hasNextPage,
                totalResults: refreshed.totalResults,
                pagesLoaded: refreshed.pagesLoaded,
                loadMoreError: null,
              }
            : prev
        );
      } catch (error) {
        if (
          controller.signal.aborted ||
          isAbortError(error) ||
          requestEpochRef.current !== epoch ||
          revalidateSeqRef.current !== revalidateSeq
        ) {
          return;
        }
        if (isNotFoundError(error)) {
          clearToNotFound(anchor);
        }
      }
    };

    const handleFocus = () => {
      void revalidatePublication();
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void revalidatePublication();
      }
    };

    const handlePageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        void loadSnapshot(anchor);
      }
    };

    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pageshow", handlePageShow);

    return () => {
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pageshow", handlePageShow);
    };
  }, [anchor, snapshot.status, clearToNotFound, loadSnapshot]);

  const handleLoadMore = useCallback(async () => {
    if (
      !isValidPublishedViewAnchor(anchor) ||
      snapshot.anchor !== anchor ||
      snapshot.status !== "ready" ||
      !snapshot.hasNextPage ||
      !snapshot.nextCursor ||
      snapshot.isLoadingMore
    ) {
      return;
    }

    revalidateAbortRef.current?.abort();
    revalidateSeqRef.current += 1;
    const epoch = requestEpochRef.current;
    const cursor = snapshot.nextCursor;
    const controller = new AbortController();
    activeAbortRef.current = controller;

    setSnapshot((prev) => ({ ...prev, isLoadingMore: true, loadMoreError: null }));

    try {
      const nextPage = await fetchPublishedViewIssues(anchor, {
        perPage: DEFAULT_PUBLISHED_VIEW_PER_PAGE,
        cursor,
        signal: controller.signal,
      });

      if (controller.signal.aborted || requestEpochRef.current !== epoch) return;

      setSnapshot((prev) => {
        if (prev.anchor !== anchor || prev.status !== "ready") return prev;
        return {
          ...prev,
          items: mergeUniqueItems(prev.items, nextPage.results),
          nextCursor: nextPage.next_cursor,
          hasNextPage: nextPage.next_page_results && Boolean(nextPage.next_cursor),
          totalResults: nextPage.total_results ?? prev.totalResults,
          pagesLoaded: prev.pagesLoaded + 1,
          isLoadingMore: false,
          loadMoreError: null,
        };
      });
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error) || requestEpochRef.current !== epoch) return;

      if (isNotFoundError(error)) {
        clearToNotFound(anchor);
        return;
      }

      setSnapshot((prev) =>
        prev.anchor === anchor && prev.status === "ready"
          ? { ...prev, isLoadingMore: false, loadMoreError: strings.loadMoreError }
          : prev
      );
    }
  }, [
    anchor,
    snapshot.anchor,
    snapshot.status,
    snapshot.hasNextPage,
    snapshot.nextCursor,
    snapshot.isLoadingMore,
    clearToNotFound,
    strings.loadMoreError,
  ]);

  const filteredItems = useMemo(() => {
    if (!snapshot.meta) return [];
    return filterPublishedViewItems(snapshot.items, snapshot.meta.project_identifier, filters);
  }, [snapshot.items, snapshot.meta, filters]);

  const handleResetFilters = useCallback(() => {
    setFilters(DEFAULT_PUBLISHED_VIEW_LOCAL_FILTERS);
  }, []);

  if (snapshot.anchor !== anchor || snapshot.status === "loading") {
    return <PublishedViewLoadingSkeleton />;
  }

  if (snapshot.status === "not_found") {
    return <PublishedViewNotFound strings={strings} />;
  }

  if (snapshot.status === "error" || !snapshot.meta) {
    return <PublishedViewError strings={strings} onRetry={() => void loadSnapshot(anchor)} />;
  }

  return (
    <div className="min-h-screen w-full overflow-x-hidden bg-surface-1 text-primary">
      <PublishedViewHeader meta={snapshot.meta} strings={strings} />
      <main className="mx-auto w-full max-w-6xl space-y-4 px-4 py-5 sm:px-6">
        <PublishedViewToolbar
          meta={snapshot.meta}
          filters={filters}
          loadedCount={snapshot.items.length}
          filteredCount={filteredItems.length}
          hasNextPage={snapshot.hasNextPage}
          onFiltersChange={setFilters}
          onResetFilters={handleResetFilters}
          strings={strings}
        />
        <PublishedViewList
          meta={snapshot.meta}
          allItemsCount={snapshot.items.length}
          items={filteredItems}
          hasNextPage={snapshot.hasNextPage}
          totalResults={snapshot.totalResults}
          isLoadingMore={snapshot.isLoadingMore}
          loadMoreError={snapshot.loadMoreError}
          onLoadMore={() => void handleLoadMore()}
          onClearFilters={handleResetFilters}
          strings={strings}
        />
      </main>
    </div>
  );
}
