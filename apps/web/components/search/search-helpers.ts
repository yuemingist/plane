/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { TAdvancedSearchEntity } from "@plane/types";

export const ADVANCED_SEARCH_ENTITIES: readonly TAdvancedSearchEntity[] = [
  "all",
  "issue",
  "project",
  "page",
  "comment",
  "cycle",
  "module",
  "issue_view",
  "intake",
] as const;

export const MAX_SEARCH_QUERY_LENGTH = 200;
export const MAX_SEARCH_TOKENS = 5;

export function normalizeSearchInput(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .replace(/\u3000/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function tokenizeSearchQuery(normalizedQuery: string): string[] {
  if (!normalizedQuery) return [];
  return normalizedQuery.split(" ").filter(Boolean).slice(0, MAX_SEARCH_TOKENS);
}

export function parseSearchEntity(raw: string | null | undefined): TAdvancedSearchEntity {
  if (raw && (ADVANCED_SEARCH_ENTITIES as readonly string[]).includes(raw)) {
    return raw as TAdvancedSearchEntity;
  }
  return "all";
}

export function parseSearchProjects(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

export function buildSearchParams(params: {
  q: string;
  entity: TAdvancedSearchEntity;
  projects: string[];
}): URLSearchParams {
  const next = new URLSearchParams();
  const normalizedQ = normalizeSearchInput(params.q);
  if (normalizedQ) {
    next.set("q", normalizedQ);
  }
  if (params.entity && params.entity !== "all") {
    next.set("entity", params.entity);
  }
  if (params.projects.length > 0) {
    next.set("projects", params.projects.join(","));
  }
  return next;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export type HighlightSegment = {
  text: string;
  highlighted: boolean;
};

export function splitHighlightSegments(text: string, tokens: string[]): HighlightSegment[] {
  if (!text) return [];
  const uniqueTokens = Array.from(new Set(tokens.map((t) => t.trim()).filter(Boolean)));
  if (uniqueTokens.length === 0) {
    return [{ text, highlighted: false }];
  }

  // Prefer longer tokens first so overlapping prefixes highlight cleanly.
  const sorted: string[] = [];
  for (const token of uniqueTokens) {
    const insertAt = sorted.findIndex((existing) => token.length > existing.length);
    if (insertAt === -1) {
      sorted.push(token);
    } else {
      sorted.splice(insertAt, 0, token);
    }
  }
  const pattern = new RegExp(`(${sorted.map(escapeRegExp).join("|")})`, "gi");

  const segments: HighlightSegment[] = [];
  let lastIndex = 0;
  for (const match of text.matchAll(pattern)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      segments.push({ text: text.slice(lastIndex, idx), highlighted: false });
    }
    const matchedText = match[0];
    if (matchedText) {
      segments.push({ text: matchedText, highlighted: true });
    }
    lastIndex = idx + matchedText.length;
  }
  if (lastIndex < text.length) {
    segments.push({ text: text.slice(lastIndex), highlighted: false });
  }
  return segments;
}
