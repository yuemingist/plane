/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { NodeViewProps } from "@tiptap/react";
import type { ReactNode } from "react";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { copyTextToClipboard, copyTextToClipboardStrict, generateRandomUUID } from "@plane/utils";

const mocks = vi.hoisted(() => ({
  mermaidInitialize: vi.fn(),
  mermaidRender: vi.fn(async (id: string, _code: string) => {
    const inner = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><text>${id}</text></svg>`;
    const encoded = Buffer.from(inner, "utf8").toString("base64");
    return { svg: `<iframe src="data:text/html;charset=UTF-8;base64,${encoded}"></iframe>` };
  }),
}));

vi.mock("mermaid", () => ({
  default: {
    initialize: mocks.mermaidInitialize,
    render: mocks.mermaidRender,
  },
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/hooks/use-schema-v2-editable", () => ({
  useSchemaV2Editable: () => false,
}));

vi.mock("@tiptap/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tiptap/react")>();
  return {
    ...actual,
    NodeViewWrapper: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
    NodeViewContent: () => createElement("code", null, "const x = 1;"),
  };
});

const { LinkPreview } = await import("@/components/links/link-preview");
const { CodeBlockComponent } = await import("@/extensions/code/code-block-node-view");
const { MermaidNodeView } = await import("@/extensions/mermaid/extension");
const { getEditorRefHelpers } = await import("@/helpers/editor-ref");

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

describe("Non-secure HTTP context compatibility", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    mocks.mermaidInitialize.mockClear();
    mocks.mermaidRender.mockClear();
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("generates RFC 4122 UUID v4 via getRandomValues when randomUUID is missing and falls back when crypto is absent", () => {
    const getRandomValues = vi.fn((bytes: Uint8Array) => {
      bytes.fill(0xab);
      return bytes;
    });
    vi.stubGlobal("crypto", { getRandomValues });

    const fromRandomValues = generateRandomUUID();
    expect(getRandomValues).toHaveBeenCalledOnce();
    expect(fromRandomValues).toMatch(UUID_V4_RE);
    expect(fromRandomValues).toBe("abababab-abab-4bab-abab-abababababab");

    vi.stubGlobal("crypto", undefined);
    const fromMathRandom = generateRandomUUID();
    expect(fromMathRandom).toMatch(UUID_V4_RE);
  });

  it("returns true via execCommand('copy') fallback when navigator.clipboard is unavailable or rejects", async () => {
    const copiedValues: string[] = [];
    const execCommand = vi.fn((command: string) => {
      if (command === "copy") {
        const textarea = document.body.querySelector("textarea");
        copiedValues.push(textarea?.value ?? "");
      }
      return true;
    });
    Object.defineProperty(document, "execCommand", { value: execCommand, configurable: true });
    vi.stubGlobal("navigator", {});

    await expect(copyTextToClipboard("http://192.168.1.10/page")).resolves.toBe(true);
    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(copiedValues).toEqual(["http://192.168.1.10/page"]);
    expect(document.body.querySelector("textarea")).toBeNull();

    vi.stubGlobal("navigator", {
      clipboard: {
        writeText: vi.fn(async () => {
          throw new DOMException("NotAllowedError");
        }),
      },
    });
    await expect(copyTextToClipboard("fallback-after-reject")).resolves.toBe(true);
    expect(copiedValues).toEqual(["http://192.168.1.10/page", "fallback-after-reject"]);
  });

  it("returns false from copyTextToClipboard without rejecting, while copyTextToClipboardStrict rejects on double failure", async () => {
    const execCommand = vi.fn(() => false);
    Object.defineProperty(document, "execCommand", { value: execCommand, configurable: true });
    vi.stubGlobal("navigator", {
      clipboard: {
        writeText: vi.fn(async () => {
          throw new DOMException("NotAllowedError");
        }),
      },
    });

    await expect(copyTextToClipboard("unwritable")).resolves.toBe(false);
    await expect(copyTextToClipboardStrict("unwritable")).rejects.toThrow("Copy command failed");
    expect(execCommand).toHaveBeenCalledTimes(2);
    expect(document.body.querySelector("textarea")).toBeNull();

    vi.stubGlobal("navigator", {});
    await expect(copyTextToClipboard("no-clipboard-and-false")).resolves.toBe(false);
    await expect(copyTextToClipboardStrict("no-clipboard-and-false")).rejects.toThrow("Copy command failed");
    expect(document.body.querySelector("textarea")).toBeNull();
  });

  it("renders MermaidNodeView when crypto.randomUUID is unavailable", async () => {
    vi.stubGlobal("crypto", {
      getRandomValues: (bytes: Uint8Array) => bytes.fill(0x55),
    });

    const nodeProps = {
      node: { attrs: { code: "graph TD\nA-->B" } },
      editor: {},
      updateAttributes: vi.fn(),
    } as unknown as NodeViewProps;

    await act(async () => {
      root.render(createElement(MermaidNodeView, nodeProps));
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(mocks.mermaidRender).toHaveBeenCalledOnce();
    const renderId = mocks.mermaidRender.mock.calls[0]?.[0];
    expect(renderId).toMatch(/^plane-mermaid-.*-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u);
    expect(container.querySelector("img[alt='Mermaid']")).not.toBeNull();
  });

  it("copies link and closes LinkPreview on success, and handles double-failure safely without closing", async () => {
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { value: execCommand, configurable: true });
    vi.stubGlobal("navigator", {});

    const closeLinkView = vi.fn();
    await act(async () => {
      root.render(
        createElement(LinkPreview, {
          viewProps: {
            editor: { isEditable: false } as unknown as NodeViewProps["editor"],
            from: 0,
            to: 1,
            url: "http://192.168.1.10/wiki",
            closeLinkView,
          } as unknown as Parameters<typeof LinkPreview>[0]["viewProps"],
          switchView: vi.fn(),
        })
      );
    });

    const copyButton = container.querySelector("button[aria-label='Copy link']") as HTMLButtonElement | null;
    expect(copyButton).not.toBeNull();

    await act(async () => {
      copyButton?.click();
      await Promise.resolve();
    });

    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(closeLinkView).toHaveBeenCalledOnce();

    // Double failure: clipboard.writeText rejects AND execCommand returns false.
    closeLinkView.mockClear();
    execCommand.mockReturnValue(false);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("navigator", {
      clipboard: {
        writeText: vi.fn(async () => {
          throw new DOMException("NotAllowedError");
        }),
      },
    });

    await act(async () => {
      copyButton?.click();
      await Promise.resolve();
    });

    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(closeLinkView).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalledOnce();
  });

  it("copies code block via fallback when clipboard is missing and does not show Copied code on double failure", async () => {
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { value: execCommand, configurable: true });
    vi.stubGlobal("navigator", {});

    await act(async () => {
      root.render(
        createElement(CodeBlockComponent, {
          node: { attrs: {}, textContent: "console.log('http')" } as unknown as NodeViewProps["node"],
        })
      );
    });

    const copyButton = container.querySelector("button[aria-label='Copy code']") as HTMLButtonElement | null;
    expect(copyButton).not.toBeNull();

    await act(async () => {
      copyButton?.click();
      await Promise.resolve();
    });

    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(container.querySelector("button[aria-label='Copied code']")).not.toBeNull();

    // Mount fresh block and simulate double failure.
    execCommand.mockReturnValue(false);
    vi.stubGlobal("navigator", {
      clipboard: {
        writeText: vi.fn(async () => {
          throw new DOMException("NotAllowedError");
        }),
      },
    });

    await act(async () => {
      root.render(
        createElement(CodeBlockComponent, {
          key: "block-2",
          node: { attrs: { id: "block-2" }, textContent: "console.log('fail')" } as unknown as NodeViewProps["node"],
        })
      );
    });

    const failButton = container.querySelector("button[aria-label='Copy code']") as HTMLButtonElement | null;
    expect(failButton).not.toBeNull();

    await act(async () => {
      failButton?.click();
      await Promise.resolve();
    });

    expect(container.querySelector("button[aria-label='Copied code']")).toBeNull();
    expect(container.querySelector("button[aria-label='Copy code']")).not.toBeNull();
  });

  it("returns boolean and cleans up copy event listener in getEditorRefHelpers().copyMarkdownToClipboard with multi-MIME payload", () => {
    const addSpy = vi.spyOn(document, "addEventListener");
    const removeSpy = vi.spyOn(document, "removeEventListener");

    const helpers = getEditorRefHelpers({
      editor: { getHTML: () => "<p>hello</p>" } as unknown as Parameters<typeof getEditorRefHelpers>[0]["editor"],
      provider: undefined,
      getEditorMetaData: vi.fn(() => ({ file_assets: [], user_mentions: [] })) as unknown as Parameters<
        typeof getEditorRefHelpers
      >[0]["getEditorMetaData"],
    });

    // 1. Success path: execCommand dispatches copy event with multi-MIME data and returns true.
    const setData = vi.fn();
    Object.defineProperty(document, "execCommand", {
      value: vi.fn(() => {
        const event = new Event("copy", { cancelable: true }) as Event & {
          clipboardData?: { setData: typeof setData };
        };
        event.clipboardData = { setData };
        document.dispatchEvent(event);
        return true;
      }),
      configurable: true,
    });
    expect(helpers.copyMarkdownToClipboard()).toBe(true);
    expect(setData).toHaveBeenCalledWith("text/plain", expect.stringContaining("hello"));
    expect(setData).toHaveBeenCalledWith("text/html", "<p>hello</p>");
    expect(setData).toHaveBeenCalledWith("text/plane-editor-html", "<p>hello</p>");

    // 2. Return false path: execCommand returns false -> returns false and cleans up listener.
    Object.defineProperty(document, "execCommand", { value: vi.fn(() => false), configurable: true });
    expect(helpers.copyMarkdownToClipboard()).toBe(false);

    // 3. Throw path: execCommand throws -> returns false and still removes listener.
    Object.defineProperty(document, "execCommand", {
      value: vi.fn(() => {
        throw new Error("copy blocked");
      }),
      configurable: true,
    });
    expect(helpers.copyMarkdownToClipboard()).toBe(false);

    const addedHandlers = addSpy.mock.calls.filter(([type]) => type === "copy").map(([, handler]) => handler);
    expect(addedHandlers).toHaveLength(3);
    for (const handler of addedHandlers) {
      expect(removeSpy).toHaveBeenCalledWith("copy", handler);
    }

    // 4. Null editor path: returns false cleanly.
    const emptyHelpers = getEditorRefHelpers({
      editor: null,
      provider: undefined,
      getEditorMetaData: vi.fn() as unknown as Parameters<typeof getEditorRefHelpers>[0]["getEditorMetaData"],
    });
    expect(emptyHelpers.copyMarkdownToClipboard()).toBe(false);
  });
});
