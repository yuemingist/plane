/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DocumentRequest, DocumentResult } from "@/lib/page-protocol-document.worker";

class MockWorker extends EventEmitter {
  terminated = false;
  posted: { id: number; request: DocumentRequest }[] = [];
  terminate = vi.fn(async () => {
    this.terminated = true;
    return 0;
  });

  postMessage(message: { id: number; request: DocumentRequest }) {
    this.posted.push(message);
    state.onPostMessage?.(this, message);
  }
}

const state = vi.hoisted(() => ({
  workers: [] as MockWorker[],
  onPostMessage: undefined as
    | ((worker: MockWorker, message: { id: number; request: DocumentRequest }) => void)
    | undefined,
  env: {
    API_BASE_URL: "http://127.0.0.1:8000",
    CORS_ALLOWED_ORIGINS: "http://127.0.0.1:3000",
    PAGE_LIVE_DEPLOYMENT: "test",
    PAGE_LIVE_INTERNAL_SECRET: "unit-test-secret-key-with-at-least-32-chars",
    PAGE_LIVE_WORKER_STARTUP_TIMEOUT_MS: 15_000,
  },
  fetchMock: vi.fn<typeof fetch>(),
  redisSubscriber: {
    status: "ready",
    psubscribe: vi.fn(async () => 3),
    on: vi.fn(),
    disconnect: vi.fn(),
  },
}));

vi.mock("node:worker_threads", () => ({
  Worker: vi.fn(function () {
    const worker = new MockWorker();
    state.workers.push(worker);
    return worker;
  }),
}));

vi.mock("@/env", () => ({ env: state.env }));

vi.mock("@/lib/wait-for-redis", () => ({
  waitForRedisReady: vi.fn(async () => undefined),
}));

vi.mock("@/redis", () => ({
  redisManager: {
    getClient: () => ({
      duplicate: () => state.redisSubscriber,
    }),
  },
}));

const { DocumentWorker, PageProtocol } = await import("@/lib/page-protocol");

const okResult = (schemaVersion: 1 | 2 = 2): DocumentResult => ({
  binary: "AQ==",
  html: "<p>ok</p>",
  json: { type: "doc", content: [] },
  title: "ok",
  schemaVersion,
});

describe("DocumentWorker & PageProtocol cold-start handling", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    state.workers.length = 0;
    state.onPostMessage = undefined;
    state.env.PAGE_LIVE_WORKER_STARTUP_TIMEOUT_MS = 15_000;
    state.fetchMock.mockReset();
    state.redisSubscriber.status = "ready";
    state.redisSubscriber.psubscribe.mockClear();
    state.redisSubscriber.on.mockClear();
    state.redisSubscriber.disconnect.mockClear();
    vi.stubGlobal("fetch", state.fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("allows schema-probe cold start > 1200ms while enforcing strict 1200ms on business requests even after restart", async () => {
    state.onPostMessage = (worker, { id, request }) => {
      const delayMs = request.kind === "schema-probe" ? 3_310 : 1_300;
      setTimeout(() => {
        if (!worker.terminated) worker.emit("message", { id, result: okResult(2) });
      }, delayMs);
    };

    const worker = new DocumentWorker();
    const probePromise = worker.run({ kind: "schema-probe" });
    await vi.advanceTimersByTimeAsync(3_310);
    await expect(probePromise).resolves.toMatchObject({ schemaVersion: 2 });
    expect(state.workers[0]?.terminate).not.toHaveBeenCalled();

    // Warm business request strictly enforces 1200ms.
    const warmPromise = worker.run({ kind: "sync", binary: "AQ==", vector: new Uint8Array([0]) });
    const warmExpectation = expect(warmPromise).rejects.toMatchObject({ status: 503 });
    await vi.advanceTimersByTimeAsync(1_200);
    await warmExpectation;
    expect(state.workers[0]?.terminate).toHaveBeenCalledOnce();

    // Newly restarted worker MUST NOT grant startupTimeoutMs to business requests (load/apply/sync).
    const restartedLoad = worker.run({ kind: "load", seed: "p", binary: "AQ==", html: null, title: "p" });
    const restartedExpectation = expect(restartedLoad).rejects.toMatchObject({ status: 503 });
    await vi.advanceTimersByTimeAsync(1_200);
    await restartedExpectation;
    expect(state.workers).toHaveLength(2);
    expect(state.workers[1]?.terminate).toHaveBeenCalledOnce();
  });

  it("fails fast at 1200ms across 33 queued business requests and rejects the 34th with 503", async () => {
    state.onPostMessage = () => {};
    const worker = new DocumentWorker({ startupTimeoutMs: 30_000, requestTimeoutMs: 1_200 });
    const pending: Promise<DocumentResult>[] = [];
    for (let i = 0; i < 33; i += 1) {
      pending.push(worker.run({ kind: "selections", binary: "AQ==", selections: [], strict: false }));
    }
    await expect(
      worker.run({ kind: "selections", binary: "AQ==", selections: [], strict: false })
    ).rejects.toMatchObject({ status: 503 });

    const settledPromise = Promise.allSettled(pending);
    await vi.advanceTimersByTimeAsync(1_200);
    const settled = await settledPromise;
    expect(settled).toHaveLength(33);
    for (const outcome of settled) {
      expect(outcome.status).toBe("rejected");
      if (outcome.status === "rejected") {
        expect(outcome.reason).toMatchObject({ status: 503 });
      }
    }
    expect(state.workers[0]?.terminate).toHaveBeenCalledOnce();
  });

  it("uses independent startupTimeoutMs for schema-probe without affecting business request timeouts", async () => {
    state.onPostMessage = () => {};
    const worker = new DocumentWorker({ startupTimeoutMs: 5_000, requestTimeoutMs: 1_200 });

    const probe = worker.run({ kind: "schema-probe" });
    const probeExpectation = expect(probe).rejects.toMatchObject({ status: 503 });

    // Still pending after 4999ms; times out at 5000ms.
    await vi.advanceTimersByTimeAsync(4_999);
    expect(state.workers[0]?.terminate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await probeExpectation;
    expect(state.workers[0]?.terminate).toHaveBeenCalledOnce();
  });

  it("registers schema_version=2 on PageProtocol.start() when worker cold start takes 3310ms", async () => {
    state.onPostMessage = (worker, { id, request }) => {
      if (request.kind === "schema-probe") {
        setTimeout(() => {
          if (!worker.terminated) worker.emit("message", { id, result: okResult(2) });
        }, 3_310);
      }
    };
    state.fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/fences/check/")) {
        return new Response(JSON.stringify({ fences: [], sessions: {}, pending: [] }), { status: 200 });
      }
      return new Response(null, { status: 204 });
    });

    const protocol = new PageProtocol();
    try {
      const starting = protocol.start();
      await vi.advanceTimersByTimeAsync(3_310);
      await starting;

      const registerCall = state.fetchMock.mock.calls.find(([url]) => String(url).endsWith("/nodes/register/"));
      expect(registerCall).toBeDefined();
      const payload = JSON.parse(String(registerCall?.[1]?.body)) as { protocol: number; schema_version: number };
      expect(payload).toMatchObject({ protocol: 2, schema_version: 2 });
      expect(protocol.isReady()).toBe(true);
    } finally {
      await protocol.stop();
    }
  });

  it("never caches or registers schema_version=1 when schema-probe fails, and registers v2 once retry succeeds", async () => {
    state.env.PAGE_LIVE_WORKER_STARTUP_TIMEOUT_MS = 2_000;
    let probeAttempts = 0;
    state.onPostMessage = (worker, { id, request }) => {
      if (request.kind !== "schema-probe") return;
      probeAttempts += 1;
      if (probeAttempts === 1) {
        // First probe times out after 2000ms without emitting a result.
        return;
      }
      setTimeout(() => {
        if (!worker.terminated) worker.emit("message", { id, result: okResult(2) });
      }, 100);
    };
    state.fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/fences/check/")) {
        return new Response(JSON.stringify({ fences: [], sessions: {}, pending: [] }), { status: 200 });
      }
      return new Response(null, { status: 204 });
    });

    const protocol = new PageProtocol();
    try {
      const starting = protocol.start();
      await vi.advanceTimersByTimeAsync(2_000);
      await starting;

      // After first probe failure: no nodes/register call and not ready.
      expect(probeAttempts).toBe(1);
      expect(state.fetchMock.mock.calls.some(([url]) => String(url).endsWith("/nodes/register/"))).toBe(false);
      expect(protocol.isReady()).toBe(false);

      // Next poll tick (500ms) retries subscribe() + schema-probe (100ms) -> registers schema_version=2.
      await vi.advanceTimersByTimeAsync(600);
      expect(probeAttempts).toBe(2);
      const registerCalls = state.fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/nodes/register/"));
      expect(registerCalls).toHaveLength(1);
      const payload = JSON.parse(String(registerCalls[0]?.[1]?.body)) as { protocol: number; schema_version: number };
      expect(payload).toMatchObject({ protocol: 2, schema_version: 2 });
      expect(protocol.isReady()).toBe(true);
    } finally {
      await protocol.stop();
    }
  });

  it("registers schema_version=1 only when schema-probe explicitly succeeds with schemaVersion=1", async () => {
    state.onPostMessage = (worker, { id, request }) => {
      if (request.kind === "schema-probe") {
        setTimeout(() => {
          if (!worker.terminated) worker.emit("message", { id, result: okResult(1) });
        }, 50);
      }
    };
    state.fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/fences/check/")) {
        return new Response(JSON.stringify({ fences: [], sessions: {}, pending: [] }), { status: 200 });
      }
      return new Response(null, { status: 204 });
    });

    const protocol = new PageProtocol();
    try {
      const starting = protocol.start();
      await vi.advanceTimersByTimeAsync(50);
      await starting;

      const registerCall = state.fetchMock.mock.calls.find(([url]) => String(url).endsWith("/nodes/register/"));
      const payload = JSON.parse(String(registerCall?.[1]?.body)) as { protocol: number; schema_version: number };
      expect(payload).toMatchObject({ protocol: 2, schema_version: 1 });
      expect(protocol.isReady()).toBe(true);
    } finally {
      await protocol.stop();
    }
  });
});
