/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { EditorRefApi } from "@plane/editor";
import type { TPageCommentSelection, TWikiPageDetail } from "@plane/types";

export class PageSelectionNotReady extends Error {
  readonly reason: "pending" | "stale";

  constructor(reason: "pending" | "stale") {
    super(reason);
    this.reason = reason;
  }
}

function waitForSaveFrame(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const clear = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    };
    const abort = () => {
      clear();
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      clear();
      resolve();
    }, 125);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}

export async function prepareCommittedPageSelection(
  selection: TPageCommentSelection,
  getEditor: () => Pick<EditorRefApi, "getInlineSelectionStatus"> | null,
  fetchDetail: (signal: AbortSignal) => Promise<TWikiPageDetail>,
  signal: AbortSignal
): Promise<{ selection: TPageCommentSelection; detail: TWikiPageDetail }> {
  const original = getEditor();
  const status = () =>
    original && original === getEditor() ? (original.getInlineSelectionStatus?.(selection) ?? "stale") : "stale";
  signal.throwIfAborted();
  // Give the usual commit/ACK race a short window. This only polls local provider
  // state; no comment/issue POST is made until the selection is confirmed.
  for (let attempt = 0; attempt < 6 && status() === "pending"; attempt++) {
    // oxlint-disable-next-line no-await-in-loop
    await waitForSaveFrame(signal);
  }
  const beforeRead = status();
  if (beforeRead !== "ready") throw new PageSelectionNotReady(beforeRead);
  const detail = await fetchDetail(signal);
  signal.throwIfAborted();
  const afterRead = status();
  if (afterRead !== "ready") throw new PageSelectionNotReady(afterRead);
  if (!/^\d+$/u.test(detail.content_revision)) throw new PageSelectionNotReady("pending");
  // The HTTP snapshot read is only a revision hint; the server still validates
  // both relative endpoints, block ID and quote against that canonical revision.
  return { detail, selection: { ...selection, revision: detail.content_revision } };
}
