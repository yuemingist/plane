/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { Button } from "@makeplane/propel/components/button";
import { EmptyStateDetailed } from "@plane/blocks/empty-state";
import { PriorityIcon, StateGroupIcon } from "@plane/blocks/icons";
import type { IPublishedViewItem, IPublishedViewMeta } from "@/services/published-view.service";
import { formatWorkItemDate, formatWorkItemKey } from "./filters";
import type { IPublishedViewStrings } from "./locales";

type Props = {
  meta: IPublishedViewMeta;
  allItemsCount: number;
  items: IPublishedViewItem[];
  hasNextPage: boolean;
  totalResults: number | null;
  isLoadingMore: boolean;
  isRevalidating?: boolean;
  loadMoreError: string | null;
  onLoadMore: () => void;
  onClearFilters: () => void;
  strings: IPublishedViewStrings;
};

export function PublishedViewList({
  meta,
  allItemsCount,
  items,
  hasNextPage,
  totalResults,
  isLoadingMore,
  isRevalidating = false,
  loadMoreError,
  onLoadMore,
  onClearFilters,
  strings,
}: Props) {
  if (allItemsCount === 0) {
    return (
      <div
        data-testid="published-view-empty-snapshot"
        className="rounded-md border border-subtle bg-layer-1 px-4 py-12"
      >
        <EmptyStateDetailed
          align="center"
          assetKey="work-item"
          assetClassName="size-32"
          title={strings.emptySnapshotTitle}
          description={strings.emptySnapshotDescription}
        />
      </div>
    );
  }

  const showKey = meta.display_properties.key;
  const showState = meta.display_properties.state;
  const showPriority = meta.display_properties.priority;
  const showStartDate = meta.display_properties.start_date;
  const showDueDate = meta.display_properties.due_date;
  const showDates = showStartDate || showDueDate;

  return (
    <div className="space-y-4">
      {items.length === 0 ? (
        <div
          data-testid="published-view-empty-filter"
          className="rounded-md border border-subtle bg-layer-1 px-4 py-12"
        >
          <EmptyStateDetailed
            align="center"
            assetKey="search"
            assetClassName="size-28"
            title={strings.noFilterMatchesTitle}
            description={hasNextPage ? strings.noFilterMatchesWithMoreDescription : strings.noFilterMatchesDescription}
            customButton={
              <Button
                variant="secondary"
                size="md"
                stretch="auto"
                data-testid="published-view-clear-filters-btn"
                label={strings.clearFilters}
                onClick={onClearFilters}
              />
            }
          />
        </div>
      ) : (
        <div className="overflow-hidden rounded-md border border-subtle bg-surface-1">
          <div className="hidden border-b border-subtle bg-layer-1 px-4 py-2.5 text-caption-sm-medium text-tertiary sm:grid sm:grid-cols-[minmax(88px,auto)_minmax(0,1fr)_132px_108px_190px] sm:items-center sm:gap-3">
            <span>{showKey ? strings.columnKey : ""}</span>
            <span>{strings.columnWorkItem}</span>
            <span>{showState ? strings.columnState : ""}</span>
            <span>{showPriority ? strings.columnPriority : ""}</span>
            <span className="text-right">{showDates ? strings.columnDates : ""}</span>
          </div>

          <ul data-testid="published-view-items-list" className="divide-y divide-subtle">
            {items.map((item) => {
              const workItemKey = formatWorkItemKey(meta.project_identifier, item.sequence_id);
              const startDate = showStartDate ? formatWorkItemDate(item.start_date) : null;
              const targetDate = showDueDate ? formatWorkItemDate(item.target_date) : null;

              return (
                <li
                  key={item.id}
                  data-testid="published-view-item-row"
                  className="flex flex-col gap-2 px-4 py-3 sm:grid sm:grid-cols-[minmax(88px,auto)_minmax(0,1fr)_132px_108px_190px] sm:items-center sm:gap-3"
                >
                  {showKey ? (
                    <span className="font-mono text-caption-sm-medium text-tertiary">{workItemKey}</span>
                  ) : (
                    <span className="hidden sm:block" />
                  )}

                  <span className="min-w-0 text-body-xs-medium break-words text-primary select-text">{item.name}</span>

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 sm:contents">
                    {showState ? (
                      <span className="inline-flex items-center gap-1.5 text-caption-sm-regular text-secondary">
                        {item.state_group ? (
                          <>
                            <StateGroupIcon stateGroup={item.state_group} size="sm" />
                            <span>{strings.stateGroups[item.state_group]}</span>
                          </>
                        ) : (
                          <span className="text-placeholder">{strings.emptyDate}</span>
                        )}
                      </span>
                    ) : (
                      <span className="hidden sm:block" />
                    )}

                    {showPriority ? (
                      <span className="inline-flex items-center gap-1.5 text-caption-sm-regular text-secondary">
                        <PriorityIcon priority={item.priority} className="size-3.5" />
                        <span>{strings.priorities[item.priority]}</span>
                      </span>
                    ) : (
                      <span className="hidden sm:block" />
                    )}

                    {showDates ? (
                      <div className="flex flex-wrap items-center gap-2 text-caption-sm-regular text-tertiary sm:justify-end">
                        {startDate || targetDate ? (
                          <>
                            {startDate && (
                              <span>
                                {strings.startDatePrefix}: {startDate}
                              </span>
                            )}
                            {targetDate && (
                              <span>
                                {strings.targetDatePrefix}: {targetDate}
                              </span>
                            )}
                          </>
                        ) : (
                          <span>{strings.emptyDate}</span>
                        )}
                      </div>
                    ) : (
                      <span className="hidden sm:block" />
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      <div className="flex flex-col items-center justify-between gap-3 sm:flex-row">
        <span data-testid="published-view-loaded-count" className="text-caption-sm-regular text-tertiary">
          {strings.loadedCountLabel(allItemsCount, totalResults)}
        </span>

        {hasNextPage && (
          <div className="flex flex-wrap items-center gap-2">
            {loadMoreError && (
              <span role="alert" className="text-caption-sm-regular text-danger-primary">
                {loadMoreError}
              </span>
            )}
            <Button
              variant="secondary"
              size="md"
              stretch="auto"
              data-testid="published-view-load-more"
              label={isLoadingMore ? strings.loadingMore : loadMoreError ? strings.retry : strings.loadMore}
              loading={isLoadingMore}
              disabled={isLoadingMore || isRevalidating}
              onClick={onLoadMore}
            />
          </div>
        )}
      </div>
    </div>
  );
}
