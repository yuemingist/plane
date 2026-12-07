/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState, useEffect, useRef } from "react";
import { Command } from "cmdk";
import { useParams } from "next/navigation";
// plane imports
import { SearchOutline } from "@makeplane/propel/icons";
import { WORKSPACE_DEFAULT_SEARCH_RESULT } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import type { IWorkspaceSearchResults } from "@plane/types";
import { cn } from "@plane/utils";
// hooks
import { usePowerK } from "@/hooks/store/use-power-k";
import { useAppRouter } from "@/hooks/use-app-router";
import useDebounce from "@/hooks/use-debounce";
import { WorkspaceService } from "@/services/workspace.service";
// local imports
import type { TPowerKContext, TPowerKPageType } from "../../core/types";
import { PowerKModalCommandItem } from "./command-item";
import { PowerKModalNoSearchResultsCommand } from "./no-results-command";
import { PowerKModalSearchResults } from "./search-results";
// services init
const workspaceService = new WorkspaceService();

type Props = {
  activePage: TPowerKPageType | null;
  context: TPowerKContext;
  isWorkspaceLevel: boolean;
  searchTerm: string;
  updateSearchTerm: (value: string) => void;
  handleSearchMenuClose?: () => void;
};

export function PowerKModalSearchMenu(props: Props) {
  const { activePage, context, isWorkspaceLevel, searchTerm, updateSearchTerm, handleSearchMenuClose } = props;
  // states
  const [resultsCount, setResultsCount] = useState(0);
  const [isSearching, setIsSearching] = useState(false);
  const [results, setResults] = useState<IWorkspaceSearchResults>(WORKSPACE_DEFAULT_SEARCH_RESULT);
  const requestSeqRef = useRef(0);
  const debouncedSearchTerm = useDebounce(searchTerm, 500);
  // navigation
  const { workspaceSlug, projectId } = useParams();
  const router = useAppRouter();
  const { t } = useTranslation();
  // store hooks
  const { togglePowerKModal } = usePowerK();

  useEffect(() => {
    if (activePage || !workspaceSlug) return;
    const trimmed = debouncedSearchTerm.trim();
    if (!trimmed) {
      requestSeqRef.current += 1;
      setResults(WORKSPACE_DEFAULT_SEARCH_RESULT);
      setResultsCount(0);
      setIsSearching(false);
      return;
    }

    const seq = ++requestSeqRef.current;
    const controller = new AbortController();
    setIsSearching(true);

    workspaceService
      .searchWorkspace(
        workspaceSlug.toString(),
        {
          ...(projectId ? { project_id: projectId.toString() } : {}),
          search: trimmed,
          workspace_search: !projectId ? true : isWorkspaceLevel,
        },
        controller.signal
      )
      // oxlint-disable-next-line no-shadow oxlint-disable-next-line promise/always-return
      .then((res) => {
        if (seq !== requestSeqRef.current || controller.signal.aborted) return;
        setResults(res);
        const count = Object.keys(res.results).reduce(
          (accumulator, key) => res.results[key as keyof typeof res.results]?.length + accumulator,
          0
        );
        setResultsCount(count);
      })
      .catch(() => {
        if (seq !== requestSeqRef.current || controller.signal.aborted) return;
        setResults(WORKSPACE_DEFAULT_SEARCH_RESULT);
        setResultsCount(0);
      })
      .finally(() => {
        if (seq === requestSeqRef.current) setIsSearching(false);
      });

    return () => controller.abort();
  }, [debouncedSearchTerm, isWorkspaceLevel, projectId, workspaceSlug, activePage]);

  if (activePage) return null;

  const handleClosePalette = () => {
    handleSearchMenuClose?.();
    togglePowerKModal(false);
  };

  const trimmedQuery = searchTerm.trim();

  const handleGoToAdvancedSearch = () => {
    if (!workspaceSlug || !trimmedQuery) return;
    const params = new URLSearchParams();
    params.set("q", trimmedQuery);
    if (!isWorkspaceLevel && projectId) {
      params.set("projects", projectId.toString());
    }
    handleClosePalette();
    router.push(`/${workspaceSlug.toString()}/search?${params.toString()}`);
  };

  return (
    <>
      {trimmedQuery !== "" && workspaceSlug && (
        <Command.Group>
          <PowerKModalCommandItem
            icon={SearchOutline}
            value="go-to-advanced-search"
            label={
              <span className="flex min-w-0 items-center gap-1.5">
                <span className="font-medium text-primary">{t("power_k.search_menu.go_to_advanced_search")}</span>
                <span className="truncate text-caption-sm-regular text-tertiary">{`"${trimmedQuery}"`}</span>
              </span>
            }
            onSelect={handleGoToAdvancedSearch}
          />
        </Command.Group>
      )}

      {trimmedQuery !== "" && (
        <div className="mt-2 flex items-center justify-between gap-2 px-4">
          <h5
            className={cn("text-caption-sm-regular text-primary", {
              "animate-pulse": isSearching,
            })}
          >
            Search results for{" "}
            <span className="font-medium">
              {'"'}
              {searchTerm}
              {'"'}
            </span>{" "}
            in {isWorkspaceLevel ? "workspace" : "project"}:
          </h5>
        </div>
      )}

      {/* Show empty state only when not loading and no results */}
      {!isSearching && resultsCount === 0 && trimmedQuery !== "" && debouncedSearchTerm.trim() !== "" && (
        <PowerKModalNoSearchResultsCommand
          context={context}
          searchTerm={searchTerm}
          updateSearchTerm={updateSearchTerm}
        />
      )}

      {trimmedQuery !== "" && <PowerKModalSearchResults closePalette={handleClosePalette} results={results} />}
    </>
  );
}
