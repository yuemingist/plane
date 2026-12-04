/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { EventEmitter } from "node:events";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import type { Doc } from "yjs";
import { LIVE_CLOSE_CODES } from "@plane/constants";
import type { CollaborationState, TServerHandler } from "@/types/collaboration";
import { useYjsSetup } from "../use-yjs-setup";

interface TestProvider extends EventEmitter {
  document: Doc;
  options: Record<string, unknown>;
  configuration: {
    websocketProvider: {
      shouldConnect: boolean;
      webSocket?: { readyState: number };
      disconnect: Mock;
      connect: Mock;
    };
  };
  destroy: Mock;
}

const testState = vi.hoisted(() => ({
  providers: [] as TestProvider[],
  indexedDbCalls: [] as Array<{ docName: string }>,
}));

vi.mock("@hocuspocus/provider", async () => {
  const { EventEmitter } = await import("node:events");
  const { Doc } = await import("yjs");
  const createTransport = () => ({
    shouldConnect: true,
    webSocket: { readyState: 3 },
    disconnect: vi.fn(),
    connect: vi.fn(),
  });
  return {
    HocuspocusProviderWebsocket: class {
      shouldConnect = false;
      webSocket = { readyState: 3 };
      disconnect = vi.fn();
      rejectConnectionAttempt = vi.fn();
      destroy = vi.fn();

      async connect() {
        this.shouldConnect = true;
      }
    },
    HocuspocusProvider: class extends EventEmitter {
      document = new Doc();
      options: Record<string, unknown>;
      configuration: { websocketProvider: TestProvider["configuration"]["websocketProvider"] };
      attach = vi.fn();
      destroy = vi.fn(() => {
        this.document.destroy();
        this.removeAllListeners();
      });

      constructor(options: Record<string, unknown>) {
        super();
        this.options = options;
        this.configuration = {
          websocketProvider:
            (options.websocketProvider as TestProvider["configuration"]["websocketProvider"] | undefined) ??
            createTransport(),
        };
        testState.providers.push(this);
      }
    },
  };
});

vi.mock("y-indexeddb", () => ({
  IndexeddbPersistence: class {
    on = vi.fn();
    off = vi.fn();
    destroy = vi.fn();

    constructor(docName: string) {
      testState.indexedDbCalls.push({ docName });
    }
  },
}));

let root: Root;
let container: HTMLDivElement;
let session: ReturnType<typeof useYjsSetup>;
const latestStateRef: { current?: CollaborationState } = {};
const getLatestState = (): CollaborationState | undefined => latestStateRef.current;

function Harness({ docId }: { docId: string }) {
  session = useYjsSetup({ docId, serverUrl: "ws://localhost/live", authToken: "test-token" });
  return null;
}

beforeEach(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
  testState.providers.length = 0;
  testState.indexedDbCalls.length = 0;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(() => root.render(createElement(Harness, { docId: "wiki" })));
});

afterEach(async () => {
  vi.useRealTimers();
  await act(() => root.unmount());
  container.remove();
  Reflect.deleteProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT");
});

describe("collaboration forced disconnection", () => {
  it.each(["document_too_large", "admin_request"])(
    "stops reconnecting after a %s message followed by a v3 close event",
    async (reason) => {
      const provider = testState.providers[0];
      await act(() => {
        provider.emit("stateless", { payload: JSON.stringify({ type: "force_close", reason, code: 4001 }) });
        provider.emit("close", { event: { code: 1000, reason } });
      });

      expect(session?.state.stage).toMatchObject({ kind: "disconnected", error: { type: "forced-close" } });
      expect(session?.state.isServerDisconnected).toBe(true);
      expect(provider.configuration.websocketProvider.shouldConnect).toBe(false);
      expect(provider.configuration.websocketProvider.disconnect).toHaveBeenCalledOnce();
    }
  );

  it.each(["lock", "null", '"force_close"', "[]", '{"action":"error"}', '{"type":"property_updated"}'])(
    "keeps transient-close retries after an unrelated or non-JSON stateless payload: %s",
    async (payload) => {
      const provider = testState.providers[0];
      await act(() => {
        provider.emit("stateless", { payload });
        provider.emit("close", { event: { code: 1006 } });
      });

      expect(session?.state.stage).toEqual({ kind: "reconnecting", attempt: 1 });
      expect(provider.configuration.websocketProvider.shouldConnect).toBe(true);
      expect(provider.configuration.websocketProvider.disconnect).not.toHaveBeenCalled();
    }
  );

  it("removes the listener and clears a pending forced-close signal when switching documents", async () => {
    const previousProvider = testState.providers[0];
    const off = vi.spyOn(previousProvider, "off");
    await act(() => {
      previousProvider.emit("stateless", { payload: '{"type":"force_close"}' });
      root.render(createElement(Harness, { docId: "another-wiki" }));
    });

    expect(off).toHaveBeenCalledWith("stateless", expect.any(Function));
    expect(previousProvider.destroy).toHaveBeenCalledOnce();

    const provider = testState.providers[1];
    await act(() => {
      provider.emit("close", { event: { code: 1006 } });
    });
    expect(session?.state.stage).toEqual({ kind: "reconnecting", attempt: 1 });
    expect(provider.configuration.websocketProvider.shouldConnect).toBe(true);
  });
});

function Protocol2Harness({
  docId,
  pageId,
  authToken,
  onTokenRefresh,
  onAccessRevoked,
  onThreadChanged,
}: {
  docId: string;
  pageId?: string;
  authToken: string;
  onTokenRefresh?: TServerHandler["onTokenRefresh"];
  onAccessRevoked?: (reason: { code?: number; signalCode?: string; epoch?: string }) => void;
  onThreadChanged?: (payload: { page_id?: string; revision?: string; thread_id?: string }) => void;
}) {
  session = useYjsSetup({
    docId,
    pageId,
    serverUrl: "ws://localhost/live/collaboration",
    authToken,
    protocol: 2,
    onStateChange: (next) => {
      latestStateRef.current = next;
    },
    onTokenRefresh,
    onAccessRevoked,
    onThreadChanged,
  });
  return null;
}

describe("protocol 2 collaboration & revocation hardening", () => {
  it("appends ?protocol=2 and keeps IndexedDB disabled", async () => {
    testState.providers.length = 0;
    testState.indexedDbCalls.length = 0;
    latestStateRef.current = undefined;

    await act(() =>
      root.render(
        createElement(Protocol2Harness, {
          docId: "ws1:page1:epoch1",
          pageId: "page1",
          authToken: "opaque-tok-1",
        })
      )
    );

    const provider = testState.providers[0];
    expect(String(provider.options.url)).toContain("protocol=2");
    expect(provider.options.name).toBe("ws1:page1:epoch1");
    expect(provider.options.token).toBe("opaque-tok-1");
    expect(testState.indexedDbCalls).toHaveLength(0);
    expect(session?.state.protocol).toBe(2);
    expect(session?.state.isCacheReady).toBe(true);
    expect(session?.state.hasCachedContent).toBe(false);
  });

  it("locks permanently on 4403 ACCESS_REVOKED and prevents visibility/focus/online resurrection", async () => {
    const onAccessRevoked = vi.fn();
    const onTokenRefresh = vi.fn();
    testState.providers.length = 0;
    latestStateRef.current = undefined;

    await act(() =>
      root.render(
        createElement(Protocol2Harness, {
          docId: "ws1:page1:epoch1",
          pageId: "page1",
          authToken: "opaque-tok-1",
          onAccessRevoked,
          onTokenRefresh,
        })
      )
    );

    const provider = testState.providers[0];
    await act(() => {
      provider.emit("stateless", {
        payload: JSON.stringify({ v: 1, type: "page_access", code: "access_revoked", epoch: "epoch1", retry: "never" }),
      });
      provider.emit("close", { event: { code: LIVE_CLOSE_CODES.ACCESS_REVOKED } });
    });

    expect(session).toBeNull();
    expect(getLatestState()?.stage).toMatchObject({ kind: "disconnected", error: { type: "access-revoked" } });
    expect(getLatestState()?.isTerminalRevoked).toBe(true);
    expect(provider.destroy).toHaveBeenCalledOnce();
    expect(onAccessRevoked).toHaveBeenCalledWith(expect.objectContaining({ code: 4403, signalCode: "access_revoked" }));
    expect(onTokenRefresh).not.toHaveBeenCalled();

    // Ensure visibilitychange, focus, and online do NOT revive the dead provider
    const reconnect = vi.spyOn(provider.configuration.websocketProvider, "connect");
    await act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("online"));
    });
    expect(reconnect).not.toHaveBeenCalled();
    expect(testState.providers).toHaveLength(1);
  });

  it("destroys old provider on 4409 ACCESS_RECHECK_REQUIRED and creates a brand-new provider with refreshed token", async () => {
    vi.useFakeTimers();
    const onTokenRefresh = vi.fn().mockResolvedValue({
      url: "ws://localhost/live/collaboration?protocol=2",
      room: "ws1:page1:epoch2",
      token: "opaque-tok-2",
      protocol: 2,
      mode: "viewer",
      canWriteSchemaV2: false,
    });
    testState.providers.length = 0;
    latestStateRef.current = undefined;

    await act(() =>
      root.render(
        createElement(Protocol2Harness, {
          docId: "ws1:page1:epoch1",
          pageId: "page1",
          authToken: "opaque-tok-1",
          onTokenRefresh,
        })
      )
    );

    const oldProvider = testState.providers[0];
    await act(() => {
      oldProvider.emit("close", { event: { code: LIVE_CLOSE_CODES.ACCESS_RECHECK_REQUIRED } });
    });

    expect(oldProvider.destroy).toHaveBeenCalledOnce();
    expect(session).toBeNull();
    expect(getLatestState()?.stage).toEqual({ kind: "reauthorizing", attempt: 1 });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });

    expect(onTokenRefresh).toHaveBeenCalledOnce();
    expect(testState.providers).toHaveLength(2);
    expect(testState.providers[1].options.name).toBe("ws1:page1:epoch2");
    expect(testState.providers[1].options.token).toBe("opaque-tok-2");
    expect(testState.providers[1]).not.toBe(oldProvider);
    expect(session?.provider).toBe(testState.providers[1]);
    expect(session?.state).toMatchObject({ mode: "viewer", canWriteSchemaV2: false });
    await act(() => {
      const onSynced = testState.providers[1].options.onSynced as () => void;
      onSynced();
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("online"));
    });
    expect(session?.state).toMatchObject({ stage: { kind: "synced" }, mode: "viewer" });
    expect(testState.providers).toHaveLength(2);
    expect(onTokenRefresh).toHaveBeenCalledOnce();
  });

  it("stops on the upgrade response after 4409, without classifying it as access revocation", async () => {
    vi.useFakeTimers();
    const onAccessRevoked = vi.fn();
    const onTokenRefresh = vi.fn().mockResolvedValue({ type: "schema-upgrade-required", requiredSchemaVersion: 2 });
    testState.providers.length = 0;
    await act(() =>
      root.render(
        createElement(Protocol2Harness, {
          docId: "ws1:page1:epoch1",
          pageId: "page1",
          authToken: "opaque-tok-1",
          onTokenRefresh,
          onAccessRevoked,
        })
      )
    );
    const provider = testState.providers[0];
    await act(() => {
      provider.emit("close", { event: { code: LIVE_CLOSE_CODES.ACCESS_RECHECK_REQUIRED } });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(getLatestState()).toMatchObject({
      stage: { kind: "disconnected", error: { type: "schema-upgrade-required", requiredSchemaVersion: 2 } },
      isTerminalRevoked: false,
      isServerDisconnected: true,
      protocol: 2,
    });
    const reconnect = vi.spyOn(provider.configuration.websocketProvider, "connect");
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("online"));
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(reconnect).not.toHaveBeenCalled();
    expect(session).toBeNull();
    expect(testState.providers).toHaveLength(1);
    expect(onTokenRefresh).toHaveBeenCalledOnce();
    expect(onAccessRevoked).not.toHaveBeenCalled();
  });

  it("aborts an in-flight recheck and ignores its stale callbacks across page visits", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    let release: ((value: null) => void) | undefined;
    const refresh = vi.fn<NonNullable<TServerHandler["onTokenRefresh"]>>((reason) => {
      signal = reason.signal;
      return new Promise((resolve) => {
        release = resolve;
      });
    });
    const onAccessRevoked = vi.fn();
    testState.providers.length = 0;
    await act(() =>
      root.render(
        createElement(Protocol2Harness, {
          docId: "roomA:1",
          pageId: "pageA",
          authToken: "A1",
          onTokenRefresh: refresh,
          onAccessRevoked,
        })
      )
    );
    const old = testState.providers[0];
    await act(() => {
      old.emit("close", { event: { code: LIVE_CLOSE_CODES.ACCESS_RECHECK_REQUIRED } });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(signal?.aborted).toBe(false);
    await act(() =>
      root.render(
        createElement(Protocol2Harness, {
          docId: "roomB:1",
          pageId: "pageB",
          authToken: "B1",
          onAccessRevoked,
        })
      )
    );
    expect(signal?.aborted).toBe(true);
    await act(async () => {
      release?.(null);
      (old.options.onAuthenticationFailed as () => void)();
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(onAccessRevoked).not.toHaveBeenCalled();
    expect(old.destroy).toHaveBeenCalledOnce();
    expect(session?.provider).toBe(testState.providers[1]);
  });

  it("caps re-authorization retries at 2 jittered attempts before locking on 1013 failures", async () => {
    vi.useFakeTimers();
    const onAccessRevoked = vi.fn();
    const onTokenRefresh = vi.fn().mockRejectedValue(new Error("503 unavailable"));
    testState.providers.length = 0;
    latestStateRef.current = undefined;

    await act(() =>
      root.render(
        createElement(Protocol2Harness, {
          docId: "ws1:page1:epoch1",
          pageId: "page1",
          authToken: "opaque-tok-1",
          onTokenRefresh,
          onAccessRevoked,
        })
      )
    );

    const provider = testState.providers[0];
    await act(() => {
      provider.emit("close", { event: { code: LIVE_CLOSE_CODES.ACCESS_TEMPORARILY_UNAVAILABLE } });
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });

    expect(onTokenRefresh).toHaveBeenCalledTimes(2);
    expect(session).toBeNull();
    expect(getLatestState()?.stage).toMatchObject({
      kind: "disconnected",
      error: { type: "access-recheck-failed" },
    });
    expect(getLatestState()?.isTerminalRevoked).toBe(false);
    expect(onAccessRevoked).not.toHaveBeenCalled();
  });

  it("dispatches onThreadChanged when thread_changed stateless payload arrives", async () => {
    const onThreadChanged = vi.fn();
    testState.providers.length = 0;

    await act(() =>
      root.render(
        createElement(Protocol2Harness, {
          docId: "ws1:page1:epoch1",
          pageId: "page1",
          authToken: "opaque-tok-1",
          onThreadChanged,
        })
      )
    );

    const provider = testState.providers[0];
    await act(() => {
      provider.emit("stateless", {
        payload: JSON.stringify({ v: 1, type: "thread_changed", page_id: "page1", revision: "rev-2", thread_id: "t1" }),
      });
    });

    expect(onThreadChanged).toHaveBeenCalledWith({
      page_id: "page1",
      revision: "rev-2",
      thread_id: "t1",
    });
  });
});
