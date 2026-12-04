/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { IncomingMessage, OutgoingMessage } from "@hocuspocus/server";
import type { Redis } from "ioredis";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { PagePresence, decodePresence } from "@/lib/page-presence";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function client(state: Record<string, unknown> | null) {
  const doc = new Y.Doc();
  const awareness = new Awareness(doc);
  cleanups.push(() => {
    awareness.destroy();
    doc.destroy();
  });
  const frame = () => {
    const msg = new IncomingMessage(
      new OutgoingMessage("room").createAwarenessUpdateMessage(awareness, [doc.clientID]).toUint8Array()
    );
    msg.readVarString();
    msg.readVarUint();
    return msg.readVarUint8Array();
  };
  awareness.setLocalState(state);
  return { awareness, doc, frame };
}

describe("Page Live v2 presence admission", () => {
  it("accepts only a bounded canonical cursor for an editor and never accepts client identity", () => {
    const { frame, doc, awareness } = client({ cursor: null });
    const relative = Y.createRelativePositionFromTypeIndex(doc.getText("default"), 0);
    const pos = Buffer.from(Y.encodeRelativePosition(relative)).toString("base64url");
    awareness.setLocalState({ cursor: { anchor: pos, head: pos } });
    expect(decodePresence(frame(), false)?.cursor).toEqual({ anchor: pos, head: pos });
    expect(decodePresence(frame(), true)).toBeNull();
    awareness.setLocalState({ cursor: null, user: { id: "spoofed" } });
    expect(decodePresence(frame(), false)).toBeNull();
    awareness.setLocalState({ cursor: null, filler: "x".repeat(2048) });
    expect(decodePresence(frame(), false)).toBeNull();
    awareness.setLocalState(null);
    expect(decodePresence(frame(), true)?.remove).toBe(true);
  });

  it("rejects client-ID changes and repeats or bursts on the same claim", async () => {
    const evalRedis = vi.fn(async () => "accepted");
    const presence = new PagePresence("plane:test:", () => ({ eval: evalRedis }) as unknown as Redis);
    const claim = { owner: "boot:connection", clientClock: -1, timestamps: [] as number[] };
    const actor = { id: "7c92d3db-4e3b-40a8-a45f-4efa96c1fa1e", name: "Trusted user", avatar_url: null };
    const a = client({ cursor: null });
    const b = client({ cursor: null });
    await presence.receive("room", claim, a.frame(), actor, "viewer");
    await presence.receive("room", claim, a.frame(), actor, "viewer");
    await presence.receive("room", claim, b.frame(), actor, "viewer");
    for (let i = 0; i < 15; i++) {
      a.awareness.setLocalState({ cursor: null });
      // eslint-disable-next-line no-await-in-loop -- Exercise ordered updates to the same claim and burst counter.
      await presence.receive("room", claim, a.frame(), actor, "viewer");
    }
    expect(evalRedis).toHaveBeenCalledTimes(8);
  });
});
