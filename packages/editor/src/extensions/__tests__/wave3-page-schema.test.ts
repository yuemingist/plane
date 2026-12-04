/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { Editor, generateJSON, getSchema } from "@tiptap/core";
import { StarterKit } from "@tiptap/starter-kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { convertHTMLToMarkdown } from "@plane/utils";
import { convertHTMLDocumentToAllFormats, getAllDocumentFormatsFromDocumentEditorBinaryData } from "@/server";
import {
  extractMermaidSandboxSvg,
  getPrivateAssetProxyUrl,
  isSafeLatex,
  isSafeMermaidSource,
  sanitizeSvgMarkup,
} from "../advanced-block-utils";
import { CoreEditorExtensionsWithoutProps, DocumentEditorExtensionsWithoutProps } from "../core-without-props";
import { CoreEditorExtensions } from "../extensions";
import { insertRegisteredEmbed } from "../opaque-embed/insertion";
import { PageEmbedExtensionConfig } from "../page-embed/extension-config";
import { SchemaV2WriteGate } from "../schema-v2";
import { WorkItemEmbedExtensionConfig } from "../work-item-embed/extension-config";

vi.mock("@plane/i18n", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const asset = "9fa85f64-5717-4562-b3fc-2c963f66afa6";
const block = "c6816eda-4445-4986-91e9-2dc303f400f1";
const ref = "8dc45804-f830-4461-8f46-a98bbd96dd32";
const html = `<p data-id="${block}">Existing <strong>format</strong> <span data-text-color="red">colored</span> <span data-type="equation-inline" data-latex="x^2"></span></p>
<div data-type="columns" data-columns="2" data-id="columns-1"><div data-type="column" data-id="column-left"><p>Left</p></div><div data-type="column"><p>Right</p></div></div>
<div data-type="tabs" data-active-index="0" data-id="tabs-1"><div data-type="tab" data-label="First" data-id="tab-first"><p>First text</p></div><div data-type="tab" data-label="Second"><p>Inactive text</p></div></div>
<div data-type="attachment" data-id="attachment-1" data-asset-id="${asset}" data-caption="Specification"></div>
<div data-type="video" data-id="video-1" data-asset-id="${asset}" src="https://outside.example/video.mp4"></div>
<div data-type="mermaid" data-id="mermaid-1" data-code="graph TD; A --> B"></div><div data-type="equation-block" data-id="equation-1" data-latex="x^2+y^2"></div>
<issue-embed-component data-ref-id="${ref}" data-block-id="${block}" title="Private target"></issue-embed-component>
<page-embed-component data-ref-id="${ref}" data-block-id="${block}"></page-embed-component>`;

describe("Wave 3 document schema and conservative read paths", () => {
  it("round-trips every node through browser HTML, shared Yjs, server JSON, and server HTML", () => {
    const browserExtensions = [
      ...CoreEditorExtensions({
        disabledExtensions: [],
        flaggedExtensions: [],
        editable: false,
        enableHistory: true,
        fileHandler: {} as Parameters<typeof CoreEditorExtensions>[0]["fileHandler"],
        getEditorMetaData: () => ({ file_assets: [], user_mentions: [] }),
        mentionHandler: { renderComponent: () => null },
        extendedEditorProps: {} as Parameters<typeof CoreEditorExtensions>[0]["extendedEditorProps"],
        provider: undefined,
      }),
      WorkItemEmbedExtensionConfig,
      PageEmbedExtensionConfig,
    ];
    expect(browserExtensions.some((extension) => extension.name === "schemaV2")).toBe(true);
    const browserJson = generateJSON(html, browserExtensions);
    const normalizedBrowser = JSON.parse(JSON.stringify(browserJson));
    const snapshot = convertHTMLDocumentToAllFormats({ document_html: html, variant: "document" });
    expect(JSON.parse(JSON.stringify(snapshot.description_json))).toEqual(normalizedBrowser);
    const roundTrip = getAllDocumentFormatsFromDocumentEditorBinaryData(
      Uint8Array.from(atob(snapshot.description_binary), (char) => char.charCodeAt(0)),
      false
    );
    expect(roundTrip.contentJSON).toEqual(snapshot.description_json);
    expect(roundTrip.contentHTML).toContain("Inactive text");
    expect(normalizedBrowser.content[0].content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "equationInline", attrs: { latex: "x^2" } }),
        expect.objectContaining({
          text: "colored",
          marks: [{ type: "customColor", attrs: { color: "red", backgroundColor: null } }],
        }),
      ])
    );
    for (const id of [
      block,
      "columns-1",
      "column-left",
      "tabs-1",
      "tab-first",
      "attachment-1",
      "video-1",
      "mermaid-1",
      "equation-1",
    ]) {
      expect(roundTrip.contentHTML).toContain(`data-id="${id}"`);
    }
    const reparsed = convertHTMLDocumentToAllFormats({ document_html: roundTrip.contentHTML, variant: "document" });
    expect(reparsed.description_json).toEqual(snapshot.description_json);
    expect(roundTrip.contentHTML).not.toMatch(/Private target|outside\.example/);
    const schema = getSchema([...CoreEditorExtensionsWithoutProps, ...DocumentEditorExtensionsWithoutProps]);
    schema.nodeFromJSON(roundTrip.contentJSON).check();
    expect(normalizedBrowser.content.at(-2).attrs).toEqual({ ref_id: ref, kind: "issue", block_id: block });
    expect(normalizedBrowser.content.at(-1).attrs).toEqual({ ref_id: ref, kind: "page", block_id: block });
  });

  it("does not reflect legacy target fields and keeps only a known block identity for an unavailable reference", () => {
    const legacy = `<issue-embed-component data-id="${block}" id="target-id" entity_identifier="target-issue" project_identifier="target-project" workspace_identifier="target-workspace">Sensitive title</issue-embed-component>`;
    const snapshot = convertHTMLDocumentToAllFormats({ document_html: legacy, variant: "document" });
    expect(snapshot.description_json).toMatchObject({
      content: [{ type: "issue-embed-component", attrs: { ref_id: null, kind: "issue", block_id: block } }],
    });
    expect(snapshot.description_html).toContain("Work item reference");
    expect(JSON.stringify(snapshot)).not.toMatch(/target-(?:id|issue|project|workspace)|Sensitive title/);
  });

  it("retains legacy text/marks and exports all panels without ref identities or private URLs", () => {
    const result = convertHTMLDocumentToAllFormats({ document_html: html, variant: "document" });
    const markdown = convertHTMLToMarkdown({
      description_html: result.description_html,
      metaData: { file_assets: [], user_mentions: [] },
    });
    expect(markdown).toContain("**format**");
    expect(markdown).toContain("Inactive text");
    expect(markdown).toContain("### Second");
    expect(markdown).toContain("Work item reference");
    expect(markdown).not.toContain(ref);
    expect(markdown).not.toContain(asset);
    expect(markdown).not.toContain("outside.example");
  });

  it("never treats untrusted source or asset paths as renderable", () => {
    expect(isSafeMermaidSource("graph TD\n  A --> B")).toBe(true);
    for (const code of [
      'graph TD\n click A "https://outside.example"',
      '%%{init: {"securityLevel":"loose"}}%%',
      "---\nconfig:\n  htmlLabels: true\n---",
      'graph TD; A["<img src=//outside.example>"]',
      "graph TD; A[#60;foreignObject#62;]",
      "x".repeat(10001),
    ])
      expect(isSafeMermaidSource(code)).toBe(false);
    expect(isSafeLatex("\\frac{a}{b}")).toBe(true);
    for (const latex of [
      "\\href{https://outside.example}{a}",
      "\\htmlClass{a}{b}",
      "\\def\\a{\\a}\\a",
      "{".repeat(33) + "}".repeat(33),
    ]) {
      expect(isSafeLatex(latex)).toBe(false);
    }
    const prefix = `/api/assets/v2/workspaces/ws/projects/${block}/`;
    expect(getPrivateAssetProxyUrl(`${prefix}${asset}/`, asset, "src", "https://plane.example")).toContain(prefix);
    expect(
      getPrivateAssetProxyUrl(`https://outside.example${prefix}${asset}/`, asset, "src", "https://plane.example")
    ).toBeNull();
    expect(
      getPrivateAssetProxyUrl(`${prefix}${asset}/?signature=secret`, asset, "src", "https://plane.example")
    ).toBeNull();
    expect(getPrivateAssetProxyUrl(`${prefix}${ref}/`, asset, "src", "https://plane.example")).toBeNull();
  });

  it("rebuilds an SVG vector subset, excluding resource requests, styles, scripts and links", () => {
    const svg = sanitizeSvgMarkup(`<svg xmlns="http://www.w3.org/2000/svg" onload="bad()">
      <foreignObject><script>bad()</script></foreignObject><a href="https://outside.example"><text>linked</text></a>
      <style>@import 'https://outside.example';</style><image href="//outside.example" />
      <path d="M0,0 L20,20" fill="url(https://outside.example)" stroke="red" /><text>safe</text>
    </svg>`);
    expect(svg).toContain("M0,0 L20,20");
    expect(svg).toContain("safe");
    expect(svg).not.toMatch(/bad\(|outside\.example|foreignObject|linked/);
  });

  it("restores trusted flowchart label centering and safe viewBox geometry without stripping sandbox defenses", () => {
    const rawSvg = `<svg xmlns="http://www.w3.org/2000/svg" class="flowchart" width="100%" viewBox="0 0 166.515625 164" style="max-width: 166.515625px;">
      <style>#id .node .label text{text-anchor:middle}@import 'https://outside.example/font.css';</style>
      <g class="node default" style="fill:red"><rect x="-75.25" y="-24.5" width="150.5" height="49"/><g class="label"><g><text><tspan x="0">Smoke Alpha</tspan></text></g></g></g>
      <g class="edgeLabel"><g class="label"><g><text><tspan x="0">Yes</tspan></text></g></g></g>
    </svg>`;
    const iframeHtml = `<iframe src="data:text/html;charset=UTF-8;base64,${Buffer.from(`<html><body>${rawSvg}</body></html>`, "utf8").toString("base64")}"></iframe>`;
    const sanitized = extractMermaidSandboxSvg(iframeHtml);
    const parsed = new DOMParser().parseFromString(sanitized, "image/svg+xml");
    const root = parsed.documentElement;
    expect(root.getAttribute("width")).toBe("166.515625");
    expect(root.getAttribute("height")).toBe("164");
    expect(root.getAttribute("style")).toBeNull();
    const styles = root.querySelectorAll("style");
    expect(styles).toHaveLength(1);
    const css = styles[0].textContent ?? "";
    expect(css).toContain("svg.flowchart .node .label text");
    expect(css).toContain("text-anchor:middle");
    expect(css).toContain(".edgeLabel rect,rect.background");
    expect(css).toContain(".transition");
    expect(css).not.toMatch(/outside\.example|@import|fill:red/);
    expect(css).not.toMatch(/classDiagram \.node \.label text|statediagram \.node \.label text/);

    const oversized = sanitizeSvgMarkup(
      `<svg xmlns="http://www.w3.org/2000/svg" width="100%" viewBox="0 0 999999 100"><text>Smoke Beta</text></svg>`
    );
    expect(new DOMParser().parseFromString(oversized, "image/svg+xml").documentElement.getAttribute("width")).toBe(
      "100%"
    );
    expect(isSafeMermaidSource("flowchart TD\n A[Smoke Alpha] --> B[Smoke Beta]")).toBe(true);
    expect(isSafeMermaidSource('flowchart TD\n click A href "https://outside.example"')).toBe(false);
    expect(sanitizeSvgMarkup("<svg>not closed")).toBe("");
    expect(extractMermaidSandboxSvg(`<iframe src="data:text/html;base64,bad"></iframe>`)).toBe("");
  });
});

describe("opaque reference writes", () => {
  let editor: Editor | undefined;
  afterEach(() => {
    editor?.destroy();
  });
  const make = (canWrite: boolean, content = "<p>@work</p>") =>
    new Editor({
      element: document.createElement("div"),
      content,
      extensions: [
        StarterKit,
        WorkItemEmbedExtensionConfig,
        PageEmbedExtensionConfig,
        SchemaV2WriteGate.configure({ canWrite }),
      ],
    });

  it("allows existing references to be read with controls closed and rejects local paste/insertion", () => {
    editor = make(
      false,
      `<p>One</p><page-embed-component data-ref-id="${ref}" data-block-id="${block}"></page-embed-component>`
    );
    expect(editor.getJSON().content?.[1].attrs?.ref_id).toBe(ref);
    expect(editor.commands.insertOpaqueWorkItemEmbed({ ref_id: ref })).toBe(false);
    editor.commands.insertContent(`<page-embed-component data-ref-id="${ref}"></page-embed-component>`);
    expect(editor.getJSON().content?.filter(({ type }) => type === "page-embed-component")).toHaveLength(1);
  });

  it("registers before inserting and follows edits before the range without replacing the wrong text", async () => {
    editor = make(true);
    let finish!: (value: { ref_id: string; kind: "issue" }) => void;
    const running = insertRegisteredEmbed(
      editor,
      { from: 1, to: 6 },
      "issue",
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    expect(editor.getText()).toBe("@work");
    editor.commands.insertContentAt(1, "New ");
    finish({ ref_id: ref, kind: "issue" });
    await running;
    const payload = editor.getJSON();
    expect(editor.getText()).toContain("New");
    expect(editor.getText()).not.toContain("@work");
    expect(payload.content?.find((item) => item.type === "issue-embed-component")?.attrs).toMatchObject({
      kind: "issue",
      ref_id: ref,
      block_id: expect.any(String),
    });
  });

  it("does not insert after deletion/changed trigger text, denial, or mismatched ref kind", async () => {
    editor = make(true);
    let finish!: (value: { ref_id: string; kind: "issue" }) => void;
    const running = insertRegisteredEmbed(
      editor,
      { from: 1, to: 6 },
      "issue",
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    editor.commands.deleteRange({ from: 2, to: 4 });
    finish({ ref_id: ref, kind: "issue" });
    await running;
    const range = { from: 1, to: editor.state.doc.firstChild!.nodeSize - 1 };
    await insertRegisteredEmbed(editor, range, "issue", async () => null);
    await insertRegisteredEmbed(editor, range, "issue", async () => ({ ref_id: ref, kind: "page" }));
    expect(editor.getJSON().content?.map((item) => item.type)).toEqual(["paragraph"]);
  });
});
