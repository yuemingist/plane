/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { Node } from "@tiptap/pm/model";
import { Plugin, PluginKey, Selection } from "@tiptap/pm/state";
import type { Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { v4 as uuidv4 } from "uuid";
import { CORE_EXTENSIONS } from "@/constants/extension";
import { clampTabIndex } from "../advanced-block-utils";

type TabChoice = { id?: string; index: number };
type Panel = { pos: number; end: number };
type Layout = {
  id?: string;
  domId: string;
  choice?: TabChoice;
  active: number;
  panels: Panel[];
};
type TabsPresentation = { layouts: Map<number, Layout>; decorations: DecorationSet };

export const tabsPresentationKey = new PluginKey<TabsPresentation>("tabsPresentation");

const blockId = (node: Node): string | undefined => {
  const id: unknown = node.attrs.id;
  return typeof id === "string" && id ? id : undefined;
};
export const tabButtonId = (layoutDomId: string, index: number) => `${layoutDomId}-tab-${index}`;
export const tabPanelId = (layoutDomId: string, index: number) => `${layoutDomId}-panel-${index}`;

function layoutChoice(node: Node, choice?: TabChoice): TabChoice | undefined {
  if (!choice || !node.childCount) return undefined;
  let index = -1;
  if (choice.id)
    node.forEach((child, _offset, i) => {
      if (blockId(child) === choice.id) index = i;
    });
  if (index < 0) index = clampTabIndex(choice.index, node.childCount);
  return { id: blockId(node.child(index)), index };
}

function projectTabs(doc: Node, prefix: string, previous?: TabsPresentation, tr?: Transaction): TabsPresentation {
  const oldChoices = new Map<string, TabChoice>();
  const mappedChoices = new Map<number, TabChoice>();
  for (const [pos, layout] of previous?.layouts ?? []) {
    if (!layout.choice) continue;
    if (layout.id) oldChoices.set(layout.id, layout.choice);
    const mapped = tr?.mapping.mapResult(pos, 1);
    if (!layout.id && !mapped?.deleted) mappedChoices.set(mapped?.pos ?? pos, layout.choice);
  }
  const pick = tr?.getMeta(tabsPresentationKey) as { pos: number; index: number } | undefined;
  const layouts = new Map<number, Layout>();
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== CORE_EXTENSIONS.TABS) return true;
    if (!node.childCount) return false;
    const id = blockId(node);
    const domId = `${prefix}-${pos}`;
    const previousChoice = (id ? oldChoices.get(id) : undefined) ?? mappedChoices.get(pos);
    const choice = layoutChoice(node, pick?.pos === pos ? { index: pick.index } : previousChoice);
    const active = choice?.index ?? clampTabIndex(node.attrs.activeIndex, node.childCount);
    const panels: Panel[] = [];
    node.forEach((child, offset, index) => {
      const from = pos + offset + 1;
      const to = from + child.nodeSize;
      panels.push({ pos: from, end: to });
      const attrs: Record<string, string> = {
        role: "tabpanel",
        id: tabPanelId(domId, index),
        "aria-labelledby": tabButtonId(domId, index),
        tabindex: index === active ? "0" : "-1",
      };
      if (index !== active) {
        attrs.hidden = "";
        attrs.inert = "";
      }
      decorations.push(Decoration.node(from, to, attrs));
    });
    layouts.set(pos, { id, domId, choice, active, panels });
    return false;
  });
  return { layouts, decorations: DecorationSet.create(doc, decorations) };
}

export function createTabsPresentationPlugin() {
  const prefix = `plane-tabs-${uuidv4()}`;
  return new Plugin<TabsPresentation>({
    key: tabsPresentationKey,
    state: {
      init: (_config, state) => projectTabs(state.doc, prefix),
      apply: (tr, previous) =>
        tr.docChanged || tr.getMeta(tabsPresentationKey) ? projectTabs(tr.doc, prefix, previous, tr) : previous,
    },
    // Panel attributes follow the PM view, not a React effect that can run before
    // ContentDOM is attached or be overwritten when PM recreates its child DOM.
    props: { decorations: (state) => tabsPresentationKey.getState(state)?.decorations },
    appendTransaction: (transactions, _old, state) => {
      if (!transactions.some((tr) => tr.selectionSet || tr.docChanged || tr.getMeta(tabsPresentationKey))) return null;
      const { from, to } = state.selection;
      for (const layout of tabsPresentationKey.getState(state)?.layouts.values() ?? []) {
        const inHiddenPanel = layout.panels.some(
          ({ pos, end }, index) => index !== layout.active && ((from > pos && from < end) || (to > pos && to < end))
        );
        if (!inHiddenPanel) continue;
        const visible = layout.panels[layout.active];
        const next = Selection.findFrom(state.doc.resolve(visible.pos + 1), 1);
        if (next && next.from >= visible.pos + 1 && next.to < visible.end) {
          // Not a document mutation. It only prevents a hidden panel retaining the local editing caret.
          return state.tr.setSelection(next);
        }
      }
      return null;
    },
  });
}
