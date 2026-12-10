/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { Editor, NodeViewProps } from "@tiptap/react";
import { act, createElement } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import enEditor from "../../../../i18n/src/locales/en/editor.json";
import zhEditor from "../../../../i18n/src/locales/zh-CN/editor.json";

const state = vi.hoisted(() => ({
  locale: "zh-CN" as "en" | "zh-CN" | "none",
}));

const dictionaries = {
  en: enEditor,
  "zh-CN": zhEditor,
} as const;

function lookup(locale: "en" | "zh-CN", key: string): string | undefined {
  let cursor: unknown = dictionaries[locale];
  for (const part of key.split(".")) {
    if (cursor && typeof cursor === "object" && part in cursor) {
      cursor = (cursor as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return typeof cursor === "string" ? cursor : undefined;
}

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => {
      if (state.locale === "none") return key;
      return lookup(state.locale, key) ?? (typeof params?.defaultValue === "string" ? params.defaultValue : key);
    },
    currentLocale: state.locale === "none" ? "en" : state.locale,
  }),
  getI18n: () => {
    if (state.locale === "none") return undefined;
    const activeLocale = state.locale;
    return {
      language: activeLocale,
      t: (key: string, params?: Record<string, unknown>) =>
        lookup(activeLocale, key) ?? (typeof params?.defaultValue === "string" ? params.defaultValue : key),
    };
  },
}));

vi.mock("@tiptap/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tiptap/react")>();
  return {
    ...actual,
    NodeViewWrapper: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
    NodeViewContent: () => createElement("code", null, "const x = 1;"),
  };
});

const { COLORS_LIST, EDITOR_FONT_STYLES, TOOLBAR_ITEMS, TYPOGRAPHY_ITEMS } = await import("@/constants/common");
const { translateEditorWithT } = await import("@/helpers/i18n");
const { translateEditor } = await import("@/helpers/i18n-static");
const { getSlashCommandFilteredSections } = await import("@/extensions/slash-commands/command-items-list");
const { CodeBlockComponent } = await import("@/extensions/code/code-block-node-view");
const { LinkPreview } = await import("@/components/links/link-preview");
const { CalloutBlockColorSelector } = await import("@/extensions/callout/color-selector");
const { ColumnOptionsDropdown } = await import("@/extensions/table/plugins/drag-handles/column/dropdown");
const { RowOptionsDropdown } = await import("@/extensions/table/plugins/drag-handles/row/dropdown");

describe("@plane/editor localization", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    state.locale = "zh-CN";
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it("ensures every toolbar item, typography item, color, and font style key exists in en and zh-CN", () => {
    const items = [
      ...TYPOGRAPHY_ITEMS,
      ...Object.values(TOOLBAR_ITEMS.lite).flat(),
      ...Object.values(TOOLBAR_ITEMS.document).flat(),
      ...Object.values(TOOLBAR_ITEMS.sticky).flat(),
    ];
    for (const item of items) {
      expect(lookup("en", item.nameKey)).toBe(item.name);
      expect(lookup("zh-CN", item.nameKey)).toBeTruthy();
      expect(lookup("zh-CN", item.nameKey)).not.toBe(item.nameKey);
    }
    for (const color of [...COLORS_LIST, ...EDITOR_FONT_STYLES]) {
      expect(lookup("en", color.labelKey)).toBe(color.label);
      expect(lookup("zh-CN", color.labelKey)).toBeTruthy();
    }
  });

  it("safely falls back to English when i18n is uninitialized, missing, or returns identity keys", () => {
    state.locale = "none";
    expect(translateEditor("editor.toolbar.bold", "Bold")).toBe("Bold");
    expect(translateEditorWithT((k) => k, "editor.toolbar.bold", "Bold")).toBe("Bold");
    expect(
      translateEditorWithT(
        () => {
          throw new Error("i18n unavailable");
        },
        "editor.toolbar.bold",
        "Bold"
      )
    ).toBe("Bold");

    state.locale = "zh-CN";
    expect(translateEditor("editor.toolbar.bold", "Bold")).toBe("加粗");
  });

  it("localizes slash command sections/items in zh-CN while preserving bilingual search and English fallback", () => {
    const buildSections = getSlashCommandFilteredSections({
      disabledExtensions: [],
      flaggedExtensions: [],
    });

    const zhSections = buildSections({ query: "" });
    const zhGeneral = zhSections.find((s) => s.key === "general")!;
    expect(zhGeneral.items.find((i) => i.key === "text")?.title).toBe("正文");
    expect(zhGeneral.items.find((i) => i.key === "h1")?.title).toBe("标题 1");
    expect(zhGeneral.items.find((i) => i.key === "table")?.title).toBe("表格");
    expect(zhGeneral.items.find((i) => i.key === "callout")?.title).toBe("标注");
    expect(zhGeneral.items.find((i) => i.key === "divider")?.title).toBe("分割线");
    expect(zhGeneral.items.find((i) => i.key === "image")?.title).toBe("图片");
    expect(zhSections.find((s) => s.key === "text-colors")?.title).toBe("文字颜色");
    expect(zhSections.find((s) => s.key === "background-colors")?.title).toBe("背景颜色");

    // Both Chinese and English slash queries match
    expect(buildSections({ query: "表格" }).some((s) => s.items.some((i) => i.key === "table"))).toBe(true);
    expect(buildSections({ query: "table" }).some((s) => s.items.some((i) => i.key === "table"))).toBe(true);

    // Uninitialized / SSR fallback returns English cleanly
    state.locale = "none";
    const fallbackSections = buildSections({ query: "" });
    const fallbackGeneral = fallbackSections.find((s) => s.key === "general")!;
    expect(fallbackGeneral.items.find((i) => i.key === "text")?.title).toBe("Text");
    expect(fallbackGeneral.items.find((i) => i.key === "table")?.title).toBe("Table");
    expect(fallbackSections.find((s) => s.key === "text-colors")?.title).toBe("Colors");
  });

  it("renders editor code block, link preview, callout color selector, and table menus in zh-CN and English fallback", async () => {
    const fakeEditor = {
      isEditable: true,
      chain: () => ({
        focus: () => ({
          addColumnBefore: () => ({ run: () => true }),
          addColumnAfter: () => ({ run: () => true }),
          addRowBefore: () => ({ run: () => true }),
          addRowAfter: () => ({ run: () => true }),
          clearSelectedCells: () => ({ run: () => true }),
          deleteColumn: () => ({ run: () => true }),
          deleteRow: () => ({ run: () => true }),
          toggleHeaderColumn: () => ({ run: () => true }),
          toggleHeaderRow: () => ({ run: () => true }),
        }),
      }),
    } as unknown as Editor;

    await act(async () => {
      root.render(
        createElement(
          "div",
          null,
          createElement(CodeBlockComponent, {
            node: { attrs: {}, textContent: "const a = 1;" } as unknown as NodeViewProps["node"],
          }),
          createElement(LinkPreview, {
            viewProps: {
              editor: fakeEditor,
              from: 0,
              to: 1,
              url: "https://example.com",
              closeLinkView: () => {},
            } as unknown as Parameters<typeof LinkPreview>[0]["viewProps"],
            switchView: () => {},
          }),
          createElement(CalloutBlockColorSelector, {
            disabled: false,
            isOpen: true,
            onSelect: () => {},
            toggleDropdown: () => {},
          }),
          createElement(ColumnOptionsDropdown, { editor: fakeEditor, onClose: () => {} }),
          createElement(RowOptionsDropdown, { editor: fakeEditor, onClose: () => {} })
        )
      );
    });

    expect(container.querySelector("button[aria-label='复制代码']")).not.toBeNull();
    expect(container.querySelector("button[aria-label='复制链接']")).not.toBeNull();
    expect(container.querySelector("button[aria-label='编辑链接']")).not.toBeNull();
    expect(container.textContent).toContain("颜色");
    expect(container.textContent).toContain("标题列");
    expect(container.textContent).toContain("左侧插入列");
    expect(container.textContent).toContain("标题行");
    expect(container.textContent).toContain("上方插入行");

    state.locale = "none";
    await act(async () => {
      root.render(
        createElement(CodeBlockComponent, {
          node: { attrs: {}, textContent: "const a = 1;" } as unknown as NodeViewProps["node"],
        })
      );
    });
    expect(container.querySelector("button[aria-label='Copy code']")).not.toBeNull();
  });
});
