/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { Button } from "@makeplane/propel/components/button";
import { CloseOutline, InfoOutline, SearchOutline } from "@makeplane/propel/icons";
import { PriorityIcon, StateGroupIcon } from "@plane/blocks/icons";
import type {
  IPublishedViewMeta,
  TPublishedViewPriority,
  TPublishedViewStateGroup,
} from "@/services/published-view.service";
import { PUBLISHED_VIEW_PRIORITIES, PUBLISHED_VIEW_STATE_GROUPS } from "@/services/published-view.service";
import type { IPublishedViewLocalFilters } from "./filters";
import { extractPublicSnapshotFilterChips, hasActiveLocalFilters } from "./filters";
import type { IPublishedViewStrings } from "./locales";

type Props = {
  meta: IPublishedViewMeta;
  filters: IPublishedViewLocalFilters;
  loadedCount: number;
  filteredCount: number;
  hasNextPage: boolean;
  onFiltersChange: (next: IPublishedViewLocalFilters) => void;
  onResetFilters: () => void;
  strings: IPublishedViewStrings;
};

export function PublishedViewToolbar({
  meta,
  filters,
  loadedCount,
  filteredCount,
  hasNextPage,
  onFiltersChange,
  onResetFilters,
  strings,
}: Props) {
  const isFiltered = hasActiveLocalFilters(filters);
  const snapshotChips = extractPublicSnapshotFilterChips(meta);
  const hasSnapshotChips = snapshotChips.stateGroups.length > 0 || snapshotChips.priorities.length > 0;

  return (
    <section aria-label={strings.snapshotFiltersLabel} className="space-y-3">
      {meta.filters_redacted && (
        <div
          role="status"
          data-testid="published-view-redacted-banner"
          className="flex items-start gap-2 rounded-md border border-subtle bg-layer-1 px-3 py-2.5 text-caption-sm-regular text-secondary"
        >
          <InfoOutline className="mt-0.5 size-4 shrink-0 text-tertiary" />
          <span>{strings.filtersRedactedNotice}</span>
        </div>
      )}

      {hasSnapshotChips && (
        <div
          data-testid="published-view-public-filter-chips"
          className="flex flex-wrap items-center gap-1.5 text-caption-sm-regular text-tertiary"
        >
          <span className="mr-1 font-medium text-secondary">{strings.snapshotFiltersLabel}:</span>
          {snapshotChips.stateGroups.map((stateGroup) => (
            <span
              key={`state-${stateGroup}`}
              className="inline-flex items-center gap-1 rounded-sm border border-subtle bg-layer-1 px-2 py-0.5 text-secondary"
            >
              <StateGroupIcon stateGroup={stateGroup} size="sm" />
              <span>{strings.stateGroups[stateGroup]}</span>
            </span>
          ))}
          {snapshotChips.priorities.map((priority) => (
            <span
              key={`priority-${priority}`}
              className="inline-flex items-center gap-1 rounded-sm border border-subtle bg-layer-1 px-2 py-0.5 text-secondary"
            >
              <PriorityIcon priority={priority} className="size-3.5" />
              <span>{strings.priorities[priority]}</span>
            </span>
          ))}
        </div>
      )}

      <div className="flex flex-col gap-2.5 rounded-md border border-subtle bg-layer-1 p-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
          <div className="relative min-w-0 flex-1 sm:max-w-xs">
            <SearchOutline className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-placeholder" />
            <input
              type="text"
              data-testid="published-view-search-input"
              value={filters.query}
              onChange={(event) => onFiltersChange({ ...filters, query: event.target.value })}
              placeholder={strings.searchPlaceholder}
              aria-label={strings.searchPlaceholder}
              className="h-8 w-full rounded-sm border border-strong bg-surface-1 pr-8 pl-8 text-body-xs-regular text-primary placeholder:text-placeholder focus:border-accent-strong focus:outline-none"
            />
            {filters.query.length > 0 && (
              <button
                type="button"
                aria-label={strings.clearSearchAriaLabel}
                onClick={() => onFiltersChange({ ...filters, query: "" })}
                className="absolute top-1/2 right-1.5 grid size-5 -translate-y-1/2 place-items-center rounded-sm text-tertiary hover:bg-layer-2 hover:text-primary"
              >
                <CloseOutline className="size-3.5" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              data-testid="published-view-state-filter"
              aria-label={strings.stateGroupLabel}
              value={filters.stateGroup}
              onChange={(event) =>
                onFiltersChange({
                  ...filters,
                  stateGroup: event.target.value as TPublishedViewStateGroup | "all",
                })
              }
              className="h-8 rounded-sm border border-strong bg-surface-1 px-2.5 text-body-xs-regular text-primary focus:border-accent-strong focus:outline-none"
            >
              <option value="all">{strings.allStateGroups}</option>
              {PUBLISHED_VIEW_STATE_GROUPS.map((group) => (
                <option key={group} value={group}>
                  {strings.stateGroups[group]}
                </option>
              ))}
            </select>

            <select
              data-testid="published-view-priority-filter"
              aria-label={strings.priorityLabel}
              value={filters.priority}
              onChange={(event) =>
                onFiltersChange({
                  ...filters,
                  priority: event.target.value as TPublishedViewPriority | "all",
                })
              }
              className="h-8 rounded-sm border border-strong bg-surface-1 px-2.5 text-body-xs-regular text-primary focus:border-accent-strong focus:outline-none"
            >
              <option value="all">{strings.allPriorities}</option>
              {PUBLISHED_VIEW_PRIORITIES.map((priority) => (
                <option key={priority} value={priority}>
                  {strings.priorities[priority]}
                </option>
              ))}
            </select>

            {isFiltered && (
              <Button
                variant="secondary"
                size="sm"
                stretch="auto"
                data-testid="published-view-reset-filters"
                label={strings.resetFilters}
                onClick={onResetFilters}
              />
            )}
          </div>
        </div>

        {(hasNextPage || isFiltered) && (
          <p data-testid="published-view-filter-scope-hint" className="text-caption-sm-regular text-tertiary">
            {isFiltered
              ? strings.localFilterMatchCount(filteredCount, loadedCount)
              : strings.localFilterScopeHint(loadedCount)}
          </p>
        )}
      </div>
    </section>
  );
}
