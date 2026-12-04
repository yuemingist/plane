/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { createHash } from "node:crypto";
import { parentPort } from "node:worker_threads";
import { Extension, getSchema } from "@tiptap/core";
import { initProseMirrorDoc, relativePositionToAbsolutePosition } from "@tiptap/y-tiptap";
import { generateHTML, generateJSON } from "@tiptap/html/server";
import { Node as ProseMirrorNode } from "@tiptap/pm/model";
import {
  CoreEditorExtensionsWithoutProps,
  DocumentEditorExtensionsWithoutProps,
  getBinaryDataFromDocumentEditorHTMLString,
} from "@plane/editor/server";
import * as Y from "yjs";
import { refAttrs, richSourceAttrs, validatePageSchema } from "./page-document-schema";

const MAX_BINARY = 10 * 1024 * 1024;
const selectionIds = Extension.create({
  name: "pageSelectionIds",
  addGlobalAttributes() {
    return [
      {
        types: [
          "paragraph",
          "heading",
          "codeBlock",
          "blockquote",
          "horizontalRule",
          "bulletList",
          "orderedList",
          "taskList",
          "listItem",
          "taskItem",
          "table",
          "tableRow",
          "tableCell",
          "tableHeader",
          "image",
          "imageComponent",
          "calloutComponent",
          "columns",
          "column",
          "tabs",
          "tab",
          "attachmentComponent",
          "videoComponent",
          "mermaidComponent",
          "equationBlock",
        ],
        attributes: {
          ...(CoreEditorExtensionsWithoutProps.some(({ name }) => name === "uniqueID")
            ? {}
            : {
                id: {
                  default: null,
                  parseHTML: (element) =>
                    (element as unknown as { getAttribute: (key: string) => string | null }).getAttribute("data-id"),
                  renderHTML: (attrs) => (attrs.id ? { "data-id": attrs.id } : {}),
                },
              }),
          "data-id": {
            default: null,
            parseHTML: () => null,
            renderHTML: (attrs) => (attrs["data-id"] && !attrs.id ? { "data-id": attrs["data-id"] } : {}),
          },
        },
      },
    ];
  },
});
const extensions = [...CoreEditorExtensionsWithoutProps, ...DocumentEditorExtensionsWithoutProps, selectionIds];
const schema = getSchema(extensions);

type Selection = { from: string; to: string; block_id: string; quote: string; prefix?: string; suffix?: string };

export type DocumentRequest =
  | { kind: "schema-probe" }
  | { kind: "load"; seed: string; binary: string | null; html: string | null; title: string; schemaVersion?: 1 | 2 }
  | { kind: "apply"; binary: string; update: Uint8Array }
  | { kind: "sync"; binary: string; vector: Uint8Array }
  | { kind: "selections"; binary: string; selections: Selection[]; strict: boolean };

export type DocumentResult = {
  binary: string;
  html: string;
  json: object;
  title: string;
  delta?: Uint8Array;
  vector?: Uint8Array;
  attached?: boolean[];
  schemaVersion?: 1 | 2;
};

function validateValue(value: unknown, key: string, depth = 0): void {
  if (depth > 4) throw new Error("Attribute depth");
  if (value == null || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) return;
  if (typeof value === "string") {
    // eslint-disable-next-line no-control-regex -- Reject unsafe control characters in document attributes.
    if (value.length > 8192 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(value))
      throw new Error("Attribute size");
    // eslint-disable-next-line no-control-regex -- Strip controls before checking for obfuscated URLs or markup.
    const normalized = value.replace(/[\s\u0000-\u0020]+/gu, "").toLowerCase();
    if (/javascript:|vbscript:|data:text\/html|expression\(|@import|<script|url\(/iu.test(normalized)) {
      throw new Error("Unsafe attribute");
    }
    if (
      /^(href|src|url)$/iu.test(key) &&
      (/^[/\\]{2}/u.test(normalized) ||
        (/^[a-z][a-z0-9+.-]*:/u.test(normalized) && !(key === "href" && /^(https?|mailto):/u.test(normalized))))
    )
      throw new Error("Unsafe URL");
    return;
  }
  if (Object.getPrototypeOf(value) !== Object.prototype || !value || typeof value !== "object")
    throw new Error("Invalid attribute");
  const entries = Object.entries(value);
  if (entries.length > 32) throw new Error("Attribute size");
  for (const [k, v] of entries) {
    if (k === "__proto__" || k === "constructor" || k === "prototype" || /^on[a-z]/iu.test(k))
      throw new Error("Invalid attribute key");
    validateValue(v, k, depth + 1);
  }
}

function validateDocument(doc: Y.Doc) {
  if (doc.store.pendingStructs || doc.store.pendingDs) throw new Error("Unresolved update dependencies");
  let nodes = 0;
  const visit = (parent: Y.XmlFragment | Y.XmlElement, depth: number, title: boolean) => {
    if (depth > 32) throw new Error("Document depth");
    for (const child of parent.toArray()) {
      if (++nodes > 10_000) throw new Error("Document node limit");
      if (child instanceof Y.XmlElement) {
        const spec = schema.nodes[child.nodeName];
        if (
          !spec ||
          (title && (child.nodeName !== "heading" || Number(child.getAttribute("level") ?? 1) !== 1 || depth > 0)) ||
          /iframe|script/iu.test(child.nodeName)
        ) {
          throw new Error("Unsupported document node");
        }
        const attrs = child.getAttributes();
        if (
          child.nodeName === "mention" &&
          ["issue", "page", "work-item", "work_item"].includes(String(attrs.entity_name))
        )
          throw new Error("Legacy direct reference");
        const embed = child.nodeName === "issue-embed-component" || child.nodeName === "page-embed-component";
        for (const [key, value] of Object.entries(attrs)) {
          if (!Object.hasOwn(spec.spec.attrs ?? {}, key)) throw new Error("Unknown node attribute");
          // Shared legacy read attrs default to undefined in the editor codec. No value may survive.
          if (embed && !refAttrs.has(key) && value !== undefined) throw new Error("Unexpected reference attribute");
          if (
            richSourceAttrs.has(key) &&
            (child.nodeName === "mermaidComponent" || child.nodeName.startsWith("equation"))
          )
            continue;
          validateValue(value, key);
        }
        visit(child, depth + 1, title);
      } else if (child instanceof Y.XmlText) {
        for (const segment of child.toDelta() as { insert: unknown; attributes?: Record<string, unknown> }[]) {
          if (typeof segment.insert !== "string") throw new Error("Unsupported text payload");
          for (const [mark, attrs] of Object.entries(segment.attributes ?? {})) {
            // y-prosemirror suffixes overlapping marks with a hash.
            if (title || !schema.marks[mark.split("--")[0]]) throw new Error("Unknown mark");
            validateValue(attrs, mark);
          }
        }
      } else throw new Error("Unsupported collaboration type");
    }
  };
  for (const [name, root] of doc.share) {
    if (
      (name !== "default" && name !== "title") ||
      !(root instanceof Y.XmlFragment) ||
      root instanceof Y.XmlElement ||
      root._map.size
    ) {
      throw new Error("Unsupported collaboration root");
    }
    visit(root, 0, name === "title");
  }
}

function emptyDoc(): Y.Doc {
  const doc = new Y.Doc();
  doc.getXmlFragment("default");
  doc.getXmlFragment("title");
  return doc;
}

function seedMissingRoots(doc: Y.Doc, seed: string, html: string | null, title: string, body: boolean) {
  const generated = emptyDoc();
  try {
    Y.applyUpdate(generated, getBinaryDataFromDocumentEditorHTMLString(html ?? "<p></p>", title));
    // Both nodes must seed identical Yjs identities when opening an HTML-only legacy page.
    const clientId = createHash("sha256").update(seed).digest().readUInt32BE(0) || 1;
    if (doc.store.clients.has(clientId)) throw new Error("Migration seed collision");
    doc.clientID = clientId;
    doc.transact(() => {
      for (const fragment of body ? ["default", "title"] : ["title"]) {
        const children = generated
          .getXmlFragment(fragment)
          .toArray()
          .map((node) => {
            if (node instanceof Y.XmlElement || node instanceof Y.XmlText) return node.clone();
            throw new Error("Invalid legacy node");
          });
        doc.getXmlFragment(fragment).insert(0, children);
      }
    });
  } finally {
    generated.destroy();
  }
}

function mapSelections(doc: Y.Doc, selections: Selection[], strict: boolean): boolean[] {
  const fragment = doc.getXmlFragment("default");
  const state = initProseMirrorDoc(fragment, schema);
  return selections.map((entry) => {
    const blocks: { node: ProseMirrorNode; pos: number }[] = [];
    state.doc.descendants((node, pos) => {
      if (node.isTextblock && (node.attrs.id === entry.block_id || node.attrs["data-id"] === entry.block_id))
        blocks.push({ node, pos });
    });
    const block = blocks[0];
    if (!block || blocks.length !== 1) return false;
    const start = block.pos + 1;
    const end = start + block.node.content.size;
    try {
      const resolve = (bytes: string) => {
        const binary = Buffer.from(bytes, "base64url");
        if (!binary.length || binary.length > 512 || binary.toString("base64url") !== bytes)
          throw new Error("bad relpos");
        return relativePositionToAbsolutePosition(doc, fragment, Y.decodeRelativePosition(binary), state.mapping);
      };
      const from = resolve(entry.from);
      const to = resolve(entry.to);

      if (
        from !== null &&
        to !== null &&
        from < to &&
        from >= start &&
        to <= end &&
        state.doc.textBetween(from, to) === entry.quote &&
        (!entry.prefix || state.doc.textBetween(start, from).endsWith(entry.prefix)) &&
        (!entry.suffix || state.doc.textBetween(to, end).startsWith(entry.suffix))
      )
        return true;
    } catch {
      /* Old RelativePosition may no longer resolve in the current revision. */
    }
    if (strict || !entry.prefix || !entry.suffix) return false;
    const needle = `${entry.prefix}${entry.quote}${entry.suffix}`;
    const at = block.node.textContent.indexOf(needle);
    return at >= 0 && block.node.textContent.indexOf(needle, at + 1) === -1;
  });
}

const probeId = "3dc46695-531e-4495-b317-cc85a4c686fe";
const schemaProbe = [
  '<div data-type="columns" data-columns="2"><div data-type="column"><p>First</p></div><div data-type="column"><p>Second</p></div></div>',
  '<div data-type="tabs" data-active-index="1"><div data-type="tab" data-label="One"><p>One</p></div><div data-type="tab" data-label="Two"><p>Two</p></div></div>',
  '<p>Inline <span data-type="equation-inline" data-latex="x^2">x^2</span></p>',
  `<div data-type="equation-block" data-latex="x^2" data-id="${probeId}"></div>`,
  `<div data-type="mermaid" data-code="graph TD&#10;A--&gt;B" data-id="${probeId}"></div>`,
  `<div data-type="attachment" data-id="${probeId}" data-asset-id="${probeId}"></div>`,
  `<div data-type="video" data-id="${probeId}" data-asset-id="${probeId}"></div>`,
  `<issue-embed-component data-block-id="${probeId}" data-kind="issue" data-ref-id="${probeId}"></issue-embed-component>`,
  `<page-embed-component data-block-id="${probeId}" data-kind="page" data-ref-id="${probeId}"></page-embed-component>`,
].join("");

export function runDocument(request: DocumentRequest): DocumentResult {
  if (request.kind === "schema-probe") {
    const binary = Buffer.from(getBinaryDataFromDocumentEditorHTMLString(schemaProbe, "Schema probe")).toString(
      "base64"
    );
    const check = runDocument({
      kind: "load",
      schemaVersion: 2,
      seed: "probe",
      binary,
      title: "Schema probe",
      html: null,
    });
    const expected = ["columns", "tabs", "equation-inline", "equation-block", "mermaid", "attachment", "video"];
    if (
      !expected.every((kind) => check.html.includes(`data-type="${kind}"`)) ||
      check.html.split(`data-id="${probeId}"`).length !== 5 ||
      check.html.split(`data-block-id="${probeId}"`).length !== 3 ||
      !check.html.includes(`data-kind="page"`) ||
      !check.html.includes(`data-kind="issue"`) ||
      /entity_identifier|project_identifier|workspace_identifier/u.test(check.html)
    )
      throw new Error("Incomplete shared rich schema");
    return check;
  }
  const doc = emptyDoc();
  try {
    if (request.binary) {
      if (request.binary.length > (MAX_BINARY * 4) / 3 + 4) throw new Error("Document size");
      Y.applyUpdate(doc, Buffer.from(request.binary, "base64"));
    }
    if (request.kind === "load" && (!request.binary || doc.getXmlFragment("title").length === 0)) {
      seedMissingRoots(doc, request.seed, request.html, request.title, !request.binary);
    }
    if (request.kind === "sync") {
      if (request.vector.byteLength > 8192) throw new Error("State vector size");
      const delta = Y.encodeStateAsUpdate(doc, request.vector);
      return { binary: "", html: "", json: {}, title: "", vector: Y.encodeStateVector(doc), delta };
    }
    if (request.kind === "apply") Y.applyUpdate(doc, request.update);
    validateDocument(doc);
    if (request.kind === "selections") {
      return {
        binary: "",
        html: "",
        json: {},
        title: "",
        attached: mapSelections(doc, request.selections, request.strict),
      };
    }
    const binary = Y.encodeStateAsUpdate(doc);
    if (binary.byteLength > MAX_BINARY) throw new Error("Document size");
    const projected = initProseMirrorDoc(doc.getXmlFragment("default"), schema).doc;
    const titleNode = initProseMirrorDoc(doc.getXmlFragment("title"), schema).doc;
    projected.check();
    titleNode.check();
    // PM mapping can delete malformed Yjs children instead of throwing. Reject that input, not just its PM view.
    if (!Buffer.from(binary).equals(Y.encodeStateAsUpdate(doc))) throw new Error("Lossy Yjs projection");
    const schemaVersion = validatePageSchema(projected);
    if (request.kind === "load" && schemaVersion > (request.schemaVersion ?? 1))
      throw new Error("Unexpected document schema");
    const json = projected.toJSON() as object;
    const html = generateHTML(json, extensions);
    if (schemaVersion === 2) {
      // Do not accept a binary/JSON projection that the shared HTML schema silently changes.
      const roundtrip = ProseMirrorNode.fromJSON(schema, generateJSON(html, extensions));
      if (!roundtrip.eq(projected)) throw new Error("Lossy rich document HTML");
    }
    return { binary: Buffer.from(binary).toString("base64"), html, json, title: titleNode.textContent, schemaVersion };
  } finally {
    doc.destroy();
  }
}

if (parentPort) {
  parentPort.on("message", ({ id, request }: { id: number; request: DocumentRequest }) => {
    try {
      parentPort?.postMessage({ id, result: runDocument(request) });
    } catch {
      parentPort?.postMessage({ id, invalid: true });
    }
  });
}
