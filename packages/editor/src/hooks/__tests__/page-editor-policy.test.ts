/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { HocuspocusProvider } from "@hocuspocus/provider";
import type { Editor } from "@tiptap/core";
import { EditorContent } from "@tiptap/react";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { Doc } from "yjs";
import { useEditor } from "../use-editor";
import { canWriteSchemaV2 } from "@/extensions/schema-v2";
import type { TFileHandler, TEditorHookProps } from "@/types";

// Limit the editor to the real policy and one rich node; the full schema has its own round-trip suite.
vi.mock("@/extensions", async () => {
  const { StarterKit } = await import("@tiptap/starter-kit");
  const { ColumnsExtensionConfig, ColumnExtensionConfig } = await import("@/extensions/columns/extension-config");
  const { SchemaV2WriteGate } = await import("@/extensions/schema-v2");
  return {
    CoreEditorExtensions: ({ canWriteSchemaV2: allowSchemaV2 }: { canWriteSchemaV2: boolean }) => [
      StarterKit,
      ColumnsExtensionConfig,
      ColumnExtensionConfig.extend({ content: "paragraph+" }),
      SchemaV2WriteGate.configure({ canWrite: allowSchemaV2 }),
    ],
  };
});

vi.mock("@plane/i18n", () => ({ useTranslation: () => ({ t: (key: string) => key }), getI18n: () => undefined }));

it("changes editability and the rich-block gate on an already-mounted collaborative editor", async () => {
  const doc = new Doc();
  const provider = {
    document: doc,
    isSynced: false,
    on: () => undefined,
    off: () => undefined,
  } as unknown as HocuspocusProvider;
  const fileHandler = { assetsUploadStatus: {}, validation: {} } as unknown as TFileHandler;
  const div = document.createElement("div");
  document.body.append(div);
  const root = createRoot(div);
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  let current: Editor | null = null;
  function Harness({ editable, gate }: { editable: boolean; gate: boolean }) {
    current = useEditor({
      provider,
      id: "page",
      editable,
      canWriteSchemaV2: gate,
      enableHistory: false,
      disabledExtensions: [],
      flaggedExtensions: [],
      fileHandler,
      initialValue: "<p>Retained text</p>",
      extendedEditorProps: {} as TEditorHookProps["extendedEditorProps"],
      mentionHandler: { renderComponent: () => null },
      getEditorMetaData: () => ({ file_assets: [], user_mentions: [] }),
    });
    return createElement(EditorContent, { editor: current });
  }
  try {
    await act(() => root.render(createElement(Harness, { editable: true, gate: false })));
    const old = current! as Editor;
    const oldView = old.view;
    expect(canWriteSchemaV2(old)).toBe(false);
    await act(() => root.render(createElement(Harness, { editable: true, gate: true })));
    expect(current).toBe(old);
    expect(old.view).toBe(oldView);
    expect(canWriteSchemaV2(old)).toBe(true);
    await act(() => {
      expect(old.commands.insertColumns(2)).toBe(true);
    });
    await act(() => root.render(createElement(Harness, { editable: false, gate: false })));
    expect(current).toBe(old);
    expect(old.view).toBe(oldView);
    expect(old.view.dom.getAttribute("contenteditable")).toBe("false");
    expect(old.getHTML()).toContain('data-type="columns"');
    expect(old.getText()).toContain("Retained text");
    expect(old.commands.insertColumns(2)).toBe(false);
  } finally {
    await act(() => root.unmount());
    Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
    div.remove();
    doc.destroy();
  }
});
