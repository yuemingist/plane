/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";

export const ANCHOR_REGEX = /^[a-zA-Z0-9_-]+$/;
export const DEFAULT_PUBLISHED_VIEW_PER_PAGE = 50;

export const PUBLISHED_VIEW_STATE_GROUPS = ["backlog", "unstarted", "started", "completed", "cancelled"] as const;
export type TPublishedViewStateGroup = (typeof PUBLISHED_VIEW_STATE_GROUPS)[number];

export const PUBLISHED_VIEW_PRIORITIES = ["urgent", "high", "medium", "low", "none"] as const;
export type TPublishedViewPriority = (typeof PUBLISHED_VIEW_PRIORITIES)[number];

const STATE_GROUP_SET = new Set<string>(PUBLISHED_VIEW_STATE_GROUPS);
const PRIORITY_SET = new Set<string>(PUBLISHED_VIEW_PRIORITIES);

export interface IPublishedViewPublicFilters {
  state_group?: TPublishedViewStateGroup[];
  priority?: TPublishedViewPriority[];
}

export type TPublishedViewRichFilters = Record<string, unknown>;

export interface IPublishedViewDisplayFilters {
  layout: "list" | "spreadsheet" | "kanban";
  group_by: "state__group" | "priority" | null;
  order_by: string;
  sub_issue: boolean;
}

export interface IPublishedViewDisplayProperties {
  key: boolean;
  state: boolean;
  priority: boolean;
  start_date: boolean;
  due_date: boolean;
}

export interface IPublishedViewMeta {
  name: string;
  project_identifier: string;
  filters: IPublishedViewPublicFilters;
  rich_filters: TPublishedViewRichFilters;
  filters_redacted: boolean;
  display_filters: IPublishedViewDisplayFilters;
  display_properties: IPublishedViewDisplayProperties;
  published_at: string | null;
  read_only: true;
}

export interface IPublishedViewItem {
  id: string;
  name: string;
  sequence_id: number;
  priority: TPublishedViewPriority;
  state_group: TPublishedViewStateGroup | null;
  start_date: string | null;
  target_date: string | null;
}

export interface IPublishedViewIssuesPage {
  results: IPublishedViewItem[];
  next_cursor: string | null;
  next_page_results: boolean;
  total_results: number | null;
}

export class PublishedViewHttpError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "PublishedViewHttpError";
    this.status = status;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeEnumValues<T extends string>(raw: unknown, allowlist: Set<string>): T[] | undefined {
  let candidates: string[] = [];
  if (typeof raw === "string") {
    candidates = raw
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  } else if (Array.isArray(raw)) {
    candidates = raw.filter((item): item is string => typeof item === "string");
  } else {
    return undefined;
  }

  const valid = candidates.filter((item): item is T => allowlist.has(item));
  return valid.length > 0 ? Array.from(new Set(valid)) : undefined;
}

function sanitizeRichFilters(node: unknown): TPublishedViewRichFilters | null {
  if (!isPlainObject(node)) return null;
  const output: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(node)) {
    if (key === "and" || key === "or") {
      if (!Array.isArray(value)) return null;
      const children: TPublishedViewRichFilters[] = [];
      for (const child of value) {
        const sanitizedChild = sanitizeRichFilters(child);
        if (!sanitizedChild) return null;
        children.push(sanitizedChild);
      }
      output[key] = children;
      continue;
    }

    if (key === "not") {
      const sanitizedChild = sanitizeRichFilters(value);
      if (!sanitizedChild) return null;
      output[key] = sanitizedChild;
      continue;
    }

    const parts = key.split("__");
    const field = parts[0];
    const operator = parts.length > 1 ? parts.slice(1).join("__") : "";
    if (!["", "exact", "in"].includes(operator)) return null;

    if (field === "state_group") {
      const normalized = normalizeEnumValues<TPublishedViewStateGroup>(value, STATE_GROUP_SET);
      if (!normalized) return null;
      output[key] = Array.isArray(value) ? normalized : normalized[0];
      continue;
    }

    if (field === "priority") {
      const normalized = normalizeEnumValues<TPublishedViewPriority>(value, PRIORITY_SET);
      if (!normalized) return null;
      output[key] = Array.isArray(value) ? normalized : normalized[0];
      continue;
    }

    return null;
  }

  return output;
}

export function isValidPublishedViewAnchor(anchor: string | undefined | null): anchor is string {
  return typeof anchor === "string" && ANCHOR_REGEX.test(anchor);
}

export function parsePublishedViewMeta(raw: unknown): IPublishedViewMeta {
  if (!isPlainObject(raw)) {
    throw new PublishedViewHttpError(500, "Invalid published view metadata response");
  }

  const rawFilters = isPlainObject(raw.filters) ? raw.filters : {};
  const publicFilters: IPublishedViewPublicFilters = {};
  const stateGroups = normalizeEnumValues<TPublishedViewStateGroup>(rawFilters.state_group, STATE_GROUP_SET);
  if (stateGroups) publicFilters.state_group = stateGroups;
  const priorities = normalizeEnumValues<TPublishedViewPriority>(rawFilters.priority, PRIORITY_SET);
  if (priorities) publicFilters.priority = priorities;

  const sanitizedRichFilters = sanitizeRichFilters(raw.rich_filters) ?? {};

  const rawDisplayFilters = isPlainObject(raw.display_filters) ? raw.display_filters : {};
  const layout =
    rawDisplayFilters.layout === "spreadsheet" || rawDisplayFilters.layout === "kanban"
      ? rawDisplayFilters.layout
      : "list";
  const groupBy =
    rawDisplayFilters.group_by === "state__group" || rawDisplayFilters.group_by === "priority"
      ? rawDisplayFilters.group_by
      : null;

  const rawDisplayProperties = isPlainObject(raw.display_properties) ? raw.display_properties : {};

  return {
    name: typeof raw.name === "string" ? raw.name : "",
    project_identifier: typeof raw.project_identifier === "string" ? raw.project_identifier : "",
    filters: publicFilters,
    rich_filters: sanitizedRichFilters,
    filters_redacted: raw.filters_redacted === true,
    display_filters: {
      layout,
      group_by: groupBy,
      order_by: typeof rawDisplayFilters.order_by === "string" ? rawDisplayFilters.order_by : "-created_at",
      sub_issue: rawDisplayFilters.sub_issue !== false,
    },
    display_properties: {
      key: rawDisplayProperties.key !== false,
      state: rawDisplayProperties.state !== false,
      priority: rawDisplayProperties.priority !== false,
      start_date: rawDisplayProperties.start_date !== false,
      due_date: rawDisplayProperties.due_date !== false,
    },
    published_at: typeof raw.published_at === "string" ? raw.published_at : null,
    read_only: true,
  };
}

function parsePublishedViewItem(raw: unknown): IPublishedViewItem | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.id !== "string" || typeof raw.name !== "string" || typeof raw.sequence_id !== "number") {
    return null;
  }

  const rawPriority = typeof raw.priority === "string" && PRIORITY_SET.has(raw.priority) ? raw.priority : "none";
  const rawStateGroup =
    typeof raw.state_group === "string" && STATE_GROUP_SET.has(raw.state_group)
      ? (raw.state_group as TPublishedViewStateGroup)
      : null;

  return {
    id: raw.id,
    name: raw.name,
    sequence_id: raw.sequence_id,
    priority: rawPriority as TPublishedViewPriority,
    state_group: rawStateGroup,
    start_date: typeof raw.start_date === "string" ? raw.start_date : null,
    target_date: typeof raw.target_date === "string" ? raw.target_date : null,
  };
}

export function parsePublishedViewIssuesPage(raw: unknown): IPublishedViewIssuesPage {
  if (!isPlainObject(raw) || !Array.isArray(raw.results)) {
    throw new PublishedViewHttpError(500, "Invalid published view issues response");
  }

  const results: IPublishedViewItem[] = [];
  for (const entry of raw.results) {
    const parsed = parsePublishedViewItem(entry);
    if (parsed) results.push(parsed);
  }

  const nextCursor = typeof raw.next_cursor === "string" && raw.next_cursor.length > 0 ? raw.next_cursor : null;
  const nextPageResults = raw.next_page_results === true;
  const totalResults =
    typeof raw.total_results === "number" && Number.isFinite(raw.total_results) ? raw.total_results : null;

  return {
    results,
    next_cursor: nextCursor,
    next_page_results: nextPageResults,
    total_results: totalResults,
  };
}

function getBaseApiUrl(): string {
  return (API_BASE_URL || "").replace(/\/+$/, "");
}

async function fetchPublicSnapshotJson(url: string, signal?: AbortSignal): Promise<unknown> {
  const response = await fetch(url, {
    method: "GET",
    credentials: "omit",
    cache: "no-store",
    headers: {
      Accept: "application/json",
    },
    signal,
  });

  if (!response.ok) {
    throw new PublishedViewHttpError(response.status, `Request failed with status ${response.status}`);
  }

  return response.json();
}

export async function fetchPublishedViewMeta(anchor: string, signal?: AbortSignal): Promise<IPublishedViewMeta> {
  if (!isValidPublishedViewAnchor(anchor)) {
    throw new PublishedViewHttpError(404, "Invalid published view anchor");
  }

  const url = `${getBaseApiUrl()}/api/public/anchor/${encodeURIComponent(anchor)}/view/meta/`;
  const data = await fetchPublicSnapshotJson(url, signal);
  return parsePublishedViewMeta(data);
}

export async function fetchPublishedViewIssues(
  anchor: string,
  options: {
    perPage?: number;
    cursor?: string | null;
    signal?: AbortSignal;
  } = {}
): Promise<IPublishedViewIssuesPage> {
  if (!isValidPublishedViewAnchor(anchor)) {
    throw new PublishedViewHttpError(404, "Invalid published view anchor");
  }

  const rawPerPage = options.perPage ?? DEFAULT_PUBLISHED_VIEW_PER_PAGE;
  const perPage = Math.min(100, Math.max(1, Math.trunc(Number.isFinite(rawPerPage) ? rawPerPage : 50)));
  const searchParams = new URLSearchParams();
  searchParams.set("per_page", String(perPage));
  if (typeof options.cursor === "string" && options.cursor.trim().length > 0) {
    searchParams.set("cursor", options.cursor.trim());
  }

  const url = `${getBaseApiUrl()}/api/public/anchor/${encodeURIComponent(anchor)}/view/issues/?${searchParams.toString()}`;
  const data = await fetchPublicSnapshotJson(url, options.signal);
  return parsePublishedViewIssuesPage(data);
}
