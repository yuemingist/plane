/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { expect, it, vi } from "vitest";
import { SingleUsePageSocket } from "@/helpers/single-use-page-socket";

it("never reconnects a consumed protocol-2 ticket, including the Hocuspocus close timer", async () => {
  const connections: TestSocket[] = [];
  class TestSocket extends EventTarget {
    readyState = 1;
    constructor() {
      super();
      connections.push(this);
    }
    close() {
      this.readyState = 3;
    }
    send() {}
  }
  vi.stubGlobal("WebSocket", TestSocket);
  vi.useFakeTimers();
  try {
    const transport = new SingleUsePageSocket("ws://127.0.0.1/test");
    const pending = transport.connect();
    await vi.advanceTimersByTimeAsync(50);
    expect(connections).toHaveLength(1);
    // Mark the first exchange accepted, then receive a real transport-style close.
    transport.resolveConnectionAttempt();
    await pending;
    connections[0].dispatchEvent(new CloseEvent("close", { code: 4409 }));
    await vi.advanceTimersByTimeAsync(10_000);
    await transport.connect(); // also ignores any caller other than the lifetime owner
    expect(connections).toHaveLength(1);
    expect(transport.shouldConnect).toBe(false);
    transport.destroy();
    await transport.connect();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(connections).toHaveLength(1);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
