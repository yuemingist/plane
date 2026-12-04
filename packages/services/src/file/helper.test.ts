/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it } from "vitest";
import { getAssetIdFromUrl, getFileMetaDataForUpload } from "./helper";

describe("getAssetIdFromUrl", () => {
  it.each([
    ["https://cdn.plane.so/ws-id/abc-image.png", "abc-image.png"],
    ["https://cdn.plane.so/ws-id/image.png?id=5614&token=xyz", "image.png"],
    ["https://cdn.plane.so/ws-id/10315?size=medium", "10315"],
    ["https://cdn.plane.so/ws-id/thumb.png#frag", "thumb.png"],
    ["https://cdn.plane.so/ws-id/image.png/?id=5614", "image.png"],
    ["asset-uuid", "asset-uuid"],
  ])("extracts asset id from %j", (input, expected) => {
    expect(getAssetIdFromUrl(input)).toBe(expected);
  });

  // the key is placed in an API path, so it must always be a single, plain path segment
  it.each([
    ["https://cdn.plane.so/ws-id/..", ""],
    ["https://cdn.plane.so/ws-id/%2e%2e/", ""],
    ["https://cdn.plane.so/ws-id/a%2Fb", ""],
    ["https://cdn.plane.so/ws-id/a%5cb", ""],
    ["https://cdn.plane.so/ws-id/a\\b", "b"],
    ["https://cdn.plane.so/ws-id/a\tb.png", "ab.png"],
    ["custom://cdn.plane.so/ws-id/a\\b", ""],
    ["https://", ""],
  ])("keeps the key of %j to a single path segment", (input, expected) => {
    expect(getAssetIdFromUrl(input)).toBe(expected);
  });
});

describe("page-only plaintext uploads", () => {
  const optIn = { allowPagePlainText: true };

  it.each(["text/plain", ""])("validates a short UTF-8 TXT with browser MIME %j", async (type) => {
    const file = new File(["\uFEFFNotes 页面 📄\r\n\t1 < 2, UTF-8"], "Résumé.TXT", { type });
    expect(await getFileMetaDataForUpload(file, optIn)).toEqual({
      name: file.name,
      size: file.size,
      type: "text/plain",
    });
    expect((await getFileMetaDataForUpload(file)).type).toBe("");
  });

  it.each([
    ".hidden.txt",
    "../note.txt",
    "folder\\note.txt",
    "note%2ftest.txt",
    "script.js.txt",
    "vector.svg.TXT",
    "binary.exe..txt",
    "name.txt\u200e",
    "note.md",
    "note.csv",
    "file.txt.bak",
  ])("rejects a disguised or out-of-scope name %j", async (name) => {
    const file = new File(["A benign display name must be plain and match the permitted subtype"], name, {
      type: "text/plain",
    });
    expect((await getFileMetaDataForUpload(file, optIn)).type).toBe("");
  });

  it.each(["text/html", "image/svg+xml", "application/octet-stream"])(
    "does not trust unrelated MIME %s",
    async (type) => {
      const file = new File(["Plain text"], "test.txt", { type });
      expect((await getFileMetaDataForUpload(file, optIn)).type).toBe("");
    }
  );

  it.each([
    "",
    "#!/usr/bin/env sh\necho test",
    "<root>xml</root>",
    "Leading text\n<svg></svg>",
    "a\u0000b",
    "x\u0085y",
    new Uint8Array([0xc3, 0x28, 0xf0]),
    new Uint8Array([0xff, 0xfe, 0x41, 0x00]),
    new Uint8Array(1024 * 1024 + 1).fill(0x41),
  ])("rejects malformed, active, binary or oversized TXT #%#", async (contents) => {
    const file = new File([contents], "test.txt", { type: "text/plain" });
    expect((await getFileMetaDataForUpload(file, optIn)).type).toBe("");
  });

  it("rejects binary tails and signatures disguised as TXT but preserves PDF and MP4 detection", async () => {
    const tail = new File(["a".repeat(4096), new Uint8Array([0xff, 1])], "note.txt");
    const pdf = "%PDF-1.7\n test";
    const mp4 = new Uint8Array([0, 0, 0, 20, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 1, 105, 115, 111, 109]);
    expect((await getFileMetaDataForUpload(tail, optIn)).type).toBe("");
    expect((await getFileMetaDataForUpload(new File([pdf], "masked.txt", { type: "text/plain" }), optIn)).type).toBe(
      ""
    );
    expect((await getFileMetaDataForUpload(new File([pdf], "plan.pdf", { type: "text/plain" }), optIn)).type).toBe(
      "application/pdf"
    );
    expect((await getFileMetaDataForUpload(new File([mp4], "clip.mp4", { type: "video/mp4" }), optIn)).type).toBe(
      "video/mp4"
    );
  });
});
