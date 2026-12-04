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
import { blockIdentityHTML, clampTextLength, isSafeLatex, MAX_EQUATION_LATEX_LENGTH } from "../advanced-block-utils";

export const DEFAULT_BLOCK_LATEX = "E = mc^2";
export const DEFAULT_INLINE_LATEX = "x^2";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    equationBlock: {
      insertEquationBlock: (latex?: string) => ReturnType;
    };
    equationInline: {
      insertEquationInline: (latex?: string) => ReturnType;
    };
  }
}

export const EquationBlockExtensionConfig = Node.create({
  name: CORE_EXTENSIONS.EQUATION_BLOCK,
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,
  isolating: true,

  addAttributes() {
    return {
      latex: {
        default: DEFAULT_BLOCK_LATEX,
        parseHTML: (element) =>
          clampTextLength(element.getAttribute("data-latex") ?? element.textContent ?? "", MAX_EQUATION_LATEX_LENGTH),
        renderHTML: (attributes) => ({
          "data-latex": clampTextLength(attributes.latex, MAX_EQUATION_LATEX_LENGTH),
        }),
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'div[data-type="equation-block"]',
      },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    const safeLatex = clampTextLength(node.attrs.latex, MAX_EQUATION_LATEX_LENGTH);
    return [
      "div",
      {
        ...blockIdentityHTML(HTMLAttributes),
        "data-type": "equation-block",
        "data-latex": HTMLAttributes["data-latex"] ?? safeLatex,
        class: "editor-equation-block",
      },
      ["code", safeLatex],
    ];
  },

  addCommands() {
    return {
      insertEquationBlock:
        (latex = DEFAULT_BLOCK_LATEX) =>
        ({ commands, editor }) => {
          if (!canWriteSchemaV2(editor) || !isSafeLatex(latex)) return false;
          return commands.insertContent({
            type: this.name,
            attrs: {
              latex: clampTextLength(latex, MAX_EQUATION_LATEX_LENGTH, DEFAULT_BLOCK_LATEX),
            },
          });
        },
    };
  },

  addStorage() {
    return {
      markdown: {
        serialize(state: any, node: any) {
          const safeLatex = clampTextLength(node.attrs.latex, MAX_EQUATION_LATEX_LENGTH);
          state.write(`\n$$\n${safeLatex}\n$$\n`);
        },
        parse: {},
      },
    };
  },
});

export const EquationInlineExtensionConfig = Node.create({
  name: CORE_EXTENSIONS.EQUATION_INLINE,
  priority: 110,
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      latex: {
        default: DEFAULT_INLINE_LATEX,
        parseHTML: (element) =>
          clampTextLength(element.getAttribute("data-latex") ?? element.textContent ?? "", MAX_EQUATION_LATEX_LENGTH),
        renderHTML: (attributes) => ({
          "data-latex": clampTextLength(attributes.latex, MAX_EQUATION_LATEX_LENGTH),
        }),
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'span[data-type="equation-inline"]',
      },
    ];
  },

  renderHTML({ node, HTMLAttributes }) {
    const safeLatex = clampTextLength(node.attrs.latex, MAX_EQUATION_LATEX_LENGTH);
    return [
      "span",
      {
        ...blockIdentityHTML(HTMLAttributes),
        "data-type": "equation-inline",
        "data-latex": HTMLAttributes["data-latex"] ?? safeLatex,
        class: "editor-equation-inline",
      },
      ["code", safeLatex],
    ];
  },

  addCommands() {
    return {
      insertEquationInline:
        (latex = DEFAULT_INLINE_LATEX) =>
        ({ commands, editor }) => {
          if (!canWriteSchemaV2(editor) || !isSafeLatex(latex)) return false;
          return commands.insertContent({
            type: this.name,
            attrs: {
              latex: clampTextLength(latex, MAX_EQUATION_LATEX_LENGTH, DEFAULT_INLINE_LATEX),
            },
          });
        },
    };
  },

  addStorage() {
    return {
      markdown: {
        serialize(state: any, node: any) {
          const safeLatex = clampTextLength(node.attrs.latex, MAX_EQUATION_LATEX_LENGTH);
          state.write(`$${safeLatex}$`);
        },
        parse: {},
      },
    };
  },
});
