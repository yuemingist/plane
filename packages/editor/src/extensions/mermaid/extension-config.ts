/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { Node } from "@tiptap/core";
import { canWriteSchemaV2 } from "../schema-v2";
// constants
import { CORE_EXTENSIONS } from "@/constants/extension";
// local imports
import {
  blockIdentityHTML,
  clampTextLength,
  isSafeMermaidSource,
  MAX_MERMAID_CODE_LENGTH,
} from "../advanced-block-utils";

export const DEFAULT_MERMAID_CODE = "graph TD\n  A[Start] --> B[Next step]";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    mermaidComponent: {
      insertMermaid: (code?: string) => ReturnType;
    };
  }
}

export const MermaidExtensionConfig = Node.create({
  name: CORE_EXTENSIONS.MERMAID,
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,
  isolating: true,

  addAttributes() {
    return {
      code: {
        default: DEFAULT_MERMAID_CODE,
        parseHTML: (element) =>
          clampTextLength(element.getAttribute("data-code") ?? element.textContent ?? "", MAX_MERMAID_CODE_LENGTH),
        renderHTML: (attributes) => ({
          "data-code": clampTextLength(attributes.code, MAX_MERMAID_CODE_LENGTH),
        }),
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'div[data-type="mermaid"]',
      },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    const safeCode = clampTextLength(node.attrs.code, MAX_MERMAID_CODE_LENGTH);
    return [
      "div",
      {
        ...blockIdentityHTML(HTMLAttributes),
        "data-type": "mermaid",
        "data-code": HTMLAttributes["data-code"] ?? safeCode,
        class: "editor-mermaid-block",
      },
      ["pre", { class: "editor-mermaid-source" }, ["code", safeCode]],
    ];
  },

  addCommands() {
    return {
      insertMermaid:
        (code = DEFAULT_MERMAID_CODE) =>
        ({ commands, editor }) => {
          if (!canWriteSchemaV2(editor) || !isSafeMermaidSource(code)) return false;
          return commands.insertContent({
            type: this.name,
            attrs: {
              code: clampTextLength(code, MAX_MERMAID_CODE_LENGTH, DEFAULT_MERMAID_CODE),
            },
          });
        },
    };
  },

  addStorage() {
    return {
      markdown: {
        serialize(state: any, node: any) {
          const safeCode = clampTextLength(node.attrs.code, MAX_MERMAID_CODE_LENGTH);
          state.write(`\n\`\`\`mermaid\n${safeCode}\n\`\`\`\n`);
        },
        parse: {},
      },
    };
  },
});
