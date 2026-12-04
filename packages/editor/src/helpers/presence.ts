/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { Node as ProseMirrorNode, ResolvedPos } from "@tiptap/pm/model";
import type { EditorState, Selection } from "@tiptap/pm/state";
import {
  absolutePositionToRelativePosition,
  relativePositionToAbsolutePosition,
  ySyncPluginKey,
} from "@tiptap/y-tiptap";
import * as Y from "yjs";
import type { TWikiPresenceCursor, TWikiPresenceEntry, TWikiPresenceUser } from "@plane/types";
import { decodeBase64UrlToUint8, encodeUint8ToBase64Url } from "./inline-comment-anchor";

const MAX_CURSOR_BYTES = 512;
const DEFAULT_PRESENCE_COLOR = "#64748b";
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

export type TResolvedRemotePresenceCursor = {
  clientId: number;
  user: TWikiPresenceUser;
  from: number;
  to: number;
  headPos: number;
};

type TAwarenessLike = {
  clientID?: number;
  getStates?: () => Map<number, Record<string, unknown>>;
};

export function sanitizePresenceColor(color: unknown): string {
  if (typeof color !== "string") return DEFAULT_PRESENCE_COLOR;
  const trimmed = color.trim();
  return HEX_COLOR_RE.test(trimmed) ? trimmed : DEFAULT_PRESENCE_COLOR;
}

export function sanitizePresenceAvatarUrl(url: unknown): string | null {
  if (typeof url !== "string") return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/") && !trimmed.startsWith("//")) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

export function hexColorToRgba(hex: string, alpha: number): string {
  const safe = sanitizePresenceColor(hex);
  const raw = safe.slice(1);
  let r = 100;
  let g = 116;
  let b = 139;
  if (raw.length === 3) {
    r = parseInt(raw[0] + raw[0], 16);
    g = parseInt(raw[1] + raw[1], 16);
    b = parseInt(raw[2] + raw[2], 16);
  } else if (raw.length >= 6) {
    r = parseInt(raw.slice(0, 2), 16);
    g = parseInt(raw.slice(2, 4), 16);
    b = parseInt(raw.slice(4, 6), 16);
  }
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Validates and parses a server-projected Protocol 2 awareness state entry.
 * Never trusts client-supplied arbitrary user metadata when schema validation fails.
 */
export function parsePresenceEnvelope(raw: unknown, fallbackClientId?: number): TWikiPresenceEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (obj.v !== 1) return null;

  const mode = obj.mode;
  if (mode !== "viewer" && mode !== "editor") return null;

  const clientId =
    typeof obj.client_id === "number" && Number.isFinite(obj.client_id)
      ? obj.client_id
      : typeof fallbackClientId === "number" && Number.isFinite(fallbackClientId)
        ? fallbackClientId
        : null;
  if (clientId === null) return null;

  const clock = typeof obj.clock === "number" && Number.isFinite(obj.clock) ? obj.clock : 0;

  const rawUser = obj.user;
  if (!rawUser || typeof rawUser !== "object") return null;
  const userObj = rawUser as Record<string, unknown>;
  if (typeof userObj.id !== "string" || !userObj.id) return null;
  if (typeof userObj.name !== "string") return null;

  let cursor: TWikiPresenceCursor | null = null;
  if (mode === "editor" && obj.cursor && typeof obj.cursor === "object") {
    const cursorObj = obj.cursor as Record<string, unknown>;
    if (typeof cursorObj.anchor === "string" && typeof cursorObj.head === "string") {
      const anchorBytes = decodeBase64UrlToUint8(cursorObj.anchor);
      const headBytes = decodeBase64UrlToUint8(cursorObj.head);
      if (
        anchorBytes &&
        headBytes &&
        anchorBytes.byteLength > 0 &&
        headBytes.byteLength > 0 &&
        anchorBytes.byteLength <= MAX_CURSOR_BYTES &&
        headBytes.byteLength <= MAX_CURSOR_BYTES
      ) {
        cursor = {
          anchor: cursorObj.anchor,
          head: cursorObj.head,
        };
      }
    }
  }

  return {
    v: 1,
    client_id: clientId,
    clock,
    mode,
    user: {
      id: userObj.id,
      name: userObj.name,
      avatar_url: sanitizePresenceAvatarUrl(userObj.avatar_url),
      color: sanitizePresenceColor(userObj.color),
    },
    cursor,
  };
}

export function extractAwarenessPresenceList(awareness: TAwarenessLike | null | undefined): TWikiPresenceEntry[] {
  if (!awareness?.getStates) return [];
  const entries: TWikiPresenceEntry[] = [];
  for (const [clientId, state] of awareness.getStates().entries()) {
    const parsed = parsePresenceEnvelope(state, clientId);
    if (parsed) entries.push(parsed);
  }
  return entries;
}

/**
 * Deduplicates server-projected presence entries by user ID for header avatar display.
 * When a user has multiple open tabs/connections, prefers an active editor connection and higher clock.
 */
export function deduplicatePresenceByUser(entries: TWikiPresenceEntry[]): TWikiPresenceEntry[] {
  const byUser = new Map<string, TWikiPresenceEntry>();
  for (const entry of entries) {
    const existing = byUser.get(entry.user.id);
    if (!existing) {
      byUser.set(entry.user.id, entry);
      continue;
    }
    const entryScore = entry.mode === "editor" ? 1 : 0;
    const existingScore = existing.mode === "editor" ? 1 : 0;
    if (entryScore > existingScore || (entryScore === existingScore && entry.clock >= existing.clock)) {
      byUser.set(entry.user.id, entry);
    }
  }
  return Array.from(byUser.values());
}

/**
 * Encodes the local editor selection as opaque Y.RelativePosition anchor/head bytes.
 * Returns null if selection is unavailable, unsynced, or exceeds payload limits.
 */
export function encodeLocalCursor(state: EditorState, selection: Selection): TWikiPresenceCursor | null {
  type TProsemirrorMapping = Parameters<typeof absolutePositionToRelativePosition>[2];
  const syncState = ySyncPluginKey.getState(state) as
    | { binding?: { type?: Y.XmlFragment; mapping?: TProsemirrorMapping } }
    | undefined;
  const binding = syncState?.binding;
  if (!binding?.type || !binding?.mapping) return null;

  try {
    const relAnchor = absolutePositionToRelativePosition(selection.anchor, binding.type, binding.mapping);
    const relHead = absolutePositionToRelativePosition(selection.head, binding.type, binding.mapping);
    const anchorBytes = Y.encodeRelativePosition(relAnchor);
    const headBytes = Y.encodeRelativePosition(relHead);
    if (anchorBytes.byteLength > MAX_CURSOR_BYTES || headBytes.byteLength > MAX_CURSOR_BYTES) {
      return null;
    }
    return {
      anchor: encodeUint8ToBase64Url(anchorBytes),
      head: encodeUint8ToBase64Url(headBytes),
    };
  } catch {
    return null;
  }
}

function clampPos(doc: ProseMirrorNode, pos: number): number {
  return Math.max(0, Math.min(pos, doc.content.size));
}

function resolveTextPosition(doc: ProseMirrorNode, pos: number): ResolvedPos | null {
  try {
    return doc.resolve(clampPos(doc, pos));
  } catch {
    return null;
  }
}

/**
 * Resolves remote editor cursors into bounded ProseMirror positions for Decoration rendering.
 * Never renders cursors for local client, viewers, or entries without valid Y.RelativePositions.
 */
export function resolveRemoteCursorRanges(
  state: EditorState,
  entries: TWikiPresenceEntry[],
  localClientId?: number
): TResolvedRemotePresenceCursor[] {
  const syncState = ySyncPluginKey.getState(state) as
    | {
        binding?: {
          doc?: Y.Doc;
          type?: Y.XmlFragment;
          mapping?: Parameters<typeof relativePositionToAbsolutePosition>[3];
        };
      }
    | undefined;
  const binding = syncState?.binding;
  if (!binding?.doc || !binding?.type || !binding?.mapping) return [];

  const resolved: TResolvedRemotePresenceCursor[] = [];
  for (const entry of entries) {
    if (localClientId !== undefined && entry.client_id === localClientId) continue;
    if (entry.mode !== "editor" || !entry.cursor) continue;

    const anchorBytes = decodeBase64UrlToUint8(entry.cursor.anchor);
    const headBytes = decodeBase64UrlToUint8(entry.cursor.head);
    if (!anchorBytes || !headBytes) continue;

    try {
      const relAnchor = Y.decodeRelativePosition(anchorBytes);
      const relHead = Y.decodeRelativePosition(headBytes);
      const absAnchor = relativePositionToAbsolutePosition(binding.doc, binding.type, relAnchor, binding.mapping);
      const absHead = relativePositionToAbsolutePosition(binding.doc, binding.type, relHead, binding.mapping);
      if (absAnchor === null || absHead === null) continue;

      const safeAnchor = resolveTextPosition(state.doc, absAnchor)?.pos;
      const safeHead = resolveTextPosition(state.doc, absHead)?.pos;
      if (safeAnchor === undefined || safeHead === undefined) continue;

      resolved.push({
        clientId: entry.client_id,
        user: entry.user,
        from: Math.min(safeAnchor, safeHead),
        to: Math.max(safeAnchor, safeHead),
        headPos: safeHead,
      });
    } catch {
      // Skip invalid or stale relative cursor bytes cleanly
    }
  }

  return resolved;
}
