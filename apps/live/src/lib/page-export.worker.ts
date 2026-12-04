/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { parentPort } from "node:worker_threads";
import { isAbsolute } from "node:path";
import { Font } from "@react-pdf/renderer";
import { convertHTMLDocumentToAllFormats } from "@plane/editor/server";
import { convertHTMLToMarkdown } from "@plane/utils";
import sharp from "sharp";
import { renderPlaneDocToPdfBuffer } from "@/lib/pdf";
import type { TipTapDocument, TipTapNode } from "@/lib/pdf/types";

export type RenderInput = {
  format: "markdown" | "pdf";
  title: string;
  html: string;
  assets: Record<string, { data: string; mime: string }>;
};
const assetPath = /^assets\/[a-f\d-]{36}\.(png|jpe?g|webp)$/u;
const imageMime = new Set(["image/png", "image/jpeg", "image/webp"]);
const markTypes = new Set(["bold", "italic", "underline", "strike", "code"]);
const nodeTypes = new Set([
  "doc",
  "text",
  "paragraph",
  "heading",
  "blockquote",
  "bulletList",
  "orderedList",
  "listItem",
  "taskList",
  "taskItem",
  "horizontalRule",
  "hardBreak",
  "codeBlock",
  "table",
  "tableRow",
  "tableCell",
  "tableHeader",
]);

const placeholder = (text: string): TipTapNode => ({ type: "paragraph", content: [{ type: "text", text }] });

function safeDocument(doc: TipTapDocument, images: Map<string, string>): TipTapDocument {
  let count = 0;
  const visit = (node: TipTapNode, depth: number): TipTapNode => {
    if (++count > 12_000 || depth > 32) throw new Error("Document size");
    if (node.type === "image" || node.type === "imageComponent") {
      const src = typeof node.attrs?.src === "string" ? images.get(node.attrs.src) : undefined;
      return src ? { type: "image", attrs: { src } } : placeholder("[Image]");
    }
    if (!nodeTypes.has(node.type)) return placeholder("[Content]");
    const attrs: Record<string, unknown> = {};
    if (node.type === "heading") attrs.level = Math.min(6, Math.max(1, Number(node.attrs?.level) || 1));
    if (node.type === "taskItem") attrs.checked = node.attrs?.checked === true;
    for (const key of ["colspan", "rowspan"]) {
      if (node.type === "tableCell" || node.type === "tableHeader")
        attrs[key] = Math.min(12, Math.max(1, Number(node.attrs?.[key]) || 1));
    }
    return {
      type: node.type,
      ...(Object.keys(attrs).length ? { attrs } : {}),
      ...(typeof node.text === "string" ? { text: node.text } : {}),
      ...(node.marks
        ? { marks: node.marks.filter((mark) => markTypes.has(mark.type)).map(({ type }) => ({ type })) }
        : {}),
      ...(node.content ? { content: node.content.map((child) => visit(child, depth + 1)) } : {}),
    };
  };
  return visit(doc, 0) as TipTapDocument;
}

async function render({ format, title, html, assets }: RenderInput): Promise<Buffer> {
  if (format === "markdown") {
    const name = title.replace(/([\\[\]!])/gu, "\\$1");
    // User text must not turn into raw HTML in the downloaded Markdown.
    return Buffer.from(
      convertHTMLToMarkdown({ description_html: html, metaData: { file_assets: [], user_mentions: [] }, name }).replace(
        /</gu,
        "&lt;"
      )
    );
  }
  const images = new Map<string, string>();
  let total = 0;
  for (const [key, stored] of Object.entries(assets)) {
    if (!assetPath.test(key) || !stored || !imageMime.has(stored.mime) || typeof stored.data !== "string") continue;
    const input = Buffer.from(stored.data, "base64");
    total += input.byteLength;
    if (input.byteLength > 8 * 1024 * 1024 || total > 24 * 1024 * 1024) throw new Error("Image size");
    const image = sharp(input, { limitInputPixels: 16_000_000, failOn: "error" });
    // eslint-disable-next-line no-await-in-loop -- Validate each image before decoding the next to bound memory.
    const metadata = await image.metadata();
    if (!["png", "jpeg", "webp"].includes(metadata.format ?? "")) continue;
    // eslint-disable-next-line no-await-in-loop -- Finish rendering this image before decoding the next.
    const output = await image.resize(1200, 1200, { fit: "inside", withoutEnlargement: true }).png().toBuffer();
    images.set(key, `data:image/png;base64,${output.toString("base64")}`);
  }
  const projection = convertHTMLDocumentToAllFormats({ document_html: html, variant: "document" });
  const doc = safeDocument(projection.description_json as TipTapDocument, images);
  // Local deployment configuration only; the request cannot select a font or a fetch URL.
  const font = process.env.PAGE_EXPORT_PDF_FONT_PATH;
  if (font && !isAbsolute(font)) throw new Error("Export font must be a local absolute path");
  if (font) {
    Font.register({
      family: "PageExport",
      fonts: [
        { src: font, fontStyle: "normal" },
        { src: font, fontStyle: "italic" },
      ],
    });
  }
  return renderPlaneDocToPdfBuffer(doc, {
    title,
    noAssets: images.size === 0,
    fontFamily: font ? "PageExport" : undefined,
  });
}

parentPort?.on("message", (input: RenderInput) => {
  void render(input)
    .then((data) => parentPort?.postMessage(data))
    .catch(() => parentPort?.postMessage(null));
});
