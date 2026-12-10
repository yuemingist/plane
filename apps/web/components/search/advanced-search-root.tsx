/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { observer } from "mobx-react";
import { useSearchParams } from "react-router";
import { Button } from "@makeplane/propel/components/button";
import { CloseOutline, FilterOutline, ProjectsOutline, SearchOutline } from "@makeplane/propel/icons";
import { Logo } from "@plane/blocks/emoji-icon-picker";
import { Select } from "@plane/blocks/select";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { IAdvancedSearchResultItem, TAdvancedSearchCounts, TAdvancedSearchEntity, TLogoProps } from "@plane/types";
import { cn } from "@plane/utils";
import { useProject } from "@/hooks/store/use-project";
import { WorkspaceService } from "@/services/workspace.service";
import {
  ADVANCED_SEARCH_ENTITIES,
  MAX_SEARCH_QUERY_LENGTH,
  buildSearchParams,
  normalizeSearchInput,
  parseSearchEntity,
  parseSearchProjects,
  tokenizeSearchQuery,
} from "./search-helpers";
import { SearchResultCard } from "./search-result-card";

const workspaceService = new WorkspaceService();

type ProjectOption = {
  id: string;
  name: string;
  query: string;
  logo_props?: TLogoProps;
};

type Props = {
  workspaceSlug: string;
};

const EMPTY_COUNTS: TAdvancedSearchCounts = {
  all: 0,
  issue: 0,
  project: 0,
  page: 0,
  comment: 0,
  cycle: 0,
  module: 0,
  issue_view: 0,
  intake: 0,
};

export const AdvancedSearchRoot = observer(function AdvancedSearchRoot({ workspaceSlug }: Props) {
  const { t } = useTranslation();
  const tRef = useRef(t);
  tRef.current = t;
  const [searchParams, setSearchParams] = useSearchParams();
  const { joinedProjectIds, getProjectById } = useProject();

  const urlRawQ = searchParams.get("q") ?? "";
  const urlQ = normalizeSearchInput(urlRawQ);
  const urlEntity = parseSearchEntity(searchParams.get("entity"));
  const urlProjects = useMemo(() => parseSearchProjects(searchParams.get("projects")), [searchParams]);
  const urlProjectsKey = urlProjects.join(",");

  const [inputValue, setInputValue] = useState(urlRawQ);
  const [isFiltersOpen, setIsFiltersOpen] = useState(urlProjects.length > 0);
  const [results, setResults] = useState<IAdvancedSearchResultItem[]>([]);
  const [counts, setCounts] = useState<TAdvancedSearchCounts>(EMPTY_COUNTS);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [nextPageResults, setNextPageResults] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  const requestSeqRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevUrlRawQRef = useRef(urlRawQ);
  const latestFilterRef = useRef({ urlQ, urlEntity, urlProjects, inputValue });
  latestFilterRef.current = { urlQ, urlEntity, urlProjects, inputValue };

  const clearDebounceTimer = useCallback(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearDebounceTimer, [clearDebounceTimer]);

  // Sync local input only when q in URL changes (e.g. initial load, submit, Clear, browser back/forward),
  // leaving in-flight typing intact when only entity/project filters change.
  useEffect(() => {
    if (prevUrlRawQRef.current !== urlRawQ) {
      prevUrlRawQRef.current = urlRawQ;
      clearDebounceTimer();
      setInputValue(urlRawQ);
    }
  }, [urlRawQ, clearDebounceTimer]);

  useEffect(() => {
    if (urlProjects.length > 0) {
      setIsFiltersOpen(true);
    }
  }, [urlProjectsKey, urlProjects.length]);

  const normalizedInput = normalizeSearchInput(inputValue);
  const isOverMaxLength = normalizedInput.length > MAX_SEARCH_QUERY_LENGTH;

  const commitQueryToUrl = useCallback(
    (nextRawQ: string, options?: { replace?: boolean }) => {
      const nextNormalized = normalizeSearchInput(nextRawQ);
      if (nextNormalized.length > MAX_SEARCH_QUERY_LENGTH) return;
      const { urlQ: currentQ, urlEntity: currentEntity, urlProjects: currentProjects } = latestFilterRef.current;
      if (nextNormalized === currentQ) return;
      const nextParams = buildSearchParams({
        q: nextNormalized,
        entity: currentEntity,
        projects: currentProjects,
      });
      setSearchParams(nextParams, { replace: options?.replace ?? true });
    },
    [setSearchParams]
  );

  const handleInputChange = useCallback(
    (nextRawValue: string) => {
      setInputValue(nextRawValue);
      clearDebounceTimer();
      const nextNormalized = normalizeSearchInput(nextRawValue);
      if (nextNormalized.length > MAX_SEARCH_QUERY_LENGTH) return;
      debounceTimerRef.current = setTimeout(() => {
        commitQueryToUrl(nextRawValue, { replace: true });
      }, 300);
    },
    [clearDebounceTimer, commitQueryToUrl]
  );

  // Execute search whenever URL parameters or retryNonce change.
  useEffect(() => {
    abortControllerRef.current?.abort();

    if (!workspaceSlug || !urlQ) {
      requestSeqRef.current += 1;
      setResults([]);
      setCounts(EMPTY_COUNTS);
      setNextCursor(null);
      setNextPageResults(false);
      setIsLoading(false);
      setIsLoadingMore(false);
      setErrorMessage(null);
      return;
    }

    if (urlQ.length > MAX_SEARCH_QUERY_LENGTH) {
      requestSeqRef.current += 1;
      setResults([]);
      setCounts(EMPTY_COUNTS);
      setNextCursor(null);
      setNextPageResults(false);
      setIsLoading(false);
      setIsLoadingMore(false);
      setErrorMessage(tRef.current("common.advanced_search.max_length_error", { count: MAX_SEARCH_QUERY_LENGTH }));
      return;
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;
    const seq = ++requestSeqRef.current;

    setIsLoading(true);
    setIsLoadingMore(false);
    setErrorMessage(null);

    void (async () => {
      try {
        const res = await workspaceService.searchWorkspaceResults(
          workspaceSlug,
          {
            q: urlQ,
            entity: urlEntity,
            ...(urlProjectsKey ? { projects: urlProjectsKey } : {}),
          },
          controller.signal
        );
        if (seq !== requestSeqRef.current || controller.signal.aborted) return;
        setResults(res.results ?? []);
        setCounts(res.counts ?? EMPTY_COUNTS);
        setNextCursor(res.next_cursor ?? null);
        setNextPageResults(Boolean(res.next_page_results));
      } catch (err: any) {
        if (seq !== requestSeqRef.current || controller.signal.aborted) return;
        if (err?.code === "ERR_CANCELED" || err?.name === "CanceledError" || err?.name === "AbortError") return;
        setErrorMessage(err?.response?.data?.error ?? tRef.current("common.advanced_search.error_title"));
      } finally {
        if (seq === requestSeqRef.current) {
          setIsLoading(false);
        }
      }
    })();

    return () => {
      controller.abort();
    };
  }, [workspaceSlug, urlQ, urlEntity, urlProjectsKey, retryNonce]);

  const handleLoadMore = async () => {
    if (!workspaceSlug || !urlQ || !nextPageResults || !nextCursor || isLoadingMore) return;
    abortControllerRef.current?.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const seq = ++requestSeqRef.current;

    setIsLoadingMore(true);
    setErrorMessage(null);

    try {
      const res = await workspaceService.searchWorkspaceResults(
        workspaceSlug,
        {
          q: urlQ,
          entity: urlEntity,
          ...(urlProjectsKey ? { projects: urlProjectsKey } : {}),
          cursor: nextCursor,
        },
        controller.signal
      );
      if (seq !== requestSeqRef.current || controller.signal.aborted) return;
      setResults((prev) => [...prev, ...(res.results ?? [])]);
      setCounts(res.counts ?? EMPTY_COUNTS);
      setNextCursor(res.next_cursor ?? null);
      setNextPageResults(Boolean(res.next_page_results));
    } catch (err: any) {
      if (seq !== requestSeqRef.current || controller.signal.aborted) return;
      if (err?.code === "ERR_CANCELED" || err?.name === "CanceledError" || err?.name === "AbortError") return;
      setErrorMessage(err?.response?.data?.error ?? t("common.advanced_search.error_title"));
    } finally {
      if (seq === requestSeqRef.current) {
        setIsLoadingMore(false);
      }
    }
  };

  const resolveQueryForFilterChange = () => {
    const { inputValue: currentInput, urlQ: currentUrlQ } = latestFilterRef.current;
    const normalizedCurrent = normalizeSearchInput(currentInput);
    return normalizedCurrent.length <= MAX_SEARCH_QUERY_LENGTH ? normalizedCurrent : currentUrlQ;
  };

  const handleSelectEntity = (nextEntity: TAdvancedSearchEntity) => {
    clearDebounceTimer();
    const effectiveQ = resolveQueryForFilterChange();
    const { urlEntity: currentEntity, urlQ: currentUrlQ, urlProjects: currentProjects } = latestFilterRef.current;
    if (nextEntity === currentEntity && effectiveQ === currentUrlQ) return;
    const nextParams = buildSearchParams({
      q: effectiveQ,
      entity: nextEntity,
      projects: currentProjects,
    });
    setSearchParams(nextParams, { replace: false });
  };

  const handleProjectsChange = (selectedIds: string[] | null) => {
    clearDebounceTimer();
    const effectiveQ = resolveQueryForFilterChange();
    const { urlEntity: currentEntity } = latestFilterRef.current;
    const nextProjects = selectedIds ?? [];
    const nextParams = buildSearchParams({
      q: effectiveQ,
      entity: currentEntity,
      projects: nextProjects,
    });
    setSearchParams(nextParams, { replace: false });
    setToast({
      type: "success",
      title: t("common.advanced_search.filter_applied"),
    });
  };

  const handleClearFilters = () => {
    clearDebounceTimer();
    const effectiveQ = resolveQueryForFilterChange();
    const nextParams = buildSearchParams({
      q: effectiveQ,
      entity: "all",
      projects: [],
    });
    setSearchParams(nextParams, { replace: false });
  };

  const handleClearProjectsOnly = () => {
    clearDebounceTimer();
    const effectiveQ = resolveQueryForFilterChange();
    const { urlEntity: currentEntity } = latestFilterRef.current;
    const nextParams = buildSearchParams({
      q: effectiveQ,
      entity: currentEntity,
      projects: [],
    });
    setSearchParams(nextParams, { replace: false });
  };

  const handleClearInput = () => {
    clearDebounceTimer();
    const { urlEntity: currentEntity, urlProjects: currentProjects } = latestFilterRef.current;
    setInputValue("");
    const nextParams = buildSearchParams({
      q: "",
      entity: currentEntity,
      projects: currentProjects,
    });
    setSearchParams(nextParams, { replace: false });
  };

  const projectOptions = useMemo<ProjectOption[]>(
    () =>
      (joinedProjectIds ?? []).map((projectId) => {
        const details = getProjectById(projectId);
        if (!details) return { id: projectId, name: projectId, query: projectId };
        return {
          id: projectId,
          name: details.name,
          query: `${details.name} ${details.identifier}`,
          logo_props: details.logo_props,
        };
      }),
    [joinedProjectIds, getProjectById]
  );

  const projectOptionsById = useMemo(() => new Map(projectOptions.map((o) => [o.id, o])), [projectOptions]);
  const selectedProjectOptions = useMemo(
    () => urlProjects.map((id) => projectOptionsById.get(id) ?? { id, name: id, query: id }),
    [urlProjects, projectOptionsById]
  );

  const tokens = useMemo(() => tokenizeSearchQuery(urlQ), [urlQ]);
  const hasActiveFilter = urlProjects.length > 0 || urlEntity !== "all";
  const activeCountTotal = counts[urlEntity] ?? 0;

  return (
    <div className="mx-auto flex h-full w-full max-w-4xl flex-col gap-4 px-5 py-6">
      {/* Top full-width search bar */}
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <div className="flex flex-1 items-center rounded-lg border border-subtle bg-layer-1 px-3 py-1.5 focus-within:border-accent-strong">
            <SearchOutline className="mr-2 size-4 shrink-0 text-placeholder" />
            <div className="flex-1">
              <input
                type="text"
                value={inputValue}
                onChange={(e) => handleInputChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    clearDebounceTimer();
                    commitQueryToUrl(inputValue, { replace: false });
                  }
                }}
                placeholder={t("common.advanced_search.placeholder")}
                aria-label={t("common.advanced_search.title")}
                className="w-full border-none bg-transparent px-0 text-body-sm-regular text-primary outline-none placeholder:text-placeholder"
              />
            </div>
            {inputValue && (
              <button
                type="button"
                onClick={handleClearInput}
                aria-label={t("common.advanced_search.clear_search")}
                className="ml-2 rounded-sm p-1 text-placeholder hover:bg-layer-2 hover:text-primary"
              >
                <CloseOutline className="size-3.5" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() => setIsFiltersOpen((prev) => !prev)}
            aria-label={t("common.advanced_search.toggle_filters")}
            aria-expanded={isFiltersOpen}
            className={cn(
              "relative flex h-9 items-center gap-1.5 rounded-lg border px-3 text-body-xs-medium transition-colors",
              isFiltersOpen || urlProjects.length > 0
                ? "border-accent-strong bg-accent-primary/10 text-accent-primary"
                : "border-subtle bg-layer-1 text-secondary hover:bg-layer-2"
            )}
          >
            <FilterOutline className="size-4" />
            <span className="hidden sm:inline">{t("common.advanced_search.toggle_filters")}</span>
            {urlProjects.length > 0 && (
              <span
                className="inline-flex min-w-4.5 items-center justify-center rounded-full bg-accent-primary px-1 text-[11px] font-semibold text-white"
                data-testid="search-project-filter-badge"
              >
                {urlProjects.length}
              </span>
            )}
          </button>
        </div>

        {isOverMaxLength && (
          <p className="text-caption-sm-regular text-danger-primary" role="alert">
            {t("common.advanced_search.max_length_error", { count: MAX_SEARCH_QUERY_LENGTH })}
          </p>
        )}

        {/* Condition filter row: Project | is | [Multi-select projects] + Clear */}
        {isFiltersOpen && (
          <div
            className="flex flex-wrap items-center gap-2 rounded-lg border border-subtle bg-surface-2 px-3 py-2"
            data-testid="search-condition-filter-row"
          >
            <span className="rounded-sm bg-layer-2 px-2 py-1 text-caption-sm-medium text-secondary">
              {t("common.advanced_search.filter_project_label")}
            </span>
            <span className="text-caption-sm-regular text-tertiary">
              {t("common.advanced_search.filter_operator_is")}
            </span>
            <Select<ProjectOption>
              multiple
              getValues={() => projectOptions}
              value={selectedProjectOptions}
              onChange={(val) => handleProjectsChange(val)}
              getOptionValue={(option) => option.id}
              getOptionLabel={(option) => option.name}
              getOptionSearchText={(option) => option.query}
              getOptionIcon={(option) =>
                option.logo_props ? (
                  <Logo logo={option.logo_props} size={14} />
                ) : (
                  <ProjectsOutline className="size-3.5 shrink-0" />
                )
              }
            >
              <Select.Trigger<ProjectOption>
                variant="select-md"
                className="w-auto min-w-40"
                prependIcon={<ProjectsOutline aria-hidden="true" className="size-3.5" />}
              >
                {(selected) => (
                  <span className="truncate text-body-xs-regular">
                    {selected.length === 0
                      ? t("common.advanced_search.filter_select_projects")
                      : selected.length <= 2
                        ? selected.map((opt) => opt.name).join(", ")
                        : t("common.advanced_search.filter_selected_count", { count: selected.length })}
                  </span>
                )}
              </Select.Trigger>
            </Select>

            {urlProjects.length > 0 && (
              <Button
                variant="ghost"
                size="sm"
                stretch="auto"
                onClick={handleClearProjectsOnly}
                label={t("common.advanced_search.clear_filters")}
              />
            )}
          </div>
        )}
      </div>

      {/* Entity filter chips with authorized counts */}
      <div
        className="no-scrollbar flex items-center gap-1.5 overflow-x-auto border-b border-subtle pb-3"
        role="tablist"
        aria-label={t("common.advanced_search.entities.all")}
      >
        {ADVANCED_SEARCH_ENTITIES.map((entityKey) => {
          const isActive = urlEntity === entityKey;
          const count = counts[entityKey] ?? 0;
          return (
            <button
              key={entityKey}
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => handleSelectEntity(entityKey)}
              className={cn(
                "flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-caption-sm-medium transition-colors",
                isActive
                  ? "border-accent-strong bg-accent-primary/10 text-accent-primary"
                  : "border-subtle bg-layer-1 text-secondary hover:bg-layer-2 hover:text-primary"
              )}
              data-testid={`search-entity-chip-${entityKey}`}
            >
              <span>{t(`common.advanced_search.entities.${entityKey}`)}</span>
              {urlQ && !isOverMaxLength && (
                <span className="py-0.2 rounded-full bg-layer-2 px-1.5 text-[11px] text-tertiary">{count}</span>
              )}
            </button>
          );
        })}
      </div>

      {/* Body states */}
      {!urlQ && (
        <div
          className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed border-subtle bg-surface-1/50 px-6 py-16 text-center"
          data-testid="search-empty-initial"
        >
          <SearchOutline className="mb-3 size-8 text-placeholder" />
          <p className="max-w-md text-body-sm-regular text-secondary">{t("common.advanced_search.empty_prompt")}</p>
        </div>
      )}

      {urlQ && isLoading && (
        <div className="flex flex-col gap-3" data-testid="search-loading-skeleton">
          {[0, 1, 2, 3].map((idx) => (
            <div key={idx} className="h-20 w-full animate-pulse rounded-lg border border-subtle bg-layer-2/70" />
          ))}
        </div>
      )}

      {urlQ && !isLoading && errorMessage && (
        <div
          className="flex flex-col items-center justify-center gap-3 rounded-xl border border-danger-subtle bg-danger-subtle/10 px-6 py-12 text-center"
          role="alert"
          data-testid="search-error-state"
        >
          <p className="text-body-sm-medium text-danger-primary">{errorMessage}</p>
          <Button
            variant="secondary"
            size="md"
            stretch="auto"
            onClick={() => setRetryNonce((n) => n + 1)}
            label={t("common.advanced_search.retry")}
          />
        </div>
      )}

      {urlQ && !isLoading && !errorMessage && results.length === 0 && (
        <div
          className="flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border border-subtle bg-surface-1/50 px-6 py-16 text-center"
          data-testid="search-no-results"
        >
          <SearchOutline className="mb-1 size-7 text-placeholder" />
          <h3 className="text-body-md-medium text-primary">{t("common.advanced_search.no_results_title")}</h3>
          <p className="text-body-xs-regular text-secondary">{t("common.advanced_search.no_results_description")}</p>
          {hasActiveFilter && (
            <div className="mt-2">
              <Button
                variant="secondary"
                size="md"
                stretch="auto"
                onClick={handleClearFilters}
                label={t("common.advanced_search.remove_filters")}
              />
            </div>
          )}
        </div>
      )}

      {urlQ && !isLoading && !errorMessage && results.length > 0 && (
        <div className="flex flex-col gap-3 pb-8" data-testid="search-results-list">
          <div className="flex items-center justify-between text-caption-sm-regular text-tertiary">
            <span>
              {t("common.advanced_search.showing_count", {
                count: results.length,
                total: activeCountTotal,
              })}
            </span>
          </div>

          <div className="flex flex-col gap-2.5">
            {results.map((item) => (
              <SearchResultCard key={`${item.kind}-${item.id}`} item={item} tokens={tokens} />
            ))}
          </div>

          {nextPageResults && nextCursor && (
            <div className="mt-2 flex justify-center">
              <Button
                variant="secondary"
                size="md"
                stretch="auto"
                onClick={handleLoadMore}
                disabled={isLoadingMore}
                label={isLoadingMore ? t("common.advanced_search.loading_more") : t("common.advanced_search.load_more")}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
});
