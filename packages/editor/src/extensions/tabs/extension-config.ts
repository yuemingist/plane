/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { canWriteSchemaV2 } from "../schema-v2";
import { Node } from "@tiptap/core";
// constants
import { CORE_EXTENSIONS } from "@/constants/extension";
// local imports
import {
  ALLOWED_COLUMN_CHILD_CONTENT,
  blockIdentityHTML,
  clampIntegerRange,
  clampTabIndex,
  MAX_TABS_COUNT,
  MIN_TABS_COUNT,
  sanitizeTabLabel,
} from "../advanced-block-utils";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    tabs: {
      insertTabs: (tabsCount?: number) => ReturnType;
    };
  }
}

export const TabExtensionConfig = Node.create({
  name: CORE_EXTENSIONS.TAB,
  content: ALLOWED_COLUMN_CHILD_CONTENT,
  isolating: true,
  defining: true,

  addAttributes() {
    return {
      label: {
        default: "1",
        parseHTML: (element) => sanitizeTabLabel(element.getAttribute("data-label")),
        renderHTML: (attributes) => ({
          "data-label": sanitizeTabLabel(attributes.label),
        }),
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'div[data-type="tab"]',
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      {
        ...blockIdentityHTML(HTMLAttributes),
        "data-type": "tab",
        "data-label": HTMLAttributes["data-label"],
        class: "editor-tab-panel",
      },
      0,
    ];
  },

  addStorage() {
    return {
      markdown: {
        serialize(state: any, node: any) {
          const safeLabel = sanitizeTabLabel(node.attrs.label);
          state.write(`### ${safeLabel}\n\n`);
          state.renderContent(node);
          state.write("\n");
        },
        parse: {},
      },
    };
  },
});

export const TabsExtensionConfig = Node.create({
  name: CORE_EXTENSIONS.TABS,
  group: "block",
  content: `tab{${MIN_TABS_COUNT},${MAX_TABS_COUNT}}`,
  isolating: true,
  defining: true,

  addAttributes() {
    return {
      activeIndex: {
        default: 0,
        parseHTML: (element) => clampTabIndex(element.getAttribute("data-active-index")),
        renderHTML: (attributes) => ({
          "data-active-index": String(clampTabIndex(attributes.activeIndex)),
        }),
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'div[data-type="tabs"]',
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      {
        ...blockIdentityHTML(HTMLAttributes),
        "data-type": "tabs",
        "data-active-index": HTMLAttributes["data-active-index"],
        class: "editor-tabs-block",
      },
      0,
    ];
  },

  addCommands() {
    return {
      insertTabs:
        (tabsCount = MIN_TABS_COUNT) =>
        ({ commands, editor }) => {
          if (!canWriteSchemaV2(editor)) return false;
          const count = clampIntegerRange(tabsCount, MIN_TABS_COUNT, MAX_TABS_COUNT, MIN_TABS_COUNT);
          const children = Array.from({ length: count }, (_unused, index) => ({
            type: CORE_EXTENSIONS.TAB,
            attrs: { label: String(index + 1) },
            content: [{ type: CORE_EXTENSIONS.PARAGRAPH }],
          }));
          return commands.insertContent({
            type: this.name,
            attrs: { activeIndex: 0 },
            content: children,
          });
        },
    };
  },

  addStorage() {
    return {
      markdown: {
        serialize(state: any, node: any) {
          node.forEach((child: any, _offset: number, index: number) => {
            if (index > 0) state.write("\n");
            state.render(child, node, index);
          });
        },
        parse: {},
      },
    };
  },
});
