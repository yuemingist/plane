/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { getBinaryDataFromDocumentEditorHTMLString } from "@plane/editor/server";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { runDocument } from "../../src/lib/page-protocol-document.worker";

const ref = "74183f8f-1ccf-4549-83fd-83c350cd0117";
const asset = "c4600292-ec61-42aa-a042-712d0256df19";
const start = (html = "<p>Legacy body</p>") =>
  Buffer.from(getBinaryDataFromDocumentEditorHTMLString(html, "A & B")).toString("base64");
const load = (binary: string, schemaVersion: 1 | 2) =>
  runDocument({ kind: "load", seed: "fixture", binary, html: null, title: "fixture", schemaVersion });

function candidate(build: (doc: Y.Doc) => void) {
  const binary = start();
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, Buffer.from(binary, "base64"));
    const vector = Y.encodeStateVector(doc);
    build(doc);
    return runDocument({ kind: "apply", binary, update: Y.encodeStateAsUpdate(doc, vector) });
  } finally {
    doc.destroy();
  }
}

const xml = (
  name: string,
  attrs: Record<string, string | number> = {},
  children: (Y.XmlElement | Y.XmlText)[] = []
) => {
  const element = new Y.XmlElement(name);
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value as string);
  element.insert(0, children);
  return element;
};
const paragraph = (text: string) => xml("paragraph", {}, [new Y.XmlText(text)]);

const roundtripHtml = [
  `<div data-type="columns" data-columns="2"><div data-type="column"><p data-id="stable-id">Left <span data-type="equation-inline" data-latex="x^2">x^2</span></p></div><div data-type="column"><p>Right</p></div></div>`,
  `<div data-type="tabs" data-active-index="1"><div data-type="tab" data-label="Visible"><p>One</p></div><div data-type="tab" data-label="Default"><p>Two</p></div></div>`,
  `<div data-type="mermaid" data-code="graph TD&#10;A--&gt;B"></div>`,
  `<div data-type="equation-block" data-latex="x^2"></div>`,
  `<div data-type="attachment" data-asset-id="${asset}" data-caption="report"></div>`,
  `<div data-type="video" data-asset-id="${asset}"></div>`,
  `<issue-embed-component data-ref-id="${ref}" data-kind="issue" data-block-id="stable-id"></issue-embed-component>`,
  `<page-embed-component data-ref-id="${asset}" data-kind="page"></page-embed-component>`,
].join("");

describe("trusted Page document schema v2", () => {
  it("round-trips the real shared server schema, Yjs, HTML, JSON and stable block identities", () => {
    const binary = start(roundtripHtml);
    expect(() => load(binary, 1)).toThrow();
    const result = load(binary, 2);
    expect(result.schemaVersion).toBe(2);
    expect(result.html).toContain('data-id="stable-id"');
    expect(result.html).toContain('data-active-index="1"');
    expect(result.html).toContain('data-type="equation-inline" data-latex="x^2"');
    expect(result.html).toContain('data-label="Visible"');
    expect(result.html).toContain(`data-ref-id="${ref}"`);
    expect(result.html).not.toMatch(/entity_identifier|storage_url/);
    expect(result.title).toBe("A & B");
    expect(load(result.binary, 2).json).toEqual(result.json);
  });

  it("probes the exact installed shared schema before advertising W3 capability", () => {
    expect(runDocument({ kind: "schema-probe" }).schemaVersion).toBe(2);
  });

  it("recognizes rich client updates without treating a legacy doc as rich", () => {
    expect(load(start(), 1).schemaVersion).toBe(1);
    expect(
      candidate((doc) => doc.getXmlFragment("default").push([xml("equationBlock", { latex: "x^2" })])).schemaVersion
    ).toBe(2);
  });

  it.each([
    ["diagram directives", () => xml("mermaidComponent", { code: '%%{init: {"securityLevel":"loose"}}%%\ngraph TD' })],
    ["diagram actions", () => xml("mermaidComponent", { code: 'flowchart TD\nclick A "https://example.invalid"' })],
    ["formula HTML", () => xml("equationBlock", { latex: "\\htmlClass{abc}{x}" })],
    ["non-asset URL", () => xml("videoComponent", { asset_id: "https://example.invalid" })],
    [
      "legacy ref payload",
      () => xml("issue-embed-component", { ref_id: ref, kind: "issue", entity_identifier: asset }),
    ],
    ["nonmatching ref kind", () => xml("page-embed-component", { ref_id: ref, kind: "issue" })],
    [
      "bad column count",
      () => xml("columns", { columns: 3 }, [xml("column", {}, [paragraph("a")]), xml("column", {}, [paragraph("b")])]),
    ],
    ["invalid child", () => xml("columns", { columns: 2 }, [paragraph("bad"), paragraph("also bad")])],
    [
      "invalid tab index",
      () =>
        xml("tabs", { activeIndex: 2 }, [
          xml("tab", { label: "one" }, [paragraph("a")]),
          xml("tab", { label: "two" }, [paragraph("b")]),
        ]),
    ],
    ["arbitrary style", () => xml("tabs", { activeIndex: 0, style: "position: fixed" })],
    [
      "direct issue mention",
      () => xml("paragraph", {}, [xml("mention", { entity_name: "issue", entity_identifier: asset })]),
    ],
  ] as const)("rejects %s without applying or broadcasting the candidate", (_name, make) => {
    expect(() => candidate((doc) => doc.getXmlFragment("default").push([make()]))).toThrow();
  });
});
