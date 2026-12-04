/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { isNodeSelection } from "@tiptap/core";
import type { Editor } from "@tiptap/core";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  absolutePositionToRelativePosition,
  relativePositionToAbsolutePosition,
  ySyncPluginKey,
} from "@tiptap/y-tiptap";
import * as Y from "yjs";
// plane types
import type { TPageCommentSelection } from "@plane/types";

const MAX_QUOTE_CHARS = 1000;
const MAX_CONTEXT_CHARS = 64;
const MAX_RELPOS_BYTES = 512;

export type TInlineCommentCaptureFailureReason =
  | "empty_selection"
  | "non_text"
  | "cross_block"
  | "missing_block_id"
  | "not_synced"
  | "anchor_too_large";

export type TInlineCommentCaptureResult =
  | {
      ok: true;
      selection: TPageCommentSelection;
    }
  | {
      ok: false;
      reason: TInlineCommentCaptureFailureReason;
    };

export type TInlineCommentAnchorInput = {
  from: string;
  to: string;
  block_id: string;
  quote: string;
  prefix?: string;
  suffix?: string;
  state?: "attached" | "orphaned";
};

export function encodeUint8ToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeBase64UrlToUint8(encoded: string): Uint8Array | null {
  if (!encoded || typeof encoded !== "string") return null;
  try {
    const normalized = encoded.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function findBlockIdAtDepth(doc: ProseMirrorNode, pos: number): string | null {
  const $pos = doc.resolve(pos);
  for (let depth = $pos.depth; depth >= 1; depth--) {
    const node = $pos.node(depth);
    const blockId = node.attrs?.id;
    if (typeof blockId === "string" && blockId.trim().length > 0) {
      return blockId;
    }
  }
  return null;
}

function findNodePosByBlockId(doc: ProseMirrorNode, blockId: string): { node: ProseMirrorNode; pos: number } | null {
  let match: { node: ProseMirrorNode; pos: number } | null = null;
  doc.descendants((node, pos) => {
    if (match) return false;
    if (node.attrs?.id === blockId) {
      match = { node, pos };
      return false;
    }
    return true;
  });
  return match;
}

function sliceUnicode(text: string, start: number, end?: number): string {
  return Array.from(text).slice(start, end).join("");
}

function getTextblockPosMap(
  textblock: ProseMirrorNode,
  textblockStartPos: number
): {
  text: string;
  charToPmOffset: number[];
} {
  let text = "";
  const charToPmOffset: number[] = [];

  textblock.forEach((child, offset) => {
    if (child.isText && child.text) {
      for (let i = 0; i < child.text.length; i++) {
        text += child.text[i];
        charToPmOffset.push(textblockStartPos + offset + i);
      }
    } else if (child.isInline) {
      text += "\ufffc";
      charToPmOffset.push(textblockStartPos + offset);
    }
  });
  // Sentinel end offset
  charToPmOffset.push(textblockStartPos + textblock.content.size);

  return { text, charToPmOffset };
}

function tryUniqueTextFallbackInBlock(
  doc: ProseMirrorNode,
  anchor: TInlineCommentAnchorInput
): { from: number; to: number } | null {
  if (!anchor.block_id || !anchor.quote) return null;
  const target = findNodePosByBlockId(doc, anchor.block_id);
  if (!target) return null;

  const candidates: Array<{ from: number; to: number }> = [];
  const inspectTextblock = (node: ProseMirrorNode, contentStartPos: number) => {
    const { text, charToPmOffset } = getTextblockPosMap(node, contentStartPos);
    const needle = `${anchor.prefix ?? ""}${anchor.quote}${anchor.suffix ?? ""}`;
    const prefixLen = (anchor.prefix ?? "").length;

    let searchStart = 0;
    while (searchStart <= text.length - needle.length) {
      const idx = text.indexOf(needle, searchStart);
      if (idx === -1) break;
      const quoteStartChar = idx + prefixLen;
      const quoteEndChar = quoteStartChar + anchor.quote.length;
      const pmFrom = charToPmOffset[quoteStartChar];
      const pmTo = charToPmOffset[quoteEndChar];
      if (typeof pmFrom === "number" && typeof pmTo === "number" && pmFrom < pmTo) {
        candidates.push({ from: pmFrom, to: pmTo });
      }
      searchStart = idx + 1;
    }
  };

  if (target.node.isTextblock) {
    inspectTextblock(target.node, target.pos + 1);
  } else {
    target.node.descendants((child, relPos) => {
      if (child.isTextblock) {
        inspectTextblock(child, target.pos + 1 + relPos + 1);
        return false;
      }
      return true;
    });
  }

  return candidates.length === 1 ? candidates[0] : null;
}

/**
 * Captures a single-textblock inline comment anchor using Y.RelativePosition + UniqueID(data-id).
 */
export function captureInlineCommentSelection(editor: Editor, contentRevision = ""): TInlineCommentCaptureResult {
  const { state } = editor;
  const { selection } = state;

  if (selection.empty) {
    return { ok: false, reason: "empty_selection" };
  }
  if (isNodeSelection(selection)) {
    return { ok: false, reason: "non_text" };
  }

  const { $from, $to } = selection;
  if (!$from.parent.isTextblock || !$to.parent.isTextblock) {
    return { ok: false, reason: "non_text" };
  }
  if (!$from.sameParent($to)) {
    return { ok: false, reason: "cross_block" };
  }

  const blockId = findBlockIdAtDepth(state.doc, $from.pos);
  if (!blockId) {
    return { ok: false, reason: "missing_block_id" };
  }

  const beforeText = $from.parent.textBetween(0, $from.parentOffset, undefined, "\ufffc");
  const quoteText = $from.parent.textBetween($from.parentOffset, $to.parentOffset, undefined, "\ufffc");
  const afterText = $from.parent.textBetween($to.parentOffset, $from.parent.content.size, undefined, "\ufffc");

  if (quoteText.trim().length === 0) {
    return { ok: false, reason: "empty_selection" };
  }

  type TProsemirrorMapping = Parameters<typeof absolutePositionToRelativePosition>[2];

  const syncState = ySyncPluginKey.getState(state) as
    | { binding?: { type?: Y.XmlFragment; mapping?: TProsemirrorMapping } }
    | undefined;
  const binding = syncState?.binding;
  if (!binding?.type || !binding?.mapping) {
    return { ok: false, reason: "not_synced" };
  }

  const relFrom = absolutePositionToRelativePosition($from.pos, binding.type, binding.mapping);
  const relTo = absolutePositionToRelativePosition($to.pos, binding.type, binding.mapping);
  const fromBytes = Y.encodeRelativePosition(relFrom);
  const toBytes = Y.encodeRelativePosition(relTo);

  if (fromBytes.byteLength > MAX_RELPOS_BYTES || toBytes.byteLength > MAX_RELPOS_BYTES) {
    return { ok: false, reason: "anchor_too_large" };
  }

  const quote = sliceUnicode(quoteText, 0, MAX_QUOTE_CHARS);
  const prefix = sliceUnicode(beforeText, -MAX_CONTEXT_CHARS);
  const suffix = sliceUnicode(afterText, 0, MAX_CONTEXT_CHARS);

  return {
    ok: true,
    selection: {
      revision: contentRevision,
      from: encodeUint8ToBase64Url(fromBytes),
      to: encodeUint8ToBase64Url(toBytes),
      block_id: blockId,
      quote,
      ...(prefix ? { prefix } : {}),
      ...(suffix ? { suffix } : {}),
    },
  };
}

/**
 * Resolves a stored inline anchor back into ProseMirror [from, to] coordinates.
 */
export function resolveInlineCommentRange(
  editor: Editor,
  anchor: TInlineCommentAnchorInput,
  requireExact = false
): { from: number; to: number; status: "attached" | "orphaned" } | null {
  const { state } = editor;
  const { doc } = state;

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

  if (binding?.doc && binding?.type && binding?.mapping) {
    const fromBytes = decodeBase64UrlToUint8(anchor.from);
    const toBytes = decodeBase64UrlToUint8(anchor.to);
    if (fromBytes && toBytes) {
      try {
        const relFrom = Y.decodeRelativePosition(fromBytes);
        const relTo = Y.decodeRelativePosition(toBytes);
        const absFrom = relativePositionToAbsolutePosition(binding.doc, binding.type, relFrom, binding.mapping);
        const absTo = relativePositionToAbsolutePosition(binding.doc, binding.type, relTo, binding.mapping);
        if (absFrom !== null && absTo !== null && absFrom < absTo && absTo <= doc.content.size) {
          const $from = doc.resolve(absFrom);
          const $to = doc.resolve(absTo);
          if ($from.sameParent($to) && $from.parent.isTextblock) {
            const currentBlockId = findBlockIdAtDepth(doc, absFrom);
            const currentText = doc.textBetween(absFrom, absTo, undefined, "\ufffc");
            const matches = requireExact
              ? currentBlockId === anchor.block_id && currentText === anchor.quote
              : currentText.length > 0 && (!anchor.block_id || !currentBlockId || currentBlockId === anchor.block_id);
            if (matches) {
              return { from: absFrom, to: absTo, status: "attached" };
            }
          }
        }
      } catch {
        // Fall through to stable-block text fallback
      }
    }
  }

  const fallback = requireExact ? null : tryUniqueTextFallbackInBlock(doc, anchor);
  if (fallback) {
    return { ...fallback, status: "attached" };
  }

  return null;
}
