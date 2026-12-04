/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { Editor } from "@tiptap/core";
import { Collaboration } from "@tiptap/extension-collaboration";
import { StarterKit } from "@tiptap/starter-kit";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { UniqueID } from "@/extensions/unique-id/extension";
import {
  captureInlineCommentSelection,
  decodeBase64UrlToUint8,
  encodeUint8ToBase64Url,
  resolveInlineCommentRange,
} from "../inline-comment-anchor";

function createCollaborativeTestEditor() {
  const ydoc = new Y.Doc();
  let counter = 0;
  const editor = new Editor({
    extensions: [
      StarterKit.configure({
        undoRedo: false,
      }),
      UniqueID.configure({
        types: ["paragraph"],
        attributeName: "id",
        generateUniqueID: () => `blk-${++counter}`,
      }),
      Collaboration.configure({
        document: ydoc,
      }),
    ],
  });

  editor.commands.setContent(
    '<p data-id="blk-1">Hello collaborative world from Plane</p><p data-id="blk-2">Second paragraph</p>'
  );

  return { editor, ydoc };
}

describe("inline-comment-anchor", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
  });

  it("encodes and decodes Uint8Array cleanly as base64url without padding", () => {
    const bytes = new Uint8Array([0, 1, 2, 250, 251, 255]);
    const encoded = encodeUint8ToBase64Url(bytes);
    expect(encoded).not.toMatch(/[+/=]/);
    expect(Array.from(decodeBase64UrlToUint8(encoded) ?? [])).toEqual(Array.from(bytes));
  });

  it("captures a single-textblock Y.RelativePosition anchor and resolves it across edits", () => {
    const { editor, ydoc } = createCollaborativeTestEditor();
    cleanups.push(() => {
      editor.destroy();
      ydoc.destroy();
    });

    let targetFrom = 0;
    let targetTo = 0;
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text && node.text.includes("collaborative")) {
        const offset = node.text.indexOf("collaborative");
        targetFrom = pos + offset;
        targetTo = targetFrom + "collaborative".length;
        return false;
      }
      return true;
    });

    expect(targetFrom).toBeGreaterThan(0);
    editor.commands.setTextSelection({ from: targetFrom, to: targetTo });
    const captured = captureInlineCommentSelection(editor, "rev-42");

    expect(captured.ok).toBe(true);
    if (!captured.ok) return;

    expect(captured.selection.revision).toBe("rev-42");
    expect(captured.selection.quote).toBe("collaborative");
    expect(captured.selection.prefix).toBe("Hello ");
    expect(captured.selection.suffix).toBe(" world from Plane");
    expect(captured.selection.block_id).toBeTruthy();

    // Insert prefix text at the start of the first paragraph and ensure RelativePosition shifts with it
    editor.chain().insertContentAt(1, "Intro ").run();

    const resolved = resolveInlineCommentRange(editor, {
      ...captured.selection,
      state: "attached",
    });
    expect(resolved).not.toBeNull();
    expect(resolved?.status).toBe("attached");
    if (resolved) {
      expect(editor.state.doc.textBetween(resolved.from, resolved.to)).toBe("collaborative");
    }
  });

  it("rejects empty selections and cross-block selections", () => {
    const { editor, ydoc } = createCollaborativeTestEditor();
    cleanups.push(() => {
      editor.destroy();
      ydoc.destroy();
    });

    editor.commands.setTextSelection(3);
    expect(captureInlineCommentSelection(editor, "rev-1")).toEqual({
      ok: false,
      reason: "empty_selection",
    });

    const p1Start = 1;
    const p2Inside = editor.state.doc.content.size - 3;
    editor.commands.setTextSelection({ from: p1Start, to: p2Inside });
    expect(captureInlineCommentSelection(editor, "rev-1")).toEqual({
      ok: false,
      reason: "cross_block",
    });
  });

  it("falls back to unique quote+context match in block when relative bytes are stale, and returns null when orphaned", () => {
    const { editor, ydoc } = createCollaborativeTestEditor();
    cleanups.push(() => {
      editor.destroy();
      ydoc.destroy();
    });

    let blk1Id = "";
    editor.state.doc.descendants((node) => {
      if (node.type.name === "paragraph" && !blk1Id) {
        blk1Id = String(node.attrs.id);
        return false;
      }
      return true;
    });

    const fallbackResolved = resolveInlineCommentRange(editor, {
      from: "invalid-base64-url",
      to: "invalid-base64-url",
      block_id: blk1Id,
      quote: "world",
      prefix: "collaborative ",
      suffix: " from",
    });

    expect(fallbackResolved).not.toBeNull();
    if (fallbackResolved) {
      expect(editor.state.doc.textBetween(fallbackResolved.from, fallbackResolved.to)).toBe("world");
    }

    const orphanedResolved = resolveInlineCommentRange(editor, {
      from: "invalid-base64-url",
      to: "invalid-base64-url",
      block_id: blk1Id,
      quote: "nonexistent quote text",
    });
    expect(orphanedResolved).toBeNull();
  });
});
