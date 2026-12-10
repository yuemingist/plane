/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { TNotificationTab } from "@plane/constants";
import {
  DEFAULT_INBOX_FILTERS,
  ENotificationEntityFilter,
  ENotificationFilterType,
  ENotificationOrderBy,
  ENotificationTab,
} from "@plane/constants";
import type { TNotificationFilter, TNotificationInboxDefaultView, TNotificationInboxOrderBy } from "@plane/types";

const ALLOWED_TABS = new Set<string>([ENotificationTab.ALL, ENotificationTab.MENTIONS]);
const ALLOWED_ORDER_BY = new Set<string>([
  ENotificationOrderBy.NEWEST_FIRST,
  ENotificationOrderBy.OLDEST_FIRST,
  ENotificationOrderBy.RECENTLY_UPDATED,
  ENotificationOrderBy.UNREAD_FIRST,
  "updated_at",
]);

/** Return a fresh deep copy of the system default inbox filters. */
export function createDefaultInboxFilters(): TNotificationFilter {
  return {
    type: {
      [ENotificationFilterType.ASSIGNED]: DEFAULT_INBOX_FILTERS.type[ENotificationFilterType.ASSIGNED],
      [ENotificationFilterType.CREATED]: DEFAULT_INBOX_FILTERS.type[ENotificationFilterType.CREATED],
      [ENotificationFilterType.SUBSCRIBED]: DEFAULT_INBOX_FILTERS.type[ENotificationFilterType.SUBSCRIBED],
    },
    entity: ENotificationEntityFilter.ALL,
    snoozed: false,
    archived: false,
    read: false,
  };
}

/** Normalize an entity filter value while preserving "page" and "issue" preferences. */
export function normalizeEntityFilter(value?: string | null): ENotificationEntityFilter {
  if (value === ENotificationEntityFilter.PAGE) return ENotificationEntityFilter.PAGE;
  if (value === ENotificationEntityFilter.ISSUE) return ENotificationEntityFilter.ISSUE;
  return ENotificationEntityFilter.ALL;
}

/** Normalize partial/server default_filters into a complete TNotificationFilter object. */
export function normalizeInboxFilters(raw?: Partial<TNotificationFilter> | null): TNotificationFilter {
  const base = createDefaultInboxFilters();
  if (!raw || typeof raw !== "object") return base;

  if (raw.type && typeof raw.type === "object") {
    base.type = {
      [ENotificationFilterType.ASSIGNED]: Boolean(raw.type[ENotificationFilterType.ASSIGNED]),
      [ENotificationFilterType.CREATED]: Boolean(raw.type[ENotificationFilterType.CREATED]),
      [ENotificationFilterType.SUBSCRIBED]: Boolean(raw.type[ENotificationFilterType.SUBSCRIBED]),
    };
  }
  base.entity = normalizeEntityFilter(raw.entity);
  if (typeof raw.snoozed === "boolean") base.snoozed = raw.snoozed;
  if (typeof raw.archived === "boolean") base.archived = raw.archived;
  if (typeof raw.read === "boolean") base.read = raw.read;
  return base;
}

export type TResolvedInboxView = {
  tab: TNotificationTab;
  filters: TNotificationFilter;
  orderBy: TNotificationInboxOrderBy;
  searchQuery: string;
};

/**
 * Resolve initial inbox state following priority:
 * explicit URL params > saved workspace default view > system defaults.
 */
export function resolveInitialInboxView(options: {
  urlSearchParams?: URLSearchParams | null;
  savedDefaultView?: TNotificationInboxDefaultView | null;
}): TResolvedInboxView {
  const { urlSearchParams, savedDefaultView } = options;

  let tab: TNotificationTab = ENotificationTab.ALL;
  let filters: TNotificationFilter = createDefaultInboxFilters();
  let orderBy: TNotificationInboxOrderBy = ENotificationOrderBy.NEWEST_FIRST;
  let searchQuery = "";

  // Layer 1: Saved workspace default view
  if (savedDefaultView) {
    if (savedDefaultView.default_tab === ENotificationTab.MENTIONS) {
      tab = ENotificationTab.MENTIONS;
    } else if (savedDefaultView.default_tab === ENotificationTab.ALL) {
      tab = ENotificationTab.ALL;
    }
    if (ALLOWED_ORDER_BY.has(savedDefaultView.default_order_by)) {
      orderBy = savedDefaultView.default_order_by;
    }
    filters = normalizeInboxFilters(savedDefaultView.default_filters);
  }

  // Layer 2: Explicit URL search parameters override saved defaults
  if (urlSearchParams) {
    const urlTab = urlSearchParams.get("tab");
    if (urlTab && ALLOWED_TABS.has(urlTab)) {
      tab = urlTab as TNotificationTab;
    } else if (urlSearchParams.get("mentioned") === "true") {
      tab = ENotificationTab.MENTIONS;
    }

    const urlOrderBy = urlSearchParams.get("order_by");
    if (urlOrderBy && ALLOWED_ORDER_BY.has(urlOrderBy)) {
      orderBy = urlOrderBy as TNotificationInboxOrderBy;
    }

    if (urlSearchParams.has("entity")) {
      filters.entity = normalizeEntityFilter(urlSearchParams.get("entity"));
    }

    if (urlSearchParams.has("type")) {
      const types = new Set(
        (urlSearchParams.get("type") || "")
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean)
      );
      filters.type = {
        [ENotificationFilterType.ASSIGNED]: types.has(ENotificationFilterType.ASSIGNED),
        [ENotificationFilterType.CREATED]: types.has(ENotificationFilterType.CREATED),
        [ENotificationFilterType.SUBSCRIBED]: types.has(ENotificationFilterType.SUBSCRIBED),
      };
    }

    if (urlSearchParams.has("snoozed")) {
      const snoozed = urlSearchParams.get("snoozed");
      if (snoozed === "true" || snoozed === "false") filters.snoozed = snoozed === "true";
    }

    if (urlSearchParams.has("archived")) {
      const archived = urlSearchParams.get("archived");
      if (archived === "true" || archived === "false") filters.archived = archived === "true";
    }

    if (urlSearchParams.has("read")) {
      const read = urlSearchParams.get("read");
      if (read === "false") filters.read = true;
      else if (read === "true") filters.read = false;
    } else if (urlSearchParams.has("unread")) {
      const unread = urlSearchParams.get("unread");
      if (unread === "true" || unread === "false") filters.read = unread === "true";
    }

    const urlSearch = urlSearchParams.get("search") ?? urlSearchParams.get("q");
    if (urlSearch && urlSearch.trim()) {
      searchQuery = urlSearch.trim().slice(0, 200);
    }
  }

  return {
    tab,
    filters,
    orderBy,
    searchQuery,
  };
}

/** Whether any search query or inbox filter is currently active. */
export function hasActiveInboxSearchOrFilters(filters: TNotificationFilter, searchQuery: string): boolean {
  if (searchQuery.trim().length > 0) return true;
  if (filters.entity === ENotificationEntityFilter.PAGE || filters.entity === ENotificationEntityFilter.ISSUE) {
    return true;
  }
  if (filters.snoozed || filters.archived || filters.read) return true;
  return Object.values(filters.type || {}).some(Boolean);
}

/** Detect Axios/Fetch request cancellation errors. */
export function isAbortError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { code?: string; name?: string };
  return err.code === "ERR_CANCELED" || err.name === "AbortError" || err.name === "CanceledError";
}
