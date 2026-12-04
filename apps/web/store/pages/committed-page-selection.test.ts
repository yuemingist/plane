/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi } from "vitest";
import type { EditorRefApi } from "@plane/editor";
import type { TPageCommentSelection, TWikiPageDetail } from "@plane/types";
import { PageSelectionNotReady, prepareCommittedPageSelection } from "@/services/wiki/committed-page-selection";
import { forgetPageLiveTerminal, getPageLiveTerminal, rememberPageLiveTerminal } from "@/services/wiki/page-live-visit";

const capture: TPageCommentSelection = {
  revision: "12",
  from: "Aa",
  to: "Bb",
  block_id: "given",
  quote: "Recent edit",
};
const detail = { content_revision: "13" } as TWikiPageDetail;
type SelectionEditor = Pick<EditorRefApi, "getInlineSelectionStatus">;

const getReadyInlineSelectionStatus = (): "ready" => "ready";

describe("preparing a committed page selection", () => {
  it("uses the fresh canonical revision after a local commit ACK without recapturing the quote", async () => {
    vi.useFakeTimers();
    try {
      const status = vi.fn<NonNullable<SelectionEditor["getInlineSelectionStatus"]>>().mockReturnValue("pending");
      const editor = { getInlineSelectionStatus: status };
      const fetchDetail = vi.fn().mockResolvedValue(detail);
      const signal = new AbortController().signal;
      const result = prepareCommittedPageSelection(capture, () => editor, fetchDetail, signal);
      expect(fetchDetail).not.toHaveBeenCalled();
      status.mockReturnValue("ready");
      await vi.advanceTimersByTimeAsync(150);
      expect(await result).toEqual({ detail, selection: { ...capture, revision: "13" } });
      expect(fetchDetail).toHaveBeenCalledExactlyOnceWith(signal);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not bless the old anchor if the editor changed while the revision request was in flight", async () => {
    let current = { getInlineSelectionStatus: getReadyInlineSelectionStatus };
    const fetchDetail = vi.fn().mockImplementation(() => {
      current = { getInlineSelectionStatus: getReadyInlineSelectionStatus };
      return Promise.resolve(detail);
    });
    await expect(
      prepareCommittedPageSelection(capture, () => current, fetchDetail, new AbortController().signal)
    ).rejects.toMatchObject({ reason: "stale" });
  });

  it("reports an unconfirmed edit after the bounded wait and cancels its timer on abort", async () => {
    vi.useFakeTimers();
    try {
      const editor = { getInlineSelectionStatus: (): "pending" => "pending" };
      const fetchDetail = vi.fn();
      const abort = new AbortController();
      const attempt = prepareCommittedPageSelection(capture, () => editor, fetchDetail, abort.signal);
      const pending = expect(attempt).rejects.toEqual(new PageSelectionNotReady("pending"));
      await vi.advanceTimersByTimeAsync(1000);
      await pending;
      expect(fetchDetail).not.toHaveBeenCalled();
      const cancelled = prepareCommittedPageSelection(capture, () => editor, fetchDetail, abort.signal);
      abort.abort();
      await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

it("keeps a terminal outcome across a child remount but never carries it to another visit", () => {
  rememberPageLiveTerminal("original-entry", { kind: "upgrade", requiredSchemaVersion: 2 });
  expect(getPageLiveTerminal("original-entry")).toEqual({ kind: "upgrade", requiredSchemaVersion: 2 });
  expect(getPageLiveTerminal("new-entry")).toBeUndefined();
  forgetPageLiveTerminal("original-entry");
});
