/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { Node } from "@tiptap/core";
import { v4 as uuidv4 } from "uuid";
import { sanitizeAssetId, sanitizeBlockId } from "../advanced-block-utils";
import { opaqueEmbedAttributes, opaqueEmbedHTML } from "../opaque-embed/schema";
import { canWriteSchemaV2 } from "../schema-v2";
// constants
import { CORE_EXTENSIONS } from "@/constants/extension";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    pageEmbed: {
      insertOpaquePageEmbed: (props: { ref_id: string; block_id?: string | null; pos?: number }) => ReturnType;
    };
  }
}

export const PageEmbedExtensionConfig = Node.create({
  name: CORE_EXTENSIONS.PAGE_EMBED,
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes() {
    return opaqueEmbedAttributes("page");
  },

  parseHTML() {
    return [
      {
        tag: "page-embed-component",
      },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    return ["page-embed-component", opaqueEmbedHTML("page", node.attrs, HTMLAttributes), "Page reference"];
  },

  addCommands() {
    return {
      insertOpaquePageEmbed:
        ({ ref_id, block_id, pos }) =>
        ({ commands, editor }) => {
          if (!canWriteSchemaV2(editor) || !sanitizeAssetId(ref_id)) return false;
          const payload = {
            type: this.name,
            attrs: {
              ref_id,
              kind: "page" as const,
              block_id: sanitizeBlockId(block_id) ?? uuidv4(),
            },
          };
          if (typeof pos === "number") {
            return commands.insertContentAt(pos, payload);
          }
          return commands.insertContent(payload);
        },
    };
  },

  addStorage() {
    return {
      markdown: {
        serialize(state: { write: (value: string) => void }) {
          state.write("\\[Page\\]");
        },
        parse: {},
      },
    };
  },
});
