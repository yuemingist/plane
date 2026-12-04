/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { EventEmitter } from "node:events";
import type { HocuspocusProvider } from "@hocuspocus/provider";
import { Editor } from "@tiptap/core";
import { Collaboration } from "@tiptap/extension-collaboration";
import { StarterKit } from "@tiptap/starter-kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { TWikiPresenceEntry } from "@plane/types";
import { deduplicatePresenceByUser, encodeLocalCursor, parsePresenceEnvelope } from "@/helpers/presence";
import { RemotePresenceExtension, remotePresencePluginKey } from "../remote-presence";

class FakeAwareness extends EventEmitter {
  clientID = 100;
  private states = new Map<number, Record<string, unknown>>();
  localStatesWritten: Array<Record<string, unknown>> = [];

  getStates() {
    return this.states;
  }

  setLocalState(state: Record<string, unknown>) {
    this.localStatesWritten.push(state);
    this.states.set(this.clientID, state);
  }

  setRemoteState(clientId: number, state: Record<string, unknown>) {
    this.states.set(clientId, state);
    this.emit("change", { added: [clientId], updated: [], removed: [] });
  }

  removeRemoteState(clientId: number) {
    this.states.delete(clientId);
    this.emit("change", { added: [], updated: [], removed: [clientId] });
  }
}

describe("C02 presence helpers & RemotePresenceExtension", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    vi.useRealTimers();
    while (cleanups.length > 0) {
      cleanups.pop()?.();
    }
  });

  it("validates server-projected presence envelopes, forces viewer cursor null, and deduplicates by user ID", () => {
    expect(parsePresenceEnvelope({ user: { id: "spoof" } }, 1)).toBeNull();

    const viewer = parsePresenceEnvelope(
      {
        v: 1,
        client_id: 10,
        clock: 5,
        mode: "viewer",
        user: { id: "u1", name: "Alice", avatar_url: "javascript:alert(1)", color: "red;position:fixed" },
        cursor: { anchor: "AA", head: "BB" },
      },
      10
    );
    expect(viewer).toEqual({
      v: 1,
      client_id: 10,
      clock: 5,
      mode: "viewer",
      user: { id: "u1", name: "Alice", avatar_url: null, color: "#64748b" },
      cursor: null,
    });

    const entries: TWikiPresenceEntry[] = [
      viewer!,
      {
        v: 1,
        client_id: 11,
        clock: 6,
        mode: "editor",
        user: { id: "u1", name: "Alice", avatar_url: "/avatar/a.png", color: "#2563EB" },
        cursor: null,
      },
      {
        v: 1,
        client_id: 12,
        clock: 3,
        mode: "viewer",
        user: { id: "u2", name: "Bob", avatar_url: null, color: "#16A34A" },
        cursor: null,
      },
    ];
    const deduped = deduplicatePresenceByUser(entries);
    expect(deduped).toHaveLength(2);
    expect(deduped.find((e) => e.user.id === "u1")?.mode).toBe("editor");
  });

  it("publishes only {cursor} from editor mode and clears cursors on blur or viewer mode", () => {
    vi.useFakeTimers();
    const ydoc = new Y.Doc();
    const awareness = new FakeAwareness();
    const provider = Object.assign(new EventEmitter(), { awareness, isSynced: true }) as unknown as HocuspocusProvider;

    const editor = new Editor({
      editable: true,
      extensions: [
        StarterKit.configure({ undoRedo: false }),
        Collaboration.configure({ document: ydoc }),
        RemotePresenceExtension.configure({ provider, enabled: true, mode: "editor" }),
      ],
    });
    cleanups.push(() => {
      editor.destroy();
      ydoc.destroy();
    });

    editor.commands.setContent("<p>Collaborative cursor test text</p>");
    awareness.localStatesWritten.length = 0;

    expect(awareness.localStatesWritten).toEqual([]);
    editor.view.dom.dispatchEvent(new FocusEvent("focus"));
    vi.advanceTimersByTime(150);
    editor.commands.setTextSelection({ from: 2, to: 10 });
    vi.advanceTimersByTime(150);

    const lastCursorWrite = awareness.localStatesWritten.at(-1);
    expect(lastCursorWrite).toBeDefined();
    expect(Object.keys(lastCursorWrite ?? {})).toEqual(["cursor"]);
    expect(lastCursorWrite?.cursor).toMatchObject({
      anchor: expect.any(String),
      head: expect.any(String),
    });

    editor.commands.setTextSelection({ from: 3, to: 12 });
    editor.view.dom.dispatchEvent(new FocusEvent("blur"));
    vi.advanceTimersByTime(500);
    expect(awareness.localStatesWritten.at(-1)).toEqual({ cursor: null });
  });

  it("renders ProseMirror Decorations for remote editor cursors/selections and removes them when client leaves", async () => {
    const ydoc = new Y.Doc();
    const awareness = new FakeAwareness();
    const provider = Object.assign(new EventEmitter(), { awareness, isSynced: true }) as unknown as HocuspocusProvider;

    const editor = new Editor({
      editable: false,
      extensions: [
        StarterKit.configure({ undoRedo: false }),
        Collaboration.configure({ document: ydoc }),
        RemotePresenceExtension.configure({ provider, enabled: true, mode: "viewer" }),
      ],
    });
    cleanups.push(() => {
      editor.destroy();
      ydoc.destroy();
    });

    editor.commands.setContent("<p>Collaborative presence target line</p>");
    // Viewer must never emit a cursor
    expect(awareness.localStatesWritten.every((s) => s.cursor === null)).toBe(true);

    // Encode a valid remote selection from positions 2..15
    editor.commands.setTextSelection({ from: 2, to: 15 });
    const remoteCursor = encodeLocalCursor(editor.state, editor.state.selection);
    expect(remoteCursor).not.toBeNull();

    awareness.setRemoteState(202, {
      v: 1,
      client_id: 202,
      clock: 1,
      mode: "editor",
      user: { id: "user-remote", name: "Carol", avatar_url: null, color: "#E11D48" },
      cursor: remoteCursor,
    });

    await Promise.resolve();
    const decoSet = remotePresencePluginKey.getState(editor.state);
    expect(decoSet?.find()).toHaveLength(2); // 1 inline selection + 1 caret widget

    awareness.removeRemoteState(202);
    await Promise.resolve();
    expect(remotePresencePluginKey.getState(editor.state)?.find()).toHaveLength(0);
  });
});
