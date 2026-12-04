/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { observer } from "mobx-react";
import Link from "next/link";
import useSWR, { useSWRConfig } from "swr";
import { EditOutline, ReadOnlyOutline, SearchOutline } from "@makeplane/propel/icons";
import { Avatar } from "@makeplane/propel/components/avatar";
import { Badge } from "@makeplane/propel/components/badge";
import { Button } from "@makeplane/propel/components/button";
import { Tab, Tabs, TabsList } from "@makeplane/propel/components/tabs";
import { EmptyStateDetailed } from "@plane/blocks/empty-state";
import type { LabelOption } from "@plane/blocks/property-select";
import { LabelPill, LabelSelect } from "@plane/blocks/property-select";
import { setToast } from "@plane/blocks/toast";
import { EUserPermissions, EUserPermissionsLevel } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import type {
  TPaginatedResponse,
  TWikiCollectionProjection,
  TWikiCursorPage,
  TWikiPageLabel,
  TWikiPageListItem,
  TWikiPageView,
} from "@plane/types";
import { getFileURL, renderFormattedDate } from "@plane/utils";
import { useProject } from "@/hooks/store/use-project";
import { useUserPermissions } from "@/hooks/store/user";
import {
  extractWikiApiError,
  isWikiAclPendingError,
  isWikiCursorResetError,
  workspaceWikiService,
} from "@/services/wiki/workspace-wiki.service";
import { WikiExportModal } from "./wiki-export-modal";
import { WikiLabelsModal } from "./wiki-labels-modal";

type Props = {
  workspaceSlug: string;
};

const MAX_ACL_PENDING_RETRIES = 2;
const MAX_LABEL_FILTERS = 20;

const WIKI_TABS: Array<{ key: TWikiPageView; i18nKey: string }> = [
  { key: "all", i18nKey: "wiki_workspace.tabs.all" },
  { key: "shared", i18nKey: "wiki_workspace.tabs.shared" },
  { key: "private", i18nKey: "wiki_workspace.tabs.private" },
  { key: "archived", i18nKey: "wiki_workspace.tabs.archived" },
];

function mergeUniqueById<T extends { id: string }>(base: T[], extra: T[]): T[] {
  if (extra.length === 0) return base;
  const seen = new Set(base.map((item) => item.id));
  return [...base, ...extra.filter((item) => !seen.has(item.id))];
}

function useBoundedAclRetry(onRetry: () => void) {
  const [pending, setPending] = useState<{ active: boolean; exhausted: boolean } | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const countRef = useRef(0);
  const tokenRef = useRef(0);
  const onRetryRef = useRef(onRetry);
  onRetryRef.current = onRetry;

  const cancel = useCallback((clearPending = true) => {
    tokenRef.current += 1;
    clearTimeout(timerRef.current);
    timerRef.current = undefined;
    if (clearPending) {
      countRef.current = 0;
      setPending(null);
    }
  }, []);

  const schedule = useCallback((retryAfterMs?: number) => {
    clearTimeout(timerRef.current);
    timerRef.current = undefined;
    if (countRef.current >= MAX_ACL_PENDING_RETRIES) {
      setPending({ active: true, exhausted: true });
      return;
    }
    const attempt = countRef.current;
    countRef.current += 1;
    const delay = retryAfterMs !== undefined ? retryAfterMs : 400 * (attempt + 1);
    const token = tokenRef.current;
    setPending({ active: true, exhausted: false });
    timerRef.current = setTimeout(() => {
      timerRef.current = undefined;
      if (token !== tokenRef.current) return;
      onRetryRef.current();
    }, delay);
  }, []);

  useEffect(() => () => cancel(false), [cancel]);

  return { pending, cancel, schedule };
}

export const WorkspaceWikiView = observer(function WorkspaceWikiView({ workspaceSlug }: Props) {
  const { t } = useTranslation();
  const { mutate: globalMutate } = useSWRConfig();
  const { getPartialProjectById, workspaceProjectIds } = useProject();
  const { allowPermissions } = useUserPermissions();
  const isWorkspaceAdmin = allowPermissions([EUserPermissions.ADMIN], EUserPermissionsLevel.WORKSPACE, workspaceSlug);

  const [view, setView] = useState<TWikiPageView>("all");
  const [selectedProjectId, setSelectedProjectId] = useState<string>("");
  const [selectedCollectionId, setSelectedCollectionId] = useState<string>("");
  const [selectedLabelIds, setSelectedLabelIds] = useState<string[]>([]);
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");

  const [extraPages, setExtraPages] = useState<TWikiPageListItem[]>([]);
  const [extraCursor, setExtraCursor] = useState<string | null | undefined>(undefined);
  const [loadingMore, setLoadingMore] = useState(false);
  const [tailError, setTailError] = useState<string | null>(null);
  const [hideStaleResults, setHideStaleResults] = useState(false);

  const [extraCollections, setExtraCollections] = useState<TWikiCollectionProjection[]>([]);
  const [collectionsExtraCursor, setCollectionsExtraCursor] = useState<string | null | undefined>(undefined);
  const [loadingMoreCollections, setLoadingMoreCollections] = useState(false);
  const [collectionsTailError, setCollectionsTailError] = useState<string | null>(null);
  const [collectionsHideStale, setCollectionsHideStale] = useState(false);

  const [extraLabels, setExtraLabels] = useState<TWikiPageLabel[]>([]);
  const [labelsExtraCursor, setLabelsExtraCursor] = useState<string | null | undefined>(undefined);
  const [loadingMoreLabels, setLoadingMoreLabels] = useState(false);
  const [labelsTailError, setLabelsTailError] = useState<string | null>(null);
  const [labelsHideStale, setLabelsHideStale] = useState(false);

  const [isLabelsModalOpen, setIsLabelsModalOpen] = useState(false);
  const [selectedPageIds, setSelectedPageIds] = useState<string[]>([]);
  const [exportTargetIds, setExportTargetIds] = useState<string[] | null>(null);

  const unmountedRef = useRef(false);
  const prevWorkspaceSlugRef = useRef(workspaceSlug);
  const activeWorkspaceRef = useRef(workspaceSlug);
  activeWorkspaceRef.current = workspaceSlug;

  const activeCollectionScopeRef = useRef(`${workspaceSlug}\0${selectedProjectId}`);
  activeCollectionScopeRef.current = `${workspaceSlug}\0${selectedProjectId}`;

  const pagesGenRef = useRef(0);
  const pagesTailAbortRef = useRef<AbortController | null>(null);
  const pagesAclPausedRef = useRef(false);
  const programmaticFilterResetRef = useRef(false);
  const mutatePagesRef = useRef<(() => Promise<unknown>) | null>(null);

  const collectionsGenRef = useRef(0);
  const collectionsTailAbortRef = useRef<AbortController | null>(null);
  const collectionsNeedsRevalidateRef = useRef(false);
  const mutateCollectionsRef = useRef<(() => Promise<unknown>) | null>(null);

  const labelsGenRef = useRef(0);
  const labelsTailAbortRef = useRef<AbortController | null>(null);
  const labelsNeedsRevalidateRef = useRef(false);
  const mutateLabelsRef = useRef<(() => Promise<unknown>) | null>(null);

  const {
    pending: pagesAclPending,
    cancel: cancelPagesAclRetry,
    schedule: schedulePagesAclRetry,
  } = useBoundedAclRetry(() => {
    if (unmountedRef.current) return;
    pagesAclPausedRef.current = false;
    void mutatePagesRef.current?.();
  });
  const {
    pending: collectionsAclPending,
    cancel: cancelCollectionsAclRetry,
    schedule: scheduleCollectionsAclRetry,
  } = useBoundedAclRetry(() => {
    if (!unmountedRef.current) void mutateCollectionsRef.current?.();
  });
  const {
    pending: labelsAclPending,
    cancel: cancelLabelsAclRetry,
    schedule: scheduleLabelsAclRetry,
  } = useBoundedAclRetry(() => {
    if (!unmountedRef.current) void mutateLabelsRef.current?.();
  });

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      pagesTailAbortRef.current?.abort();
      collectionsTailAbortRef.current?.abort();
      labelsTailAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (prevWorkspaceSlugRef.current === workspaceSlug) return;
    prevWorkspaceSlugRef.current = workspaceSlug;
    pagesAclPausedRef.current = false;
    programmaticFilterResetRef.current = false;
    collectionsNeedsRevalidateRef.current = false;
    labelsNeedsRevalidateRef.current = false;
    setCollectionsHideStale(false);
    setLabelsHideStale(false);
    setView("all");
    setSelectedProjectId("");
    setSelectedCollectionId("");
    setSelectedLabelIds([]);
    setSearchInput("");
    setDebouncedQuery("");
    setExportTargetIds(null);
    setIsLabelsModalOpen(false);
  }, [workspaceSlug]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(searchInput.trim().slice(0, 100));
    }, 250);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const listKey = useMemo(
    () => [
      "WORKSPACE_WIKI_PAGES",
      workspaceSlug,
      view,
      selectedProjectId,
      selectedCollectionId,
      debouncedQuery,
      selectedLabelIds.join(","),
    ],
    [workspaceSlug, view, selectedProjectId, selectedCollectionId, debouncedQuery, selectedLabelIds]
  );
  const activeListKeyRef = useRef<unknown[]>(listKey);
  activeListKeyRef.current = listKey;

  const listQuerySignature = useMemo(() => JSON.stringify(listKey), [listKey]);
  const activeQuerySignatureRef = useRef(listQuerySignature);
  activeQuerySignatureRef.current = listQuerySignature;

  const invalidateWorkspaceCatalogs = useCallback(
    (options: { pausePages?: boolean } = {}) => {
      if (options.pausePages) {
        pagesAclPausedRef.current = true;
      }
      collectionsNeedsRevalidateRef.current = true;
      labelsNeedsRevalidateRef.current = true;

      collectionsGenRef.current += 1;
      collectionsTailAbortRef.current?.abort();
      collectionsTailAbortRef.current = null;
      cancelCollectionsAclRetry(true);
      setCollectionsHideStale(true);
      setExtraCollections([]);
      setCollectionsExtraCursor(undefined);
      setLoadingMoreCollections(false);
      setCollectionsTailError(null);

      labelsGenRef.current += 1;
      labelsTailAbortRef.current?.abort();
      labelsTailAbortRef.current = null;
      cancelLabelsAclRetry(true);
      setLabelsHideStale(true);
      setExtraLabels([]);
      setLabelsExtraCursor(undefined);
      setLoadingMoreLabels(false);
      setLabelsTailError(null);

      setIsLabelsModalOpen(false);
      setExportTargetIds(null);
      setSelectedCollectionId((prev) => {
        if (prev !== "") programmaticFilterResetRef.current = true;
        return "";
      });
      setSelectedLabelIds((prev) => {
        if (prev.length > 0) programmaticFilterResetRef.current = true;
        return prev.length === 0 ? prev : [];
      });

      const currentListKeyStr = JSON.stringify(activeListKeyRef.current);
      const ws = activeWorkspaceRef.current;
      void globalMutate(
        (key) => {
          if (!Array.isArray(key) || key[1] !== ws) return false;
          if (key[0] === "WORKSPACE_WIKI_COLLECTIONS" || key[0] === "WORKSPACE_WIKI_LABELS_PAGE") return true;
          if (key[0] === "WORKSPACE_WIKI_PAGES") return JSON.stringify(key) !== currentListKeyStr;
          return false;
        },
        undefined,
        { revalidate: false }
      );
    },
    [cancelCollectionsAclRetry, cancelLabelsAclRetry, globalMutate]
  );

  useEffect(() => {
    if (programmaticFilterResetRef.current) {
      programmaticFilterResetRef.current = false;
      return;
    }
    pagesAclPausedRef.current = false;
    pagesGenRef.current += 1;
    pagesTailAbortRef.current?.abort();
    pagesTailAbortRef.current = null;
    cancelPagesAclRetry(true);
    setHideStaleResults(false);
    setTailError(null);
    setExtraPages([]);
    setExtraCursor(undefined);
    setLoadingMore(false);
    setSelectedPageIds([]);
  }, [listQuerySignature, cancelPagesAclRetry]);

  useEffect(() => {
    collectionsGenRef.current += 1;
    collectionsTailAbortRef.current?.abort();
    collectionsTailAbortRef.current = null;
    cancelCollectionsAclRetry(true);
    setExtraCollections([]);
    setCollectionsExtraCursor(undefined);
    setLoadingMoreCollections(false);
    setCollectionsTailError(null);
  }, [workspaceSlug, selectedProjectId, cancelCollectionsAclRetry]);

  useEffect(() => {
    labelsGenRef.current += 1;
    labelsTailAbortRef.current?.abort();
    labelsTailAbortRef.current = null;
    cancelLabelsAclRetry(true);
    setExtraLabels([]);
    setLabelsExtraCursor(undefined);
    setLoadingMoreLabels(false);
    setLabelsTailError(null);
  }, [workspaceSlug, cancelLabelsAclRetry]);

  const {
    data: labelsPageData,
    error: labelsError,
    isValidating: isLabelsValidating,
    mutate: mutateLabels,
  } = useSWR<TWikiCursorPage<TWikiPageLabel>>(
    workspaceSlug ? ["WORKSPACE_WIKI_LABELS_PAGE", workspaceSlug] : null,
    () => workspaceWikiService.listLabelsPage(workspaceSlug),
    {
      shouldRetryOnError: false,
      isPaused: () => pagesAclPausedRef.current,
      onSuccess: (data) => {
        if (unmountedRef.current) return;
        cancelLabelsAclRetry(true);
        labelsNeedsRevalidateRef.current = false;
        setLabelsHideStale(false);
        labelsGenRef.current += 1;
        labelsTailAbortRef.current?.abort();
        labelsTailAbortRef.current = null;
        setExtraLabels([]);
        setLabelsExtraCursor(undefined);
        setLoadingMoreLabels(false);
        setLabelsTailError(null);
        const visibleIds = new Set((data?.results ?? []).map((item) => item.id));
        setSelectedLabelIds((prev) => prev.filter((id) => visibleIds.has(id)));
      },
      onError: (err) => {
        if (unmountedRef.current) return;
        labelsGenRef.current += 1;
        labelsTailAbortRef.current?.abort();
        labelsTailAbortRef.current = null;
        setLabelsHideStale(true);
        setExtraLabels([]);
        setLabelsExtraCursor(undefined);
        setLoadingMoreLabels(false);
        setSelectedLabelIds([]);
        setIsLabelsModalOpen(false);
        if (isWikiAclPendingError(err)) {
          setLabelsTailError(null);
          scheduleLabelsAclRetry(extractWikiApiError(err).retryAfterMs);
        } else {
          cancelLabelsAclRetry(true);
          setLabelsTailError(
            isWikiCursorResetError(err)
              ? t("wiki.project_tree.tree_changed_conflict")
              : extractWikiApiError(err).message || t("common.something_went_wrong")
          );
        }
      },
    }
  );
  mutateLabelsRef.current = mutateLabels;

  const {
    data: collectionsData,
    error: collectionsError,
    isValidating: isCollectionsValidating,
    mutate: mutateCollections,
  } = useSWR<TWikiCursorPage<TWikiCollectionProjection>>(
    workspaceSlug ? ["WORKSPACE_WIKI_COLLECTIONS", workspaceSlug, selectedProjectId] : null,
    () =>
      workspaceWikiService.listCollections(workspaceSlug, {
        project_id: selectedProjectId || undefined,
      }),
    {
      shouldRetryOnError: false,
      isPaused: () => pagesAclPausedRef.current,
      onSuccess: (data) => {
        if (unmountedRef.current) return;
        cancelCollectionsAclRetry(true);
        collectionsNeedsRevalidateRef.current = false;
        setCollectionsHideStale(false);
        collectionsGenRef.current += 1;
        collectionsTailAbortRef.current?.abort();
        collectionsTailAbortRef.current = null;
        setExtraCollections([]);
        setCollectionsExtraCursor(undefined);
        setLoadingMoreCollections(false);
        setCollectionsTailError(null);
        const visibleIds = new Set((data?.results ?? []).map((item) => item.id));
        setSelectedCollectionId((prev) => (prev && !visibleIds.has(prev) ? "" : prev));
      },
      onError: (err) => {
        if (unmountedRef.current) return;
        collectionsGenRef.current += 1;
        collectionsTailAbortRef.current?.abort();
        collectionsTailAbortRef.current = null;
        setCollectionsHideStale(true);
        setExtraCollections([]);
        setCollectionsExtraCursor(undefined);
        setLoadingMoreCollections(false);
        setSelectedCollectionId("");
        if (isWikiAclPendingError(err)) {
          setCollectionsTailError(null);
          scheduleCollectionsAclRetry(extractWikiApiError(err).retryAfterMs);
        } else {
          cancelCollectionsAclRetry(true);
          setCollectionsTailError(
            isWikiCursorResetError(err)
              ? t("wiki.project_tree.tree_changed_conflict")
              : extractWikiApiError(err).message || t("common.something_went_wrong")
          );
        }
      },
    }
  );
  mutateCollectionsRef.current = mutateCollections;

  const {
    data: firstPage,
    error: listError,
    isLoading: isInitialLoading,
    isValidating: isListValidating,
    mutate: mutatePages,
  } = useSWR<TWikiCursorPage<TWikiPageListItem>>(
    workspaceSlug ? listKey : null,
    () =>
      workspaceWikiService.listPages(workspaceSlug, {
        view,
        project_id: selectedProjectId || undefined,
        collection_id: selectedCollectionId || undefined,
        q: debouncedQuery || undefined,
        label_ids: selectedLabelIds,
      }),
    {
      shouldRetryOnError: false,
      isPaused: () => pagesAclPausedRef.current,
      onSuccess: (data) => {
        if (unmountedRef.current) return;
        pagesAclPausedRef.current = false;
        cancelPagesAclRetry(true);
        setHideStaleResults(false);
        setTailError(null);
        pagesGenRef.current += 1;
        pagesTailAbortRef.current?.abort();
        pagesTailAbortRef.current = null;
        setExtraPages([]);
        setExtraCursor(undefined);
        setLoadingMore(false);
        const visibleIds = new Set((data?.results ?? []).map((item) => item.id));
        setSelectedPageIds((prev) => prev.filter((id) => visibleIds.has(id)));
        setExportTargetIds((prev) => {
          if (!prev) return null;
          const next = prev.filter((id) => visibleIds.has(id));
          return next.length > 0 ? next : null;
        });
        if (collectionsNeedsRevalidateRef.current) {
          collectionsNeedsRevalidateRef.current = false;
          void mutateCollections(undefined, { revalidate: true });
        }
        if (labelsNeedsRevalidateRef.current) {
          labelsNeedsRevalidateRef.current = false;
          void mutateLabels(undefined, { revalidate: true });
        }
      },
      onError: (err) => {
        if (unmountedRef.current) return;
        pagesGenRef.current += 1;
        pagesTailAbortRef.current?.abort();
        pagesTailAbortRef.current = null;
        setHideStaleResults(true);
        setTailError(null);
        setExtraPages([]);
        setExtraCursor(undefined);
        setLoadingMore(false);
        setSelectedPageIds([]);
        const aclPending = isWikiAclPendingError(err);
        invalidateWorkspaceCatalogs({ pausePages: aclPending });
        if (aclPending) {
          schedulePagesAclRetry(extractWikiApiError(err).retryAfterMs);
        } else {
          pagesAclPausedRef.current = false;
          cancelPagesAclRetry(true);
        }
      },
    }
  );
  mutatePagesRef.current = mutatePages;

  const isResultsHidden = Boolean(listError || pagesAclPending?.active || hideStaleResults);
  const isCollectionsHidden = Boolean(
    collectionsError || collectionsAclPending?.active || collectionsHideStale || isResultsHidden
  );
  const isLabelsHidden = Boolean(labelsError || labelsAclPending?.active || labelsHideStale || isResultsHidden);
  const isLabelsHiddenRef = useRef(isLabelsHidden);
  isLabelsHiddenRef.current = isLabelsHidden;

  const items = useMemo(() => {
    if (isResultsHidden) return [];
    const base = firstPage?.results ?? [];
    return mergeUniqueById(base, extraPages);
  }, [isResultsHidden, firstPage?.results, extraPages]);

  const nextCursor = isResultsHidden
    ? null
    : extraCursor !== undefined
      ? extraCursor
      : (firstPage?.next_cursor ?? null);

  const collectionsList = useMemo(
    () => (isCollectionsHidden ? [] : mergeUniqueById(collectionsData?.results ?? [], extraCollections)),
    [isCollectionsHidden, collectionsData?.results, extraCollections]
  );

  const collectionsNextCursor = isCollectionsHidden
    ? null
    : collectionsExtraCursor !== undefined
      ? collectionsExtraCursor
      : (collectionsData?.next_cursor ?? null);

  const collectionsMap = useMemo(() => new Map(collectionsList.map((col) => [col.id, col])), [collectionsList]);

  const labelsCatalog = useMemo(
    () => (isLabelsHidden ? [] : mergeUniqueById(labelsPageData?.results ?? [], extraLabels)),
    [isLabelsHidden, labelsPageData?.results, extraLabels]
  );

  const labelsNextCursor = isLabelsHidden
    ? null
    : labelsExtraCursor !== undefined
      ? labelsExtraCursor
      : (labelsPageData?.next_cursor ?? null);

  const labelsMap = useMemo(() => new Map(labelsCatalog.map((label) => [label.id, label])), [labelsCatalog]);

  const selectedLabelOptions = useMemo<LabelOption[]>(
    () =>
      isLabelsHidden
        ? []
        : selectedLabelIds
            .map((id) => labelsMap.get(id))
            .filter((l): l is TWikiPageLabel => Boolean(l))
            .map((l) => ({ id: l.id, name: l.name, color: l.color })),
    [isLabelsHidden, selectedLabelIds, labelsMap]
  );

  const handleRetryCollections = useCallback(() => {
    cancelCollectionsAclRetry(true);
    collectionsNeedsRevalidateRef.current = false;
    setCollectionsTailError(null);
    void mutateCollections(undefined, { revalidate: true });
  }, [cancelCollectionsAclRetry, mutateCollections]);

  const handleRetryLabels = useCallback(() => {
    cancelLabelsAclRetry(true);
    labelsNeedsRevalidateRef.current = false;
    setLabelsTailError(null);
    void mutateLabels(undefined, { revalidate: true });
  }, [cancelLabelsAclRetry, mutateLabels]);

  const handleManualRetry = useCallback(() => {
    pagesAclPausedRef.current = false;
    cancelPagesAclRetry(true);
    setTailError(null);
    void mutatePages();
    if (!isResultsHidden) {
      if (
        collectionsError ||
        collectionsHideStale ||
        collectionsAclPending?.active ||
        collectionsNeedsRevalidateRef.current
      ) {
        handleRetryCollections();
      }
      if (labelsError || labelsHideStale || labelsAclPending?.active || labelsNeedsRevalidateRef.current) {
        handleRetryLabels();
      }
    }
  }, [
    cancelPagesAclRetry,
    mutatePages,
    isResultsHidden,
    collectionsError,
    collectionsHideStale,
    collectionsAclPending?.active,
    handleRetryCollections,
    labelsError,
    labelsHideStale,
    labelsAclPending?.active,
    handleRetryLabels,
  ]);

  const handleLoadMoreCollections = useCallback(async () => {
    if (!workspaceSlug || !collectionsNextCursor || loadingMoreCollections || isCollectionsHidden) return;
    collectionsTailAbortRef.current?.abort();
    const controller = new AbortController();
    collectionsTailAbortRef.current = controller;
    const requestGen = collectionsGenRef.current;
    const requestScope = activeCollectionScopeRef.current;
    const requestWorkspace = activeWorkspaceRef.current;
    setLoadingMoreCollections(true);
    setCollectionsTailError(null);
    try {
      const page = await workspaceWikiService.listCollections(
        requestWorkspace,
        {
          project_id: selectedProjectId || undefined,
          cursor: collectionsNextCursor,
        },
        controller.signal
      );
      if (
        unmountedRef.current ||
        controller.signal.aborted ||
        requestGen !== collectionsGenRef.current ||
        requestScope !== activeCollectionScopeRef.current
      ) {
        return;
      }
      setExtraCollections((prev) => mergeUniqueById(prev, page.results));
      setCollectionsExtraCursor(page.next_cursor);
    } catch (error) {
      if (
        unmountedRef.current ||
        controller.signal.aborted ||
        requestGen !== collectionsGenRef.current ||
        requestScope !== activeCollectionScopeRef.current
      ) {
        return;
      }
      if (isWikiCursorResetError(error)) {
        collectionsGenRef.current += 1;
        setCollectionsHideStale(true);
        setExtraCollections([]);
        setCollectionsExtraCursor(undefined);
        setSelectedCollectionId("");
        setToast({ type: "error", title: t("error"), message: t("wiki.project_tree.tree_changed_conflict") });
        void mutateCollections(undefined, { revalidate: true });
        return;
      }
      if (isWikiAclPendingError(error)) {
        collectionsGenRef.current += 1;
        setCollectionsHideStale(true);
        setExtraCollections([]);
        setCollectionsExtraCursor(undefined);
        setSelectedCollectionId("");
        setCollectionsTailError(null);
        void mutateCollections(undefined, { revalidate: false });
        scheduleCollectionsAclRetry(extractWikiApiError(error).retryAfterMs);
        return;
      }
      const parsed = extractWikiApiError(error);
      if (parsed.status === 404 || parsed.status === 403) {
        collectionsGenRef.current += 1;
        setCollectionsHideStale(true);
        setExtraCollections([]);
        setCollectionsExtraCursor(undefined);
        setSelectedCollectionId("");
        setCollectionsTailError(t("wiki_acl.access_revoked_description"));
        void mutateCollections(undefined, { revalidate: true });
        return;
      }
      setCollectionsTailError(parsed.message || t("common.something_went_wrong"));
    } finally {
      if (collectionsTailAbortRef.current === controller) {
        collectionsTailAbortRef.current = null;
      }
      if (!unmountedRef.current && requestGen === collectionsGenRef.current) {
        setLoadingMoreCollections(false);
      }
    }
  }, [
    workspaceSlug,
    selectedProjectId,
    collectionsNextCursor,
    loadingMoreCollections,
    isCollectionsHidden,
    mutateCollections,
    scheduleCollectionsAclRetry,
    t,
  ]);

  const loadNextLabelsPage = useCallback(
    async (cursor: string): Promise<TWikiCursorPage<TWikiPageLabel> | null> => {
      if (!activeWorkspaceRef.current || isLabelsHiddenRef.current) return null;
      labelsTailAbortRef.current?.abort();
      const controller = new AbortController();
      labelsTailAbortRef.current = controller;
      const requestGen = labelsGenRef.current;
      const requestWorkspace = activeWorkspaceRef.current;
      setLoadingMoreLabels(true);
      setLabelsTailError(null);
      try {
        const page = await workspaceWikiService.listLabelsPage(requestWorkspace, { cursor }, controller.signal);
        if (
          unmountedRef.current ||
          controller.signal.aborted ||
          requestGen !== labelsGenRef.current ||
          requestWorkspace !== activeWorkspaceRef.current ||
          isLabelsHiddenRef.current
        ) {
          return null;
        }
        setExtraLabels((prev) => mergeUniqueById(prev, page.results));
        setLabelsExtraCursor(page.next_cursor);
        return page;
      } catch (error) {
        if (
          unmountedRef.current ||
          controller.signal.aborted ||
          requestGen !== labelsGenRef.current ||
          requestWorkspace !== activeWorkspaceRef.current
        ) {
          return null;
        }
        if (isWikiCursorResetError(error)) {
          labelsGenRef.current += 1;
          setLabelsHideStale(true);
          setExtraLabels([]);
          setLabelsExtraCursor(undefined);
          setSelectedLabelIds([]);
          setToast({ type: "error", title: t("error"), message: t("wiki.project_tree.tree_changed_conflict") });
          void mutateLabels(undefined, { revalidate: true });
          return null;
        }
        if (isWikiAclPendingError(error)) {
          labelsGenRef.current += 1;
          setLabelsHideStale(true);
          setExtraLabels([]);
          setLabelsExtraCursor(undefined);
          setSelectedLabelIds([]);
          setIsLabelsModalOpen(false);
          setLabelsTailError(null);
          void mutateLabels(undefined, { revalidate: false });
          scheduleLabelsAclRetry(extractWikiApiError(error).retryAfterMs);
          return null;
        }
        const parsed = extractWikiApiError(error);
        if (parsed.status === 404 || parsed.status === 403) {
          labelsGenRef.current += 1;
          setLabelsHideStale(true);
          setExtraLabels([]);
          setLabelsExtraCursor(undefined);
          setSelectedLabelIds([]);
          setIsLabelsModalOpen(false);
          setLabelsTailError(t("wiki_acl.access_revoked_description"));
          void mutateLabels(undefined, { revalidate: true });
          return null;
        }
        setLabelsTailError(parsed.message || t("common.something_went_wrong"));
        return null;
      } finally {
        if (labelsTailAbortRef.current === controller) {
          labelsTailAbortRef.current = null;
        }
        if (!unmountedRef.current && requestGen === labelsGenRef.current) {
          setLoadingMoreLabels(false);
        }
      }
    },
    [mutateLabels, scheduleLabelsAclRetry, t]
  );

  const handleLoadMoreLabels = useCallback(async () => {
    if (!labelsNextCursor || loadingMoreLabels || isLabelsHidden) return;
    await loadNextLabelsPage(labelsNextCursor);
  }, [labelsNextCursor, loadingMoreLabels, isLabelsHidden, loadNextLabelsPage]);

  const getLabelFilterValues = useCallback(
    async ({ cursor, search }: { cursor?: string; search?: string }): Promise<TPaginatedResponse<LabelOption[]>> => {
      if (isLabelsHiddenRef.current) {
        return { results: [], next_page_results: false };
      }
      const q = search?.trim().toLowerCase() ?? "";
      if (q) {
        const filtered = labelsCatalog.filter((item) => item.name.toLowerCase().includes(q));
        return {
          results: filtered.map((item) => ({ id: item.id, name: item.name, color: item.color })),
          next_page_results: false,
        };
      }
      if (cursor) {
        const page = await loadNextLabelsPage(cursor);
        if (!page || isLabelsHiddenRef.current) {
          return { results: [], next_page_results: false };
        }
        return {
          results: page.results.map((item) => ({ id: item.id, name: item.name, color: item.color })),
          next_cursor: page.next_cursor ?? undefined,
          next_page_results: Boolean(page.next_cursor),
        };
      }
      return {
        results: labelsCatalog.map((item) => ({ id: item.id, name: item.name, color: item.color })),
        next_cursor: labelsNextCursor ?? undefined,
        next_page_results: Boolean(labelsNextCursor),
      };
    },
    [labelsCatalog, labelsNextCursor, loadNextLabelsPage]
  );

  const handleLoadMore = async () => {
    if (!nextCursor || loadingMore || isResultsHidden) return;
    pagesTailAbortRef.current?.abort();
    const controller = new AbortController();
    pagesTailAbortRef.current = controller;
    const requestGen = pagesGenRef.current;
    const requestSig = activeQuerySignatureRef.current;
    const requestWorkspace = activeWorkspaceRef.current;
    setLoadingMore(true);
    setTailError(null);
    try {
      const page = await workspaceWikiService.listPages(
        requestWorkspace,
        {
          view,
          project_id: selectedProjectId || undefined,
          collection_id: selectedCollectionId || undefined,
          q: debouncedQuery || undefined,
          label_ids: selectedLabelIds,
          cursor: nextCursor,
        },
        controller.signal
      );
      if (
        unmountedRef.current ||
        controller.signal.aborted ||
        requestGen !== pagesGenRef.current ||
        requestSig !== activeQuerySignatureRef.current
      ) {
        return;
      }
      setExtraPages((prev) => mergeUniqueById(prev, page.results));
      setExtraCursor(page.next_cursor);
    } catch (error) {
      if (
        unmountedRef.current ||
        controller.signal.aborted ||
        requestGen !== pagesGenRef.current ||
        requestSig !== activeQuerySignatureRef.current
      ) {
        return;
      }
      if (isWikiCursorResetError(error)) {
        pagesGenRef.current += 1;
        setHideStaleResults(true);
        setExtraPages([]);
        setExtraCursor(undefined);
        setSelectedPageIds([]);
        setTailError(null);
        invalidateWorkspaceCatalogs();
        setToast({ type: "error", title: t("error"), message: t("wiki.project_tree.tree_changed_conflict") });
        void mutatePages(undefined, { revalidate: !programmaticFilterResetRef.current });
        return;
      }
      if (isWikiAclPendingError(error)) {
        pagesGenRef.current += 1;
        setHideStaleResults(true);
        setExtraPages([]);
        setExtraCursor(undefined);
        setSelectedPageIds([]);
        setTailError(null);
        invalidateWorkspaceCatalogs({ pausePages: true });
        void mutatePages(undefined, { revalidate: false });
        schedulePagesAclRetry(extractWikiApiError(error).retryAfterMs);
        return;
      }
      const parsed = extractWikiApiError(error);
      if (parsed.status === 404 || parsed.status === 403) {
        pagesGenRef.current += 1;
        setHideStaleResults(true);
        setExtraPages([]);
        setExtraCursor(undefined);
        setSelectedPageIds([]);
        setTailError(null);
        invalidateWorkspaceCatalogs();
        void mutatePages(undefined, { revalidate: !programmaticFilterResetRef.current });
        return;
      }
      setTailError(parsed.message || t("common.something_went_wrong"));
    } finally {
      if (pagesTailAbortRef.current === controller) {
        pagesTailAbortRef.current = null;
      }
      if (!unmountedRef.current && requestGen === pagesGenRef.current) {
        setLoadingMore(false);
      }
    }
  };

  return (
    <div className="mx-auto flex w-full max-w-screen-2xl flex-col gap-5 px-page-x py-6 text-primary">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-h4-semibold">{t("wiki_workspace.title")}</h1>
          <p className="text-body-xs-regular text-tertiary">{t("wiki_workspace.subtitle")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {selectedPageIds.length > 0 && (
            <>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                stretch="auto"
                label={t("wiki_export.export_selected", { count: selectedPageIds.length })}
                onClick={() => setExportTargetIds(selectedPageIds)}
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                stretch="auto"
                label={t("common.clear_all")}
                onClick={() => setSelectedPageIds([])}
              />
            </>
          )}
          {!isLabelsHidden && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              stretch="auto"
              label={t(isWorkspaceAdmin ? "wiki_labels.manage_title" : "wiki_labels.view_title")}
              onClick={() => setIsLabelsModalOpen(true)}
            />
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-subtle pb-3">
        <Tabs variant="underline" value={view} onValueChange={(next) => setView(next as TWikiPageView)}>
          <TabsList aria-label={t("wiki_workspace.title")}>
            {WIKI_TABS.map((tab) => (
              <Tab key={tab.key} value={tab.key} label={t(tab.i18nKey)} />
            ))}
          </TabsList>
        </Tabs>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex items-center">
            <SearchOutline className="pointer-events-none absolute left-2.5 size-3.5 text-tertiary" />
            <input
              type="search"
              value={searchInput}
              maxLength={100}
              aria-label={t("wiki_workspace.search_placeholder")}
              placeholder={t("wiki_workspace.search_placeholder")}
              onChange={(event) => setSearchInput(event.target.value)}
              className="h-8 w-52 rounded-md border border-subtle bg-surface-1 pr-2.5 pl-8 text-body-xs-regular text-primary"
            />
          </div>

          <select
            aria-label={t("wiki_workspace.filter_project")}
            value={selectedProjectId}
            onChange={(event) => {
              setSelectedProjectId(event.target.value);
              setSelectedCollectionId("");
            }}
            className="h-8 rounded-md border border-subtle bg-surface-1 px-2.5 text-body-xs-regular text-primary"
          >
            <option value="">{t("wiki_workspace.all_projects")}</option>
            {(workspaceProjectIds ?? []).map((pid) => {
              const proj = getPartialProjectById(pid);
              return (
                <option key={pid} value={pid}>
                  {proj?.name ?? pid}
                </option>
              );
            })}
          </select>

          {!isCollectionsHidden && (
            <div className="flex items-center gap-1">
              <select
                aria-label={t("wiki_workspace.filter_collection")}
                value={selectedCollectionId}
                onChange={(event) => setSelectedCollectionId(event.target.value)}
                className="h-8 rounded-md border border-subtle bg-surface-1 px-2.5 text-body-xs-regular text-primary"
              >
                <option value="">{t("wiki_workspace.all_collections")}</option>
                {collectionsList.map((col) => (
                  <option key={col.id} value={col.id}>
                    {col.name}
                    {col.visibility === "restricted" ? ` (${t("wiki_acl.visibility.restricted")})` : ""}
                  </option>
                ))}
              </select>
              {collectionsNextCursor && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  stretch="auto"
                  loading={loadingMoreCollections}
                  aria-label={`${t("wiki_workspace.filter_collection")}: ${t("wiki_workspace.load_more")}`}
                  label={t("wiki_workspace.load_more")}
                  onClick={() => void handleLoadMoreCollections()}
                />
              )}
            </div>
          )}

          {!isLabelsHidden && (
            <div className="flex items-center gap-1">
              <div className="min-w-36">
                <LabelSelect
                  variant="select-md"
                  value={selectedLabelOptions}
                  getValues={getLabelFilterValues}
                  onChange={(ids) => {
                    if (ids.length > MAX_LABEL_FILTERS) {
                      setToast({
                        type: "error",
                        title: t("common.error.label"),
                        message: t("wiki_labels.max_per_page"),
                      });
                      return;
                    }
                    setSelectedLabelIds(ids);
                  }}
                  placeholder={t("wiki_workspace.filter_labels")}
                  searchPlaceholder={t("wiki_labels.search_labels")}
                />
              </div>
              {labelsNextCursor && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  stretch="auto"
                  loading={loadingMoreLabels}
                  aria-label={`${t("wiki_workspace.filter_labels")}: ${t("wiki_workspace.load_more")}`}
                  label={t("wiki_workspace.load_more")}
                  onClick={() => void handleLoadMoreLabels()}
                />
              )}
            </div>
          )}
        </div>
      </div>

      {!isResultsHidden && (collectionsAclPending?.active || collectionsError || collectionsTailError) && (
        <div
          role={collectionsAclPending?.active && !collectionsAclPending.exhausted ? "status" : "alert"}
          className="flex flex-wrap items-center gap-3 rounded-lg border border-subtle bg-surface-1 px-4 py-2.5 text-body-xs-regular"
        >
          <span>
            {collectionsAclPending?.active
              ? t(collectionsAclPending.exhausted ? "wiki_acl.pending_timeout" : "wiki_acl.pending_apply")
              : collectionsError && [403, 404].includes(extractWikiApiError(collectionsError).status ?? 0)
                ? t("wiki_acl.access_revoked_description")
                : collectionsTailError || t("common.something_went_wrong")}
          </span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            stretch="auto"
            disabled={isCollectionsValidating}
            aria-label={`${t("wiki_workspace.filter_collection")}: ${t("common.retry")}`}
            label={t("common.retry")}
            onClick={handleRetryCollections}
          />
        </div>
      )}

      {!isResultsHidden && (labelsAclPending?.active || labelsError || labelsTailError) && (
        <div
          role={labelsAclPending?.active && !labelsAclPending.exhausted ? "status" : "alert"}
          className="flex flex-wrap items-center gap-3 rounded-lg border border-subtle bg-surface-1 px-4 py-2.5 text-body-xs-regular"
        >
          <span>
            {labelsAclPending?.active
              ? t(labelsAclPending.exhausted ? "wiki_acl.pending_timeout" : "wiki_acl.pending_apply")
              : labelsError && [403, 404].includes(extractWikiApiError(labelsError).status ?? 0)
                ? t("wiki_acl.access_revoked_description")
                : labelsTailError || t("common.something_went_wrong")}
          </span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            stretch="auto"
            disabled={isLabelsValidating}
            aria-label={`${t("wiki_workspace.filter_labels")}: ${t("common.retry")}`}
            label={t("common.retry")}
            onClick={handleRetryLabels}
          />
        </div>
      )}

      {pagesAclPending?.active ? (
        <div
          role={pagesAclPending.exhausted ? "alert" : "status"}
          className="flex flex-wrap items-center gap-3 rounded-lg border border-subtle bg-surface-1 p-4"
        >
          <span>{t(pagesAclPending.exhausted ? "wiki_acl.pending_timeout" : "wiki_acl.pending_apply")}</span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            stretch="auto"
            label={t("common.retry")}
            onClick={handleManualRetry}
          />
        </div>
      ) : isInitialLoading || (hideStaleResults && isListValidating) ? (
        <div className="flex flex-col gap-2" role="status" aria-label={t("common.loading")}>
          <div className="h-14 animate-pulse rounded-lg border border-subtle bg-layer-1" aria-hidden="true" />
          <div className="h-14 animate-pulse rounded-lg border border-subtle bg-layer-1" aria-hidden="true" />
        </div>
      ) : listError || hideStaleResults ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-lg border border-subtle bg-surface-1 p-4"
        >
          <span>
            {listError && [403, 404].includes(extractWikiApiError(listError).status ?? 0)
              ? t("wiki_acl.access_revoked_title")
              : listError && isWikiCursorResetError(listError)
                ? t("wiki.project_tree.tree_changed_conflict")
                : extractWikiApiError(listError).message || t("common.something_went_wrong")}
          </span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            stretch="auto"
            label={t("common.retry")}
            onClick={handleManualRetry}
          />
        </div>
      ) : items.length === 0 ? (
        <EmptyStateDetailed
          assetKey="page"
          title={t("wiki_workspace.empty_title")}
          description={t("wiki_workspace.empty_description")}
        />
      ) : (
        <div className="flex flex-col gap-3">
          <ul className="divide-y divide-subtle rounded-lg border border-subtle bg-surface-1">
            {items.map((item) => {
              const project = getPartialProjectById(item.project_id);
              const collection = item.collection_id ? collectionsMap.get(item.collection_id) : undefined;
              const pageHref = `/${workspaceSlug}/wiki/${item.id}`;
              return (
                <li
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 hover:bg-layer-1"
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {item.capabilities.can_export && (
                        <input
                          type="checkbox"
                          aria-label={t("wiki_export.select_page", {
                            name: item.name || t("wiki_collections.list.untitled"),
                          })}
                          checked={selectedPageIds.includes(item.id)}
                          onChange={(event) => {
                            const checked = event.target.checked;
                            setSelectedPageIds((prev) =>
                              checked
                                ? prev.includes(item.id)
                                  ? prev
                                  : [...prev, item.id]
                                : prev.filter((id) => id !== item.id)
                            );
                          }}
                          className="size-4 rounded border border-subtle"
                        />
                      )}
                      <Link
                        href={pageHref}
                        className="truncate text-body-sm-medium text-primary hover:text-accent-primary hover:underline"
                      >
                        {item.name || t("wiki_collections.list.untitled")}
                      </Link>
                      {project && <Badge size="sm" variant="neutral" label={project.identifier || project.name} />}
                      {collection && (
                        <Badge
                          size="sm"
                          variant={collection.visibility === "restricted" ? "warning" : "neutral"}
                          label={collection.name}
                        />
                      )}
                      {item.archived_at && (
                        <Badge size="sm" variant="neutral" label={t("wiki_workspace.tabs.archived")} />
                      )}
                    </div>

                    {item.label_ids.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1">
                        {item.label_ids.map((lid) => {
                          const label = labelsMap.get(lid);
                          if (!label) return null;
                          return <LabelPill key={lid} label={label} variant="outline" />;
                        })}
                      </div>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-3">
                    {item.capabilities.can_edit ? (
                      <span className="inline-flex items-center gap-1 text-caption-sm-regular text-tertiary">
                        <EditOutline className="size-3.5" />
                        {t("wiki_acl.roles.editor")}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-caption-sm-regular text-tertiary">
                        <ReadOnlyOutline className="size-3.5" />
                        {t("wiki_acl.roles.viewer")}
                      </span>
                    )}
                    {item.owner && (
                      <div className="flex items-center gap-1.5">
                        <Avatar
                          alt={item.owner.name}
                          fallback={item.owner.name?.[0]?.toUpperCase()}
                          src={getFileURL(item.owner.avatar_url ?? "")}
                          size="2xs"
                        />
                        <span className="max-w-28 truncate text-caption-sm-regular text-secondary">
                          {item.owner.name}
                        </span>
                      </div>
                    )}
                    <span className="text-caption-sm-regular text-tertiary">
                      {renderFormattedDate(item.updated_at)}
                    </span>
                    {item.capabilities.can_export && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        stretch="auto"
                        label={t("wiki_export.export_action")}
                        onClick={() => setExportTargetIds([item.id])}
                      />
                    )}
                  </div>
                </li>
              );
            })}
          </ul>

          {tailError && (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-center gap-3 rounded-lg border border-subtle bg-surface-1 p-3 text-body-xs-regular text-danger-primary"
            >
              <span>{tailError}</span>
            </div>
          )}

          {nextCursor && (
            <div className="flex justify-center">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                stretch="auto"
                loading={loadingMore}
                label={t("wiki_workspace.load_more")}
                onClick={() => void handleLoadMore()}
              />
            </div>
          )}
        </div>
      )}

      <WikiLabelsModal
        workspaceSlug={workspaceSlug}
        isOpen={isLabelsModalOpen && !isLabelsHidden}
        onClose={() => setIsLabelsModalOpen(false)}
        onChanged={async () => {
          await Promise.all([mutateLabels(), mutatePages()]);
        }}
      />

      <WikiExportModal
        isOpen={Boolean(exportTargetIds?.length) && !isResultsHidden}
        onClose={() => setExportTargetIds(null)}
        workspaceSlug={workspaceSlug}
        pageIds={exportTargetIds ?? []}
      />
    </div>
  );
});
