/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { Button } from "@makeplane/propel/components/button";
import { EmptyStateDetailed } from "@plane/blocks/empty-state";
import type { IPublishedViewStrings } from "./locales";

const SKELETON_ROWS = [0, 1, 2, 3, 4, 5];

export function PublishedViewLoadingSkeleton() {
  return (
    <div data-testid="published-view-loading" className="min-h-screen bg-surface-1">
      <div className="border-b border-subtle-1 bg-surface-1">
        <div className="mx-auto flex w-full max-w-6xl items-center justify-between gap-4 px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-2.5">
            <div className="h-5 w-14 animate-pulse rounded-sm bg-layer-2" />
            <div className="h-5 w-44 animate-pulse rounded-sm bg-layer-2" />
            <div className="h-5 w-20 animate-pulse rounded-full bg-layer-2" />
          </div>
          <div className="h-5 w-28 animate-pulse rounded-sm bg-layer-2" />
        </div>
      </div>

      <div className="mx-auto w-full max-w-6xl space-y-4 px-4 py-5 sm:px-6">
        <div className="h-14 animate-pulse rounded-md border border-subtle bg-layer-1" />
        <div className="overflow-hidden rounded-md border border-subtle bg-surface-1">
          <div className="divide-y divide-subtle">
            {SKELETON_ROWS.map((row) => (
              <div key={row} className="flex items-center justify-between gap-4 px-4 py-3.5">
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <div className="h-4 w-16 shrink-0 animate-pulse rounded-sm bg-layer-2" />
                  <div className="h-4 w-2/3 max-w-md animate-pulse rounded-sm bg-layer-2" />
                </div>
                <div className="hidden items-center gap-3 sm:flex">
                  <div className="h-4 w-20 animate-pulse rounded-sm bg-layer-2" />
                  <div className="h-4 w-16 animate-pulse rounded-sm bg-layer-2" />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export function PublishedViewNotFound({ strings }: { strings: IPublishedViewStrings }) {
  return (
    <div
      data-testid="published-view-not-found"
      className="grid min-h-screen w-full place-items-center bg-surface-1 p-6"
    >
      <EmptyStateDetailed
        align="center"
        assetKey="error-404"
        assetClassName="size-40"
        title={strings.notFoundTitle}
        description={strings.notFoundDescription}
      />
    </div>
  );
}

export function PublishedViewError({ strings, onRetry }: { strings: IPublishedViewStrings; onRetry: () => void }) {
  return (
    <div data-testid="published-view-error" className="grid min-h-screen w-full place-items-center bg-surface-1 p-6">
      <EmptyStateDetailed
        align="center"
        assetKey="server-error"
        assetClassName="size-40"
        title={strings.serverErrorTitle}
        description={strings.serverErrorDescription}
        customButton={
          <Button
            variant="primary"
            size="md"
            stretch="auto"
            data-testid="published-view-retry-btn"
            label={strings.retry}
            onClick={onRetry}
          />
        }
      />
    </div>
  );
}
