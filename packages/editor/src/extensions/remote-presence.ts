/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { HocuspocusProvider } from "@hocuspocus/provider";
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { TWikiPresenceEntry } from "@plane/types";
import {
  encodeLocalCursor,
  extractAwarenessPresenceList,
  hexColorToRgba,
  resolveRemoteCursorRanges,
  sanitizePresenceColor,
} from "@/helpers/presence";

const CURSOR_PUBLISH_THROTTLE_MS = 100;

export type TRemotePresenceOptions = {
  provider: HocuspocusProvider | null;
  enabled: boolean;
  mode: "viewer" | "editor";
};

export const remotePresencePluginKey = new PluginKey<DecorationSet>("planeRemotePresence");

function buildRemotePresenceDecorations(
  state: EditorState,
  entries: TWikiPresenceEntry[],
  localClientId: number | undefined
): DecorationSet {
  const ranges = resolveRemoteCursorRanges(state, entries, localClientId);
  if (ranges.length === 0) return DecorationSet.empty;

  const decorations: Decoration[] = [];
  for (const item of ranges) {
    const color = sanitizePresenceColor(item.user.color);
    const labelName = item.user.name || "Collaborator";

    if (item.from < item.to) {
      decorations.push(
        Decoration.inline(item.from, item.to, {
          class: "plane-remote-selection",
          style: `background-color: ${hexColorToRgba(color, 0.2)};`,
        })
      );
    }

    decorations.push(
      Decoration.widget(
        item.headPos,
        (view) => {
          const document = view.dom.ownerDocument;
          const caret = document.createElement("span");
          caret.className = "plane-remote-caret";
          caret.style.borderColor = color;
          caret.setAttribute("data-client-id", String(item.clientId));

          const label = document.createElement("span");
          label.className = "plane-remote-caret-label";
          label.style.backgroundColor = color;
          label.textContent = labelName;
          caret.appendChild(label);
          return caret;
        },
        {
          side: 1,
          key: `plane-remote-caret-${item.clientId}`,
        }
      )
    );
  }

  return DecorationSet.create(state.doc, decorations);
}

/**
 * Renders server-projected Protocol 2 remote editor cursors/selections via ProseMirror Decorations
 * without requiring @tiptap/extension-collaboration-cursor. Only emits `{ cursor }` from editors.
 */
export const RemotePresenceExtension = Extension.create<TRemotePresenceOptions>({
  name: "remotePresence",

  addOptions() {
    return {
      provider: null,
      enabled: false,
      mode: "viewer",
    };
  },

  addProseMirrorPlugins() {
    const extensionOptions = this.options;

    return [
      new Plugin<DecorationSet>({
        key: remotePresencePluginKey,
        state: {
          init: (_config, state) => {
            if (!extensionOptions.enabled || !extensionOptions.provider?.awareness) {
              return DecorationSet.empty;
            }
            const entries = extractAwarenessPresenceList(extensionOptions.provider.awareness);
            return buildRemotePresenceDecorations(state, entries, extensionOptions.provider.awareness.clientID);
          },
          apply: (tr: Transaction, prev: DecorationSet, _oldState: EditorState, newState: EditorState) => {
            const meta = tr.getMeta(remotePresencePluginKey) as { refresh?: boolean; clear?: boolean } | undefined;
            if (meta?.clear || !extensionOptions.enabled || !extensionOptions.provider?.awareness) {
              return DecorationSet.empty;
            }
            if (meta?.refresh || tr.docChanged) {
              const entries = extractAwarenessPresenceList(extensionOptions.provider.awareness);
              return buildRemotePresenceDecorations(newState, entries, extensionOptions.provider.awareness.clientID);
            }
            return prev.map(tr.mapping, tr.doc);
          },
        },
        props: {
          decorations(state) {
            return remotePresencePluginKey.getState(state) ?? DecorationSet.empty;
          },
        },
        view(editorView) {
          const provider = extensionOptions.provider;
          const awareness = provider?.awareness;
          let throttleTimer: ReturnType<typeof setTimeout> | undefined;
          let lastPublishTime = 0;
          let lastCursor: { anchor: string; head: string } | null = null;
          let refreshQueued = false;
          let disposed = false;
          let focused = editorView.hasFocus();

          const publishCursorState = (cursor: typeof lastCursor) => {
            if (!awareness || disposed) return;
            if (lastCursor?.anchor === cursor?.anchor && lastCursor?.head === cursor?.head) return;
            lastCursor = cursor;
            awareness.setLocalState({ cursor });
          };

          const canPublish = () =>
            !disposed &&
            !editorView.isDestroyed &&
            focused &&
            editorView.editable &&
            provider?.isSynced &&
            extensionOptions.enabled &&
            extensionOptions.mode === "editor";

          const flushLocalCursor = () => {
            if (!canPublish()) {
              publishCursorState(null);
              return;
            }
            publishCursorState(encodeLocalCursor(editorView.state, editorView.state.selection));
          };

          const handleAwarenessChange = () => {
            if (refreshQueued || disposed || !extensionOptions.enabled) return;
            // Awareness may fire while PM is applying a selection or Yjs transaction.
            refreshQueued = true;
            queueMicrotask(() => {
              refreshQueued = false;
              if (disposed || editorView.isDestroyed) return;
              editorView.dispatch(editorView.state.tr.setMeta(remotePresencePluginKey, { refresh: true }));
            });
          };

          const scheduleCursor = () => {
            clearTimeout(throttleTimer);
            if (!canPublish()) {
              publishCursorState(null);
              return;
            }
            const elapsed = Date.now() - lastPublishTime;
            // Wait until native focus/selection and Yjs binding updates have been applied.
            throttleTimer = setTimeout(
              () => {
                lastPublishTime = Date.now();
                flushLocalCursor();
              },
              Math.max(0, CURSOR_PUBLISH_THROTTLE_MS - elapsed)
            );
          };

          const handleFocus = () => {
            focused = true;
            scheduleCursor();
          };
          const handleBlur = () => {
            focused = false;
            clearTimeout(throttleTimer);
            publishCursorState(null);
          };
          const handleSynced = () => {
            handleAwarenessChange();
            scheduleCursor();
          };

          awareness?.on("change", handleAwarenessChange);
          provider?.on("synced", handleSynced);
          editorView.dom.addEventListener("focus", handleFocus);
          editorView.dom.addEventListener("blur", handleBlur);
          if (focused) scheduleCursor();

          return {
            update(view, prevState) {
              if (!view.editable) {
                clearTimeout(throttleTimer);
                publishCursorState(null);
                return;
              }
              if (!prevState.selection.eq(view.state.selection) || prevState.doc !== view.state.doc) scheduleCursor();
            },
            destroy() {
              handleBlur();
              disposed = true;
              editorView.dom.removeEventListener("focus", handleFocus);
              editorView.dom.removeEventListener("blur", handleBlur);
              provider?.off("synced", handleSynced);
              awareness?.off("change", handleAwarenessChange);
            },
          };
        },
      }),
    ];
  },
});
