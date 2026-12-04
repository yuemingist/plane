/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { Extension } from "@tiptap/core";
import type { Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { CORE_EXTENSIONS } from "@/constants/extension";

export const SCHEMA_V2_COMMANDS = [
  "columns",
  "tabs",
  "attachment",
  "video",
  "mermaid",
  "equation",
  "equation-inline",
  "issue-embed",
  "page-embed",
] as const;

const schemaV2Types = new Set<string>([
  CORE_EXTENSIONS.COLUMNS,
  CORE_EXTENSIONS.COLUMN,
  CORE_EXTENSIONS.TABS,
  CORE_EXTENSIONS.TAB,
  CORE_EXTENSIONS.ATTACHMENT,
  CORE_EXTENSIONS.VIDEO,
  CORE_EXTENSIONS.MERMAID,
  CORE_EXTENSIONS.EQUATION_BLOCK,
  CORE_EXTENSIONS.EQUATION_INLINE,
  CORE_EXTENSIONS.WORK_ITEM_EMBED,
  CORE_EXTENSIONS.PAGE_EMBED,
]);

declare module "@tiptap/core" {
  interface Storage {
    schemaV2: { canWrite: boolean };
  }
}

export const canWriteSchemaV2 = (editor: Editor) =>
  !editor.isDestroyed && editor.isEditable && editor.storage.schemaV2?.canWrite === true;

function richNodes(doc: Node): Node[] {
  const nodes: Node[] = [];
  doc.descendants((node) => {
    if (!schemaV2Types.has(node.type.name)) return true;
    // A legacy work-item node is still schema 1.
    if (node.type.name === CORE_EXTENSIONS.WORK_ITEM_EMBED && !node.attrs.ref_id) return true;
    nodes.push(node);
    return false;
  });
  return nodes;
}

function hasNestedLayout(doc: Node): boolean {
  let remaining = 10_000;
  function invalid(node: Node, inLayout: boolean, depth: number): boolean {
    if (depth > 32 || --remaining < 0) return true;
    const layout = node.type.name === CORE_EXTENSIONS.COLUMNS || node.type.name === CORE_EXTENSIONS.TABS;
    if (layout && inLayout) return true;
    for (let index = 0; index < node.childCount; index++) {
      if (invalid(node.child(index), inLayout || layout, depth + 1)) return true;
    }
    return false;
  }
  return invalid(doc, false, 0);
}

export const SchemaV2WriteGate = Extension.create<{ canWrite: boolean }, { canWrite: boolean }>({
  name: "schemaV2",
  addOptions: () => ({ canWrite: false }),
  addStorage() {
    return { canWrite: this.options.canWrite };
  },
  addProseMirrorPlugins() {
    const storage = this.storage;
    return [
      new Plugin({
        key: new PluginKey("schemaV2WriteGate"),
        filterTransaction: (tr, state) => {
          // Remote snapshots must remain readable even for a client with writing gated off.
          if (!tr.docChanged || tr.getMeta(ySyncPluginKey)?.isChangeOrigin) return true;
          const before = richNodes(state.doc);
          const after = richNodes(tr.doc);
          if (!storage.canWrite)
            return before.length === after.length && before.every((node, index) => node.eq(after[index]));
          return !hasNestedLayout(tr.doc);
        },
      }),
    ];
  },
});
