/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { NodeViewProps } from "@tiptap/react";
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, useEditorState } from "@tiptap/react";
import { useState } from "react";
import { useTranslation } from "@plane/i18n";
import { useSchemaV2Editable } from "@/hooks/use-schema-v2-editable";
import { CORE_EXTENSIONS } from "@/constants/extension";
import {
  clampTabIndex,
  MAX_TABS_COUNT,
  MAX_TAB_LABEL_LENGTH,
  MIN_TABS_COUNT,
  sanitizeTabLabel,
} from "../advanced-block-utils";
import { canWriteSchemaV2 } from "../schema-v2";
import { TabExtensionConfig, TabsExtensionConfig } from "./extension-config";
import { createTabsPresentationPlugin, tabButtonId, tabPanelId, tabsPresentationKey } from "./presentation";

function TabsNodeView({ node, editor, getPos, updateAttributes }: NodeViewProps) {
  const { t } = useTranslation();
  const [rename, setRename] = useState<{ index: number; label: string; draft: string; id: string | null } | null>(null);
  const count = node.childCount;
  const defaultIndex = clampTabIndex(node.attrs.activeIndex, count);
  const layout = useEditorState({
    editor,
    selector: ({ editor: current }) => {
      const pos = getPos();
      return pos === undefined ? undefined : tabsPresentationKey.getState(current.state)?.layouts.get(pos);
    },
  });
  const active = clampTabIndex(layout?.active ?? defaultIndex, count);
  const canEdit = useSchemaV2Editable(editor);
  const tabId = (index: number) => layout && tabButtonId(layout.domId, index);
  const panelId = (index: number) => layout && tabPanelId(layout.domId, index);

  const getLayoutPos = () => {
    if (editor.isDestroyed) return undefined;
    const pos = getPos();
    if (pos === undefined || !editor.state.doc.nodeAt(pos)?.eq(node)) return undefined;
    return pos;
  };
  const select = (index: number) => {
    const pos = getLayoutPos();
    if (pos !== undefined) editor.view.dispatch(editor.state.tr.setMeta(tabsPresentationKey, { pos, index }));
  };

  const add = () => {
    if (!canWriteSchemaV2(editor) || count >= MAX_TABS_COUNT) return;
    const pos = getLayoutPos();
    if (pos === undefined) return;
    const tabType = editor.schema.nodes[CORE_EXTENSIONS.TAB];
    const paragraphType = editor.schema.nodes[CORE_EXTENSIONS.PARAGRAPH];
    if (!tabType || !paragraphType) return;
    const tab = tabType.create({ label: t("wiki_blocks.tab_number", { count: count + 1 }) }, paragraphType.create());
    editor.view.dispatch(
      editor.state.tr.insert(pos + node.nodeSize - 1, tab).setMeta(tabsPresentationKey, { pos, index: count })
    );
  };
  const remove = () => {
    if (!canWriteSchemaV2(editor) || count <= MIN_TABS_COUNT) return;
    const pos = getLayoutPos();
    if (pos === undefined) return;
    let start = pos + 1;
    for (let i = 0; i < active; i++) start += node.child(i).nodeSize;
    const safeIndex = defaultIndex > active ? defaultIndex - 1 : Math.min(defaultIndex, count - 2);
    editor.view.dispatch(
      editor.state.tr
        .delete(start, start + node.child(active).nodeSize)
        .setNodeAttribute(pos, "activeIndex", safeIndex)
        .setMeta(tabsPresentationKey, { pos, index: Math.min(active, count - 2) })
    );
  };
  const save = () => {
    setRename(null);
    if (!canWriteSchemaV2(editor) || !rename) return;
    const pos = getLayoutPos();
    if (pos === undefined) return;
    let index = rename.id ? -1 : rename.index;
    if (rename.id)
      node.forEach((child, _offset, i) => {
        if (child.attrs.id === rename.id) index = i;
      });
    if (index < 0 || index >= count || node.child(index).attrs.label !== rename.label) return;
    let start = pos + 1;
    for (let i = 0; i < index; i++) start += node.child(i).nodeSize;
    editor.view.dispatch(editor.state.tr.setNodeAttribute(start, "label", sanitizeTabLabel(rename.draft)));
  };

  return (
    <NodeViewWrapper as="div" data-type="tabs" className="editor-tabs-wrapper my-3 rounded-lg border border-subtle">
      <div contentEditable={false} className="space-y-2 border-b border-subtle bg-layer-1 px-2 py-1.5">
        <div role="tablist" aria-label={t("wiki_blocks.tabs")} className="flex flex-wrap items-center gap-1">
          {Array.from({ length: count }, (_, index) => {
            const child = node.child(index);
            return (
              <button
                key={child.attrs.id ?? index}
                type="button"
                role="tab"
                aria-selected={index === active}
                id={tabId(index)}
                aria-controls={panelId(index)}
                tabIndex={index === active ? 0 : -1}
                className={
                  index === active ? "rounded bg-layer-2 px-2 py-1 text-primary" : "rounded px-2 py-1 text-tertiary"
                }
                onClick={() => select(index)}
                onKeyDown={(event) => {
                  const next =
                    event.key === "ArrowRight"
                      ? (index + 1) % count
                      : event.key === "ArrowLeft"
                        ? (index + count - 1) % count
                        : event.key === "Home"
                          ? 0
                          : event.key === "End"
                            ? count - 1
                            : null;
                  if (next === null) return;
                  event.preventDefault();
                  event.stopPropagation();
                  const nextId = tabId(next);
                  select(next);
                  if (nextId) event.currentTarget.ownerDocument.getElementById(nextId)?.focus();
                }}
              >
                {sanitizeTabLabel(child.attrs.label)}
              </button>
            );
          })}
        </div>
        {canEdit && (
          <div className="flex flex-wrap items-center gap-2 text-body-xs-regular">
            {rename && (
              <>
                <input
                  type="text"
                  aria-label={t("wiki_blocks.rename_tab")}
                  maxLength={MAX_TAB_LABEL_LENGTH}
                  value={rename.draft}
                  className="rounded border border-subtle px-2"
                  onChange={(event) => setRename({ ...rename, draft: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") save();
                    if (event.key === "Escape") setRename(null);
                  }}
                />
                <button type="button" onClick={save}>
                  {t("common.save")}
                </button>
                <button type="button" onClick={() => setRename(null)}>
                  {t("common.cancel")}
                </button>
              </>
            )}
            {!rename && count > 0 && (
              <button
                type="button"
                onClick={() => {
                  const item = node.child(active);
                  setRename({ index: active, label: item.attrs.label, id: item.attrs.id, draft: item.attrs.label });
                }}
              >
                {t("wiki_blocks.rename_tab")}
              </button>
            )}
            <button type="button" disabled={count <= MIN_TABS_COUNT || Boolean(rename)} onClick={remove}>
              {t("wiki_blocks.remove_tab")}
            </button>
            <button type="button" disabled={count >= MAX_TABS_COUNT || Boolean(rename)} onClick={add}>
              {t("wiki_blocks.add_tab")}
            </button>
            <button
              type="button"
              disabled={active === defaultIndex || Boolean(rename)}
              onClick={() => updateAttributes({ activeIndex: active })}
            >
              {t("wiki_blocks.default_tab")}
            </button>
          </div>
        )}
      </div>
      <NodeViewContent as="div" className="editor-tabs-content p-3" />
    </NodeViewWrapper>
  );
}

export const CustomTabExtension = TabExtensionConfig;
export const CustomTabsExtension = TabsExtensionConfig.extend({
  addProseMirrorPlugins: () => [createTabsPresentationPlugin()],
  addNodeView() {
    return ReactNodeViewRenderer(TabsNodeView);
  },
});
