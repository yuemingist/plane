/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { NodeViewProps } from "@tiptap/react";
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer } from "@tiptap/react";
import { AddOutline, RemoveOutline } from "@makeplane/propel/icons";
import React from "react";
import { useTranslation } from "@plane/i18n";
import { useSchemaV2Editable } from "@/hooks/use-schema-v2-editable";
// constants
import { CORE_EXTENSIONS } from "@/constants/extension";
// local imports
import { clampColumnsCount, MAX_COLUMNS_COUNT, MIN_COLUMNS_COUNT } from "../advanced-block-utils";
import { ColumnExtensionConfig, ColumnsExtensionConfig } from "./extension-config";

const ColumnsNodeView: React.FC<NodeViewProps> = ({ node, editor, getPos }) => {
  const { t } = useTranslation();
  const columnCount = clampColumnsCount(node.childCount || node.attrs.columns);
  const isEditable = useSchemaV2Editable(editor);

  const handleAddColumn = () => {
    if (!isEditable || columnCount >= MAX_COLUMNS_COUNT) return;
    const pos = typeof getPos === "function" ? getPos() : undefined;
    if (typeof pos !== "number" || !editor.state.doc.nodeAt(pos)?.eq(node)) return;
    const columnType = editor.schema.nodes[CORE_EXTENSIONS.COLUMN];
    const paragraphType = editor.schema.nodes[CORE_EXTENSIONS.PARAGRAPH];
    if (!columnType || !paragraphType) return;

    const newCol = columnType.create(null, paragraphType.create());
    const insertPos = pos + node.nodeSize - 1;
    const tr = editor.state.tr.insert(insertPos, newCol);
    tr.setNodeAttribute(pos, "columns", clampColumnsCount(columnCount + 1));
    editor.view.dispatch(tr);
  };

  const handleRemoveColumn = () => {
    if (!isEditable || columnCount <= MIN_COLUMNS_COUNT) return;
    const pos = typeof getPos === "function" ? getPos() : undefined;
    if (typeof pos !== "number" || !editor.state.doc.nodeAt(pos)?.eq(node)) return;
    const lastChild = node.lastChild;
    if (!lastChild) return;

    const endPos = pos + node.nodeSize - 1;
    const startPos = endPos - lastChild.nodeSize;
    const tr = editor.state.tr.delete(startPos, endPos);
    tr.setNodeAttribute(pos, "columns", clampColumnsCount(columnCount - 1));
    editor.view.dispatch(tr);
  };

  return (
    <NodeViewWrapper
      as="div"
      data-type="columns"
      data-columns={String(columnCount)}
      className="editor-columns-wrapper group relative my-2 rounded-lg"
    >
      {isEditable && (
        <div
          contentEditable={false}
          className="editor-columns-toolbar mb-1.5 flex items-center justify-end gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100"
        >
          <span className="text-custom-text-300 mr-1 text-[11px] font-medium">
            {t("wiki_blocks.columns")} · {columnCount}
          </span>
          <button
            type="button"
            disabled={columnCount <= MIN_COLUMNS_COUNT}
            onClick={handleRemoveColumn}
            aria-label={t("wiki_blocks.remove_column")}
            className="border-custom-border-200 bg-custom-background-90 text-custom-text-200 hover:bg-custom-background-80 inline-flex h-5 w-5 items-center justify-center rounded border disabled:opacity-40"
          >
            <RemoveOutline className="size-3" />
          </button>
          <button
            type="button"
            disabled={columnCount >= MAX_COLUMNS_COUNT}
            onClick={handleAddColumn}
            aria-label={t("wiki_blocks.add_column")}
            className="border-custom-border-200 bg-custom-background-90 text-custom-text-200 hover:bg-custom-background-80 inline-flex h-5 w-5 items-center justify-center rounded border disabled:opacity-40"
          >
            <AddOutline className="size-3" />
          </button>
        </div>
      )}
      <NodeViewContent
        as="div"
        className="editor-columns-grid"
        style={{ "--plane-columns": String(columnCount) } as React.CSSProperties}
      />
    </NodeViewWrapper>
  );
};

export const CustomColumnExtension = ColumnExtensionConfig;

export const CustomColumnsExtension = ColumnsExtensionConfig.extend({
  addNodeView() {
    return ReactNodeViewRenderer(ColumnsNodeView);
  },
});
