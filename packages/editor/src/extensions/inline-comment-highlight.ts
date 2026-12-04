/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { Extension } from "@tiptap/core";
import type { Editor } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
// helpers
import type { TInlineCommentAnchorInput } from "@/helpers/inline-comment-anchor";
import { resolveInlineCommentRange } from "@/helpers/inline-comment-anchor";

export type TInlineCommentHighlightItem = {
  id: string;
  state: "open" | "resolved";
  anchor: TInlineCommentAnchorInput;
};

export const inlineCommentHighlightPluginKey = new PluginKey<InlineCommentHighlightPluginState>(
  "inlineCommentHighlight"
);

type InlineCommentHighlightPluginState = {
  threads: TInlineCommentHighlightItem[];
  activeThreadId: string | null;
  decorations: DecorationSet;
};

type InlineCommentHighlightOptions = {
  onThreadClick?: (threadId: string) => void;
};

const META_SET_THREADS = "setInlineCommentThreads";
const META_SET_ACTIVE_THREAD = "setActiveInlineCommentThread";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    inlineCommentHighlight: {
      setInlineCommentHighlights: (threads: TInlineCommentHighlightItem[]) => ReturnType;
      setActiveInlineCommentThread: (threadId: string | null) => ReturnType;
    };
  }
}

function buildCommentDecorations(
  editor: Editor | null,
  threads: TInlineCommentHighlightItem[],
  activeThreadId: string | null
): DecorationSet {
  if (!editor || editor.isDestroyed || threads.length === 0) {
    return DecorationSet.empty;
  }

  const decorations: Decoration[] = [];
  for (const thread of threads) {
    if (thread.state === "resolved" && thread.id !== activeThreadId) continue;
    const resolved = resolveInlineCommentRange(editor, thread.anchor);
    if (!resolved) continue;
    const isActive = thread.id === activeThreadId;
    decorations.push(
      Decoration.inline(resolved.from, resolved.to, {
        class: isActive ? "plane-inline-comment-highlight is-active" : "plane-inline-comment-highlight",
        "data-comment-thread-id": thread.id,
      })
    );
  }

  return DecorationSet.create(editor.state.doc, decorations);
}

export const InlineCommentHighlightExtension = Extension.create<InlineCommentHighlightOptions>({
  name: "inlineCommentHighlight",

  addOptions() {
    return {
      onThreadClick: undefined,
    };
  },

  addCommands() {
    return {
      setInlineCommentHighlights:
        (threads) =>
        ({ tr, dispatch }) => {
          if (dispatch) {
            dispatch(tr.setMeta(META_SET_THREADS, threads));
          }
          return true;
        },
      setActiveInlineCommentThread:
        (threadId) =>
        ({ tr, dispatch }) => {
          if (dispatch) {
            dispatch(tr.setMeta(META_SET_ACTIVE_THREAD, threadId));
          }
          return true;
        },
    };
  },

  addProseMirrorPlugins() {
    return [
      new Plugin<InlineCommentHighlightPluginState>({
        key: inlineCommentHighlightPluginKey,
        state: {
          init: () => ({
            threads: [],
            activeThreadId: null,
            decorations: DecorationSet.empty,
          }),
          apply: (tr, prev) => {
            const nextThreads =
              (tr.getMeta(META_SET_THREADS) as TInlineCommentHighlightItem[] | undefined) ?? prev.threads;
            const nextActiveMeta = tr.getMeta(META_SET_ACTIVE_THREAD) as string | null | undefined;
            const nextActiveThreadId = nextActiveMeta !== undefined ? nextActiveMeta : prev.activeThreadId;
            const hasMetaUpdate =
              tr.getMeta(META_SET_THREADS) !== undefined || tr.getMeta(META_SET_ACTIVE_THREAD) !== undefined;

            if (!tr.docChanged && !hasMetaUpdate) {
              return prev;
            }

            return {
              threads: nextThreads,
              activeThreadId: nextActiveThreadId,
              decorations: buildCommentDecorations(this.editor, nextThreads, nextActiveThreadId),
            };
          },
        },
        props: {
          decorations(state) {
            return inlineCommentHighlightPluginKey.getState(state)?.decorations ?? DecorationSet.empty;
          },
          handleClick: (_view, _pos, event) => {
            const target = event.target as HTMLElement | null;
            const el = target?.closest?.("[data-comment-thread-id]");
            const threadId = el?.getAttribute("data-comment-thread-id");
            if (threadId) {
              this.options.onThreadClick?.(threadId);
              return true;
            }
            return false;
          },
        },
      }),
    ];
  },
});
