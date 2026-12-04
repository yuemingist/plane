/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { TResolvedPageEmbedRef } from "@plane/types";

const MAX_REFS_PER_REQUEST = 50;

/** One in-memory queue per mounted source page; no resolved data is retained. */
export function createPageEmbedResolver(fetchRefs: (ids: string[]) => Promise<TResolvedPageEmbedRef[]>) {
  type Complete = (result: TResolvedPageEmbedRef) => void;
  let pending = new Map<string, Complete[]>();
  let scheduled = false;

  const resolveBatch = async (entries: [string, Complete[]][]) => {
    let results = new Map<string, TResolvedPageEmbedRef>();
    try {
      results = new Map((await fetchRefs(entries.map(([id]) => id))).map((row) => [row.ref_id, row]));
    } catch {
      // No stale titles on denial, missing/deleted target, or network failure.
    }
    for (const [id, callbacks] of entries) {
      const item = results.get(id) ?? { ref_id: id, status: "unavailable" as const };
      callbacks.forEach((complete) => complete(item));
    }
  };

  return (id: string): Promise<TResolvedPageEmbedRef> =>
    new Promise((complete) => {
      const callbacks = pending.get(id) ?? [];
      callbacks.push(complete);
      pending.set(id, callbacks);
      if (scheduled) return;
      scheduled = true;
      setTimeout(() => {
        const entries = Array.from(pending);
        pending = new Map();
        scheduled = false;
        for (let offset = 0; offset < entries.length; offset += MAX_REFS_PER_REQUEST) {
          void resolveBatch(entries.slice(offset, offset + MAX_REFS_PER_REQUEST));
        }
      }, 0);
    });
}
