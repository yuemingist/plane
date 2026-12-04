/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { Node } from "@tiptap/pm/model";

const UUID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/u;
const INTERNAL_ID = /^[a-zA-Z\d_-]{1,200}$/u;
const layouts = new Set(["columns", "tabs"]);
const refs = { "issue-embed-component": "issue", "page-embed-component": "page" } as const;
const assetNodes = new Set(["attachmentComponent", "videoComponent"]);
// eslint-disable-next-line no-control-regex -- Reject these control characters in stored rich sources.
const unsafeControls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;
// Match the editor render guards before accepting any source into the canonical document.
const externalSource = /(?:\b(?:https?|data|javascript|file|ftp|blob):|\/\/|(?:&#?|#)\w+;)/iu;
const unsafeMermaid =
  /%%\s*\{|<\/?|^\s*---|@import|url\s*\(|\b(?:click|href|call|link|links|htmlLabels|image|img|icon|style|classDef|linkStyle)\b/imu;
const unsafeLatex =
  /\\(?:href|url|includegraphics|html[a-z]*|style|class|cssId|unicode|def|gdef|edef|xdef|let|futurelet|newcommand|renewcommand|global|csname)\b|[<>]/iu;

function text(value: unknown, size: number, pattern: RegExp, required = false): value is string {
  return (
    typeof value === "string" &&
    value.length <= size &&
    (!required || !!value.trim()) &&
    !unsafeControls.test(value) &&
    !pattern.test(value)
  );
}

function balancedBraces(source: string): boolean {
  let depth = 0;
  for (const char of source) {
    if (char === "{" && ++depth > 32) return false;
    if (char === "}" && --depth < 0) return false;
  }
  return depth === 0;
}

export function validatePageSchema(doc: Node): 1 | 2 {
  let version: 1 | 2 = 1;
  function visit(node: Node, inLayout: boolean) {
    const name = node.type.name;
    const a = node.attrs;
    const layout = layouts.has(name);
    if (layout && inLayout) throw new Error("Nested page layout");
    switch (name) {
      case "columns":
        if (!Number.isInteger(a.columns) || a.columns !== node.childCount || a.columns < 2 || a.columns > 4)
          throw new Error("Invalid column count");
        break;
      case "tabs":
        if (
          !Number.isInteger(a.activeIndex) ||
          a.activeIndex < 0 ||
          a.activeIndex >= node.childCount ||
          node.childCount < 2 ||
          node.childCount > 10
        )
          throw new Error("Invalid tab index");
        break;
      case "tab":
        if (!text(a.label, 80, /[<>\r\n\t]/u, true) || a.label !== a.label.trim()) throw new Error("Invalid tab label");
        break;
      case "mermaidComponent":
        if (!text(a.code, 10_000, unsafeMermaid) || externalSource.test(a.code))
          throw new Error("Invalid diagram source");
        break;
      case "equationBlock":
      case "equationInline":
        if (!text(a.latex, 2_000, unsafeLatex) || externalSource.test(a.latex) || !balancedBraces(a.latex))
          throw new Error("Invalid equation source");
        break;
      case "attachmentComponent":
      case "videoComponent":
        if (
          (a.asset_id !== null && (typeof a.asset_id !== "string" || !UUID.test(a.asset_id))) ||
          (a.caption !== null && (!text(a.caption, 200, /[<>\r\n]/u, true) || a.caption !== a.caption.trim()))
        )
          throw new Error("Invalid private asset node");
        break;
      case "issue-embed-component":
      case "page-embed-component":
        if (
          typeof a.ref_id !== "string" ||
          !UUID.test(a.ref_id) ||
          a.kind !== refs[name] ||
          (a.block_id !== null && (typeof a.block_id !== "string" || !INTERNAL_ID.test(a.block_id)))
        )
          throw new Error("Invalid opaque reference");
        break;
    }
    if (
      layout ||
      name === "column" ||
      name === "tab" ||
      name in refs ||
      assetNodes.has(name) ||
      name === "mermaidComponent" ||
      name === "equationBlock" ||
      name === "equationInline"
    )
      version = 2;
    node.forEach((child) => visit(child, inLayout || layout));
  }
  visit(doc, false);
  return version;
}

export const refAttrs = new Set(["ref_id", "kind", "block_id"]);
export const richSourceAttrs = new Set(["code", "latex"]);
