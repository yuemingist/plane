/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { format, isValid } from "date-fns";
import { getDate } from "@/helpers/date-time.helper";
import type {
  IPublishedViewItem,
  IPublishedViewMeta,
  TPublishedViewPriority,
  TPublishedViewStateGroup,
} from "@/services/published-view.service";
import { PUBLISHED_VIEW_PRIORITIES, PUBLISHED_VIEW_STATE_GROUPS } from "@/services/published-view.service";

export interface IPublishedViewLocalFilters {
  query: string;
  stateGroup: TPublishedViewStateGroup | "all";
  priority: TPublishedViewPriority | "all";
}

export const DEFAULT_PUBLISHED_VIEW_LOCAL_FILTERS: IPublishedViewLocalFilters = {
  query: "",
  stateGroup: "all",
  priority: "all",
};

export function hasActiveLocalFilters(filters: IPublishedViewLocalFilters): boolean {
  return filters.query.trim().length > 0 || filters.stateGroup !== "all" || filters.priority !== "all";
}

export function formatWorkItemKey(projectIdentifier: string, sequenceId: number): string {
  const prefix = projectIdentifier.trim();
  return prefix ? `${prefix}-${sequenceId}` : `#${sequenceId}`;
}

export function filterPublishedViewItems(
  items: IPublishedViewItem[],
  projectIdentifier: string,
  filters: IPublishedViewLocalFilters
): IPublishedViewItem[] {
  const normalizedQuery = filters.query.trim().toLowerCase();

  return items.filter((item) => {
    if (filters.stateGroup !== "all" && item.state_group !== filters.stateGroup) {
      return false;
    }

    if (filters.priority !== "all" && item.priority !== filters.priority) {
      return false;
    }

    if (normalizedQuery.length > 0) {
      const key = formatWorkItemKey(projectIdentifier, item.sequence_id).toLowerCase();
      const title = item.name.toLowerCase();
      const sequenceText = String(item.sequence_id);
      if (
        !title.includes(normalizedQuery) &&
        !key.includes(normalizedQuery) &&
        !sequenceText.includes(normalizedQuery)
      ) {
        return false;
      }
    }

    return true;
  });
}

export interface IPublicSnapshotFilterChips {
  stateGroups: TPublishedViewStateGroup[];
  priorities: TPublishedViewPriority[];
}

function collectRichFilterValues(
  node: Record<string, unknown>,
  stateGroups: Set<TPublishedViewStateGroup>,
  priorities: Set<TPublishedViewPriority>
): void {
  const stateSet = new Set<string>(PUBLISHED_VIEW_STATE_GROUPS);
  const prioritySet = new Set<string>(PUBLISHED_VIEW_PRIORITIES);

  for (const [key, value] of Object.entries(node)) {
    if ((key === "and" || key === "or") && Array.isArray(value)) {
      for (const child of value) {
        if (typeof child === "object" && child !== null && !Array.isArray(child)) {
          collectRichFilterValues(child as Record<string, unknown>, stateGroups, priorities);
        }
      }
      continue;
    }

    if (key === "not" && typeof value === "object" && value !== null && !Array.isArray(value)) {
      collectRichFilterValues(value as Record<string, unknown>, stateGroups, priorities);
      continue;
    }

    const field = key.split("__")[0];
    const items = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
    for (const rawItem of items) {
      if (typeof rawItem !== "string") continue;
      const trimmed = rawItem.trim();
      if (field === "state_group" && stateSet.has(trimmed)) {
        stateGroups.add(trimmed as TPublishedViewStateGroup);
      } else if (field === "priority" && prioritySet.has(trimmed)) {
        priorities.add(trimmed as TPublishedViewPriority);
      }
    }
  }
}

export function extractPublicSnapshotFilterChips(meta: IPublishedViewMeta): IPublicSnapshotFilterChips {
  const stateGroups = new Set<TPublishedViewStateGroup>(meta.filters.state_group ?? []);
  const priorities = new Set<TPublishedViewPriority>(meta.filters.priority ?? []);

  if (meta.rich_filters && Object.keys(meta.rich_filters).length > 0) {
    collectRichFilterValues(meta.rich_filters, stateGroups, priorities);
  }

  return {
    stateGroups: Array.from(stateGroups),
    priorities: Array.from(priorities),
  };
}

export function formatPublishedDateTime(isoString: string | null | undefined): string | null {
  if (!isoString) return null;
  const date = new Date(isoString);
  if (!isValid(date)) return null;
  return format(date, "yyyy-MM-dd HH:mm");
}

export function formatWorkItemDate(dateString: string | null | undefined): string | null {
  const parsed = getDate(dateString);
  if (!parsed || !isValid(parsed)) return null;
  return format(parsed, "yyyy-MM-dd");
}
