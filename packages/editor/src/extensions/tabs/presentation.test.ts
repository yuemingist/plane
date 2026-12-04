/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { Editor as CoreEditor } from "@tiptap/core";
import { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EditorContentWrapper } from "@/components/editors/editor-content";
import { CoreEditorExtensionsWithoutProps } from "../core-without-props";
import { CustomTabExtension, CustomTabsExtension } from "./extension";
import { tabsPresentationKey } from "./presentation";

vi.mock("@plane/i18n", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/hooks/use-schema-v2-editable", () => ({ useSchemaV2Editable: (editor: CoreEditor) => editor.isEditable }));
vi.mock("../schema-v2", () => ({ canWriteSchemaV2: (editor: CoreEditor) => editor.isEditable }));

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

const twoTabs = `<div data-type="tabs" data-active-index="0">
  <div data-type="tab" data-label="One"><p>First text</p></div>
  <div data-type="tab" data-label="Two"><p>Second text</p></div>
</div>`;

describe("interactive Tabs projections", () => {
  let editor: Editor;
  let root: Root;
  let host: HTMLElement;
  async function mount(content: string, editable: boolean) {
    editor = new Editor({
      content,
      editable,
      extensions: [
        ...CoreEditorExtensionsWithoutProps.filter((extension) => !["tab", "tabs", "emoji"].includes(extension.name)),
        CustomTabExtension,
        CustomTabsExtension,
      ],
    });
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root.render(createElement(EditorContentWrapper, { editor, id: "tabs-editor", tabIndex: 0 })));
  }

  afterEach(async () => {
    await act(async () => root?.unmount());
    editor?.destroy();
    host?.remove();
  });

  const panelAt = (index: number) => host.querySelectorAll<HTMLElement>(".editor-tab-panel")[index];
  const buttonAt = (index: number) => host.querySelectorAll<HTMLButtonElement>('[role="tab"]')[index];
  const expectActive = (active: number, count = 2) => {
    expect(host.querySelectorAll(".editor-tab-panel")).toHaveLength(count);
    for (let i = 0; i < count; i++) {
      const panel = panelAt(i);
      const button = buttonAt(i);
      expect(panel.getAttribute("role")).toBe("tabpanel");
      expect(panel.id).toBe(button.getAttribute("aria-controls"));
      expect(panel.getAttribute("aria-labelledby")).toBe(button.id);
      expect(panel.hasAttribute("inert")).toBe(i !== active);
      expect(panel.hidden).toBe(i !== active);
      expect(panel.tabIndex).toBe(i === active ? 0 : -1);
      expect(button.getAttribute("aria-selected")).toBe(String(i === active));
      expect(button.tabIndex).toBe(i === active ? 0 : -1);
    }
  };

  it.each([true, false])(
    "applies panel semantics on mount, switch and regeneration (editable %s)",
    async (editable) => {
      await mount(twoTabs, editable);
      expectActive(0);
      const before = editor.getJSON();
      const firstPanel = panelAt(0);
      await act(async () => buttonAt(1).click());
      expectActive(1);
      expect(panelAt(0)).toBe(firstPanel);
      expect(editor.getJSON()).toEqual(before);

      // Force ProseMirror to build new node DOM, rather than checking the original elements.
      await act(async () => editor.commands.setContent("<p>Replacement</p>"));
      expect(host.querySelector(".editor-tab-panel")).toBeNull();
      await act(async () => editor.commands.setContent(twoTabs.replace('index="0"', 'index="1"')));
      expectActive(1);
      await act(async () => {
        buttonAt(1).focus();
        buttonAt(1).dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }));
      });
      expectActive(0);
      expect(document.activeElement).toBe(buttonAt(0));
      expect(editor.getHTML()).toContain("Second text");
      expect(editor.getHTML()).not.toMatch(/hidden|inert|tabpanel/);
    }
  );

  it("preserves DOM projection through writes, peer changes and structural operations", async () => {
    await mount("<p>Intro</p>", true);
    await act(async () => {
      editor.commands.setTextSelection(6);
      editor.commands.insertTabs();
    });
    expectActive(0);
    const [layoutPos, layout] = Array.from(tabsPresentationKey.getState(editor.state)!.layouts.entries())[0];
    await act(async () =>
      editor.view.dispatch(
        editor.state.tr.setSelection(TextSelection.create(editor.state.doc, layout.panels[1].pos + 2))
      )
    );
    expect(editor.state.selection.from).toBe(layout.panels[0].pos + 2);

    await act(async () => buttonAt(1).click());
    await act(async () =>
      editor.view.dispatch(
        editor.state.tr
          .insertText("Peer hidden text", layout.panels[0].pos + 2)
          .setNodeAttribute(layoutPos, "activeIndex", 0)
      )
    );
    expectActive(1);
    expect(panelAt(0).textContent).toContain("Peer hidden text");
    // A write elsewhere moves the Tabs document position. ARIA pairs must move together.
    await act(async () => editor.view.dispatch(editor.state.tr.insertText("Moved ", 1)));
    expectActive(1);

    function control(label: string) {
      const button = Array.from(host.querySelectorAll("button")).find((item) => item.textContent === label);
      if (!button) throw new Error(`Missing button: ${label}`);
      return button;
    }
    await act(async () => control("wiki_blocks.add_tab").click());
    expectActive(2, 3);
    await act(async () => control("wiki_blocks.remove_tab").click());
    expectActive(1);
    await act(async () => control("wiki_blocks.default_tab").click());
    expect(editor.state.doc.lastChild!.attrs.activeIndex).toBe(1);
    expect(editor.getHTML()).toContain("Peer hidden text");
  });
});
