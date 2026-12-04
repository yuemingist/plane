/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { MarkdownSerializerState } from "prosemirror-markdown";
import type { Node as PMNode } from "@tiptap/pm/model";
import { canWriteSchemaV2 } from "../schema-v2";
import { Node } from "@tiptap/core";
// constants
import { CORE_EXTENSIONS } from "@/constants/extension";
// local imports
import {
  ALLOWED_COLUMN_CHILD_CONTENT,
  blockIdentityHTML,
  clampColumnsCount,
  MAX_COLUMNS_COUNT,
  MIN_COLUMNS_COUNT,
} from "../advanced-block-utils";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    columns: {
      insertColumns: (columnsCount?: number) => ReturnType;
      addColumnToLayout: () => ReturnType;
      removeColumnFromLayout: () => ReturnType;
    };
  }
}

export const ColumnExtensionConfig = Node.create({
  name: CORE_EXTENSIONS.COLUMN,
  content: ALLOWED_COLUMN_CHILD_CONTENT,
  isolating: true,
  defining: true,

  parseHTML() {
    return [
      {
        tag: 'div[data-type="column"]',
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", { ...blockIdentityHTML(HTMLAttributes), "data-type": "column", class: "editor-column-block" }, 0];
  },

  addStorage() {
    return {
      markdown: {
        serialize(state: MarkdownSerializerState, node: PMNode) {
          state.renderContent(node);
        },
        parse: {},
      },
    };
  },
});

export const ColumnsExtensionConfig = Node.create({
  name: CORE_EXTENSIONS.COLUMNS,
  group: "block",
  content: `column{${MIN_COLUMNS_COUNT},${MAX_COLUMNS_COUNT}}`,
  isolating: true,
  defining: true,

  addAttributes() {
    return {
      columns: {
        default: MIN_COLUMNS_COUNT,
        parseHTML: (element) => clampColumnsCount(element.getAttribute("data-columns")),
        renderHTML: (attributes) => {
          const count = clampColumnsCount(attributes.columns);
          return {
            "data-columns": String(count),
          };
        },
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'div[data-type="columns"]',
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      {
        ...blockIdentityHTML(HTMLAttributes),
        "data-type": "columns",
        "data-columns": HTMLAttributes["data-columns"],
        class: "editor-columns-block",
      },
      0,
    ];
  },

  addCommands() {
    return {
      insertColumns:
        (columnsCount = MIN_COLUMNS_COUNT) =>
        ({ commands, editor }) => {
          if (!canWriteSchemaV2(editor)) return false;
          const count = clampColumnsCount(columnsCount);
          const children = Array.from({ length: count }, () => ({
            type: CORE_EXTENSIONS.COLUMN,
            content: [{ type: CORE_EXTENSIONS.PARAGRAPH }],
          }));
          return commands.insertContent({
            type: this.name,
            attrs: { columns: count },
            content: children,
          });
        },

      addColumnToLayout:
        () =>
        ({ state, tr, dispatch, editor }) => {
          if (!canWriteSchemaV2(editor)) return false;
          const { $from } = state.selection;
          for (let depth = $from.depth; depth >= 0; depth--) {
            const node = $from.node(depth);
            if (node.type.name === CORE_EXTENSIONS.COLUMNS) {
              if (node.childCount >= MAX_COLUMNS_COUNT) return false;
              const columnType = state.schema.nodes[CORE_EXTENSIONS.COLUMN];
              const paragraphType = state.schema.nodes[CORE_EXTENSIONS.PARAGRAPH];
              if (!columnType || !paragraphType) return false;
              const newColumn = columnType.create(null, paragraphType.create());
              const posAfterLast = $from.after(depth) - 1;
              if (dispatch) {
                tr.insert(posAfterLast, newColumn);
                tr.setNodeAttribute($from.before(depth), "columns", clampColumnsCount(node.childCount + 1));
                dispatch(tr);
              }
              return true;
            }
          }
          return false;
        },

      removeColumnFromLayout:
        () =>
        ({ state, tr, dispatch, editor }) => {
          if (!canWriteSchemaV2(editor)) return false;
          const { $from } = state.selection;
          for (let depth = $from.depth; depth >= 0; depth--) {
            const node = $from.node(depth);
            if (node.type.name === CORE_EXTENSIONS.COLUMNS) {
              if (node.childCount <= MIN_COLUMNS_COUNT) return false;
              const lastChild = node.lastChild;
              if (!lastChild) return false;
              const columnsEnd = $from.after(depth) - 1;
              const lastStart = columnsEnd - lastChild.nodeSize;
              if (dispatch) {
                tr.delete(lastStart, columnsEnd);
                tr.setNodeAttribute($from.before(depth), "columns", clampColumnsCount(node.childCount - 1));
                dispatch(tr);
              }
              return true;
            }
          }
          return false;
        },
    };
  },

  addStorage() {
    return {
      markdown: {
        serialize(state: MarkdownSerializerState, node: PMNode) {
          node.forEach((child, _offset, index) => {
            if (index > 0) state.write("\n---\n\n");
            state.render(child, node, index);
          });
        },
        parse: {},
      },
    };
  },
});
