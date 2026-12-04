/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
import { isValidAssetId } from "@plane/utils";

export const ALLOWED_COLUMN_CHILD_CONTENT =
  "(paragraph | heading | bulletList | orderedList | taskList | blockquote | codeBlock | horizontalRule | table | calloutComponent | image | imageComponent | attachmentComponent | videoComponent | mermaidComponent | equationBlock)+";

export const MIN_COLUMNS_COUNT = 2;
export const MAX_COLUMNS_COUNT = 4;

export const MIN_TABS_COUNT = 2;
export const MAX_TABS_COUNT = 10;
export const MAX_TAB_LABEL_LENGTH = 80;

export const MAX_ASSET_CAPTION_LENGTH = 200;
export const MAX_MERMAID_CODE_LENGTH = 10000;
export const MAX_EQUATION_LATEX_LENGTH = 2000;

export const clampIntegerRange = (value: unknown, min: number, max: number, fallback: number): number => {
  const parsed =
    typeof value === "number" ? value : typeof value === "string" ? Number.parseInt(value, 10) : Number.NaN;
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(parsed)));
};

export const clampColumnsCount = (value: unknown): number =>
  clampIntegerRange(value, MIN_COLUMNS_COUNT, MAX_COLUMNS_COUNT, MIN_COLUMNS_COUNT);

export const clampTabIndex = (value: unknown, tabCount = MAX_TABS_COUNT): number => {
  const maxIndex = Math.max(0, Math.min(MAX_TABS_COUNT, tabCount) - 1);
  return clampIntegerRange(value, 0, maxIndex, 0);
};

export const sanitizeTabLabel = (value: unknown): string => {
  if (typeof value !== "string") return "1";
  const plain = value
    .replace(/<[^>]*>|[<>]/g, "")
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, MAX_TAB_LABEL_LENGTH);
  return plain || "1";
};

export const sanitizeBlockId = (value: unknown): string | null =>
  typeof value === "string" && /^[a-zA-Z\d_-]{1,200}$/u.test(value) ? value : null;

export function blockIdentityHTML(attrs: Record<string, unknown>): Record<string, string> {
  const id = sanitizeBlockId(attrs["data-id"]);
  return id ? { "data-id": id } : {};
}

export const sanitizeAssetId = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  // Reject URLs, signed query strings, and arbitrary protocols; only accept plain asset UUIDs
  if (!isValidAssetId(trimmed) || trimmed !== trimmed.toLowerCase()) return null;
  return trimmed;
};

export const sanitizeAssetCaption = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const normalized = value
    .replace(/[\r\n]+/g, " ")
    // oxlint-disable-next-line no-control-regex -- Intentional C0/DEL control-character sanitization in captions.
    .replace(/[<>\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, "")
    .trim()
    .slice(0, MAX_ASSET_CAPTION_LENGTH);
  return normalized || null;
};

export const clampTextLength = (value: unknown, maxLength: number, fallback = ""): string => {
  if (typeof value !== "string") return fallback;
  return value.slice(0, maxLength);
};

// oxlint-disable-next-line no-control-regex -- Intentional C0/DEL control-character guard for Mermaid/LaTeX inputs.
const controls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;
const externalSource = /(?:\b(?:https?|data|javascript|file|ftp|blob):|\/\/|(?:&#?|#)\w+;)/iu;

export function isSafeMermaidSource(code: string): boolean {
  return (
    code.length <= MAX_MERMAID_CODE_LENGTH &&
    !controls.test(code) &&
    !externalSource.test(code) &&
    !/%%\s*\{|<\/?|^\s*---|@import|url\s*\(|\b(?:click|href|call|link|links|htmlLabels|image|img|icon|style|classDef|linkStyle)\b/imu.test(
      code
    )
  );
}

export function isSafeLatex(latex: string): boolean {
  if (
    latex.length > MAX_EQUATION_LATEX_LENGTH ||
    externalSource.test(latex) ||
    controls.test(latex) ||
    /\\(?:href|url|includegraphics|html[a-z]*|style|class|cssId|unicode|def|gdef|edef|xdef|let|futurelet|newcommand|renewcommand|global|csname)\b|[<>]/iu.test(
      latex
    )
  )
    return false;
  let depth = 0;
  for (const char of latex) {
    if (char === "{" && ++depth > 32) return false;
    if (char === "}") depth--;
    if (depth < 0) return false;
  }
  return depth === 0;
}

export function getPrivateAssetProxyUrl(url: unknown, assetId: string, mode: "src" | "download", origin: string) {
  if (typeof url !== "string" || !sanitizeAssetId(assetId)) return null;
  try {
    const proxy = new URL(url, origin);
    const base = new URL(API_BASE_URL || "/", origin);
    const expectedPrefix = base.pathname.replace(/\/$/u, "") + "/api/assets/v2/workspaces/";
    if (
      proxy.origin !== base.origin ||
      !/^https?:$/u.test(proxy.protocol) ||
      proxy.username ||
      proxy.password ||
      proxy.search ||
      proxy.hash ||
      !proxy.pathname.startsWith(expectedPrefix)
    )
      return null;
    const path = proxy.pathname.slice(expectedPrefix.length);
    const match = /^[^/]+\/(?:projects\/[^/]+\/)?(download\/)?([^/]+)\/$/u.exec(path);
    if (!match || Boolean(match[1]) !== (mode === "download") || match[2] !== assetId) return null;
    return proxy.href;
  } catch {
    return null;
  }
}

const svgNamespace = "http://www.w3.org/2000/svg";
const allowedElements = new Set([
  "svg",
  "g",
  "defs",
  "marker",
  "path",
  "rect",
  "circle",
  "ellipse",
  "polygon",
  "polyline",
  "line",
  "text",
  "tspan",
  "title",
  "desc",
]);
const allowedAttributes = new Set([
  "id",
  "class",
  "viewBox",
  "width",
  "height",
  "x",
  "y",
  "x1",
  "x2",
  "y1",
  "y2",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "d",
  "points",
  "transform",
  "dy",
  "dx",
  "text-anchor",
  "dominant-baseline",
  "marker-start",
  "marker-end",
  "markerHeight",
  "markerWidth",
  "markerUnits",
  "orient",
  "refX",
  "refY",
  "fill",
  "fill-opacity",
  "stroke",
  "stroke-width",
  "stroke-dasharray",
  "stroke-linecap",
  "stroke-linejoin",
  "preserveAspectRatio",
  "role",
]);

const trustedSvgStyle = [
  'svg{font-family:"trebuchet ms",verdana,arial,sans-serif;font-size:16px}',
  ".node rect,.node polygon,.node circle,.node ellipse{fill:#eef2ff;stroke:#536797}",
  ".cluster rect{fill:#f8fafc;stroke:#94a3b8}",
  ".edgeLabel rect,rect.background{fill:rgba(248,250,252,0.9);stroke:none}",
  ".flowchart-link,.transition,.relation,.relationshipLine,.edgePaths path,.messageLine0,.messageLine1,.actor-line{fill:none;stroke:#35476b}",
  ".marker,.arrowMarkerPath{fill:#35476b;stroke:#35476b}",
  'text,tspan{fill:#1f2937;font-family:"trebuchet ms",verdana,arial,sans-serif}',
  "svg.flowchart .rough-node .label text,svg.flowchart .node .label text,svg.flowchart .image-shape .label text,svg.flowchart .icon-shape .label text,.flowchartTitleText,.statediagramTitleText,.classTitleText,text.actor,text.slice{text-anchor:middle}",
  ".flowchartTitleText,.statediagramTitleText,.classTitleText{font-size:18px}",
  ".pieTitleText{text-anchor:middle;font-size:25px}",
].join("");

const maxSvgViewportDimension = 10_000;

function normalizeSvgDimensions(svg: Element) {
  const widthAttr = svg.getAttribute("width")?.trim() ?? "";
  if (widthAttr && !widthAttr.endsWith("%")) return;
  const parts = svg
    .getAttribute("viewBox")
    ?.trim()
    .split(/[\s,]+/u)
    .map(Number);
  if (
    !parts ||
    parts.length !== 4 ||
    !parts.every(Number.isFinite) ||
    parts[2] <= 0 ||
    parts[3] <= 0 ||
    parts[2] > maxSvgViewportDimension ||
    parts[3] > maxSvgViewportDimension
  )
    return;
  svg.setAttribute("width", String(parts[2]));
  if (!svg.getAttribute("height")?.trim()) svg.setAttribute("height", String(parts[3]));
}

/** Rebuild a small vector subset. Never return raw render output, event handlers, styles or resource references. */
export function sanitizeSvgMarkup(markup: string): string {
  if (typeof DOMParser === "undefined" || markup.length > 512_000 || /<!DOCTYPE|<!ENTITY/iu.test(markup)) return "";
  try {
    const parsed = new DOMParser().parseFromString(markup, "image/svg+xml");
    const root = parsed.documentElement;
    if (root.localName !== "svg" || root.namespaceURI !== svgNamespace || parsed.querySelector("parsererror"))
      return "";
    const safeDoc = document.implementation.createDocument(null, "");
    const safeRoot = safeDoc.createElementNS(svgNamespace, "svg");
    safeRoot.setAttribute("xmlns", svgNamespace);
    let elements = 0;
    function copy(source: Element, target: Element, depth: number) {
      if (depth > 32 || ++elements > 4000) throw new Error("Diagram is too complex");
      for (const attr of source.attributes) {
        if (attr.namespaceURI || !allowedAttributes.has(attr.name)) continue;
        const marker = attr.name === "marker-start" || attr.name === "marker-end";
        if (marker ? !/^url\(#[\w-]+\)$/u.test(attr.value) : /url|https?:|data:|[@<>]/iu.test(attr.value)) continue;
        target.setAttribute(attr.name, attr.value);
      }
      for (const child of source.childNodes) {
        if (child.nodeType === 3) target.append(safeDoc.createTextNode(child.textContent ?? ""));
        if (child.nodeType !== 1) continue;
        const element = child as Element;
        if (element.namespaceURI !== svgNamespace || !allowedElements.has(element.localName)) continue;
        const out = safeDoc.createElementNS(svgNamespace, element.localName);
        copy(element, out, depth + 1);
        target.append(out);
      }
    }
    copy(root, safeRoot, 0);
    normalizeSvgDimensions(safeRoot);
    const style = safeDoc.createElementNS(svgNamespace, "style");
    style.textContent = trustedSvgStyle;
    safeRoot.prepend(style);
    return new XMLSerializer().serializeToString(safeRoot);
  } catch {
    return "";
  }
}

/** Mermaid sandbox mode returns an iframe; extract the SVG without attaching the iframe or parsing HTML. */
export function extractMermaidSandboxSvg(markup: string): string {
  const encoded = /\bsrc="data:text\/html;charset=UTF-8;base64,([A-Za-z0-9+/=]+)"/u.exec(markup)?.[1];
  if (!encoded || encoded.length > 700_000) return "";
  try {
    const body = new TextDecoder("utf-8", { fatal: true }).decode(
      Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0))
    );
    const start = body.indexOf("<svg ");
    const end = body.lastIndexOf("</svg>");
    return start >= 0 && end > start ? sanitizeSvgMarkup(body.slice(start, end + 6)) : "";
  } catch {
    return "";
  }
}
