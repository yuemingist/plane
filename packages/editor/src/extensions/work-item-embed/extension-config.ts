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
    workItemEmbed: {
      insertOpaqueWorkItemEmbed: (props: { ref_id: string; block_id?: string | null; pos?: number }) => ReturnType;
    };
  }
}

export const WorkItemEmbedExtensionConfig = Node.create({
  name: CORE_EXTENSIONS.WORK_ITEM_EMBED,
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes() {
    return opaqueEmbedAttributes("issue");
  },

  parseHTML() {
    return [
      {
        tag: "issue-embed-component",
      },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    return ["issue-embed-component", opaqueEmbedHTML("issue", node.attrs, HTMLAttributes), "Work item reference"];
  },

  addCommands() {
    return {
      insertOpaqueWorkItemEmbed:
        ({ ref_id, block_id, pos }) =>
        ({ commands, editor }) => {
          if (!canWriteSchemaV2(editor) || !sanitizeAssetId(ref_id)) return false;
          const payload = {
            type: this.name,
            attrs: {
              ref_id,
              kind: "issue" as const,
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
          state.write("\\[Work item\\]");
        },
        parse: {},
      },
    };
  },
});
