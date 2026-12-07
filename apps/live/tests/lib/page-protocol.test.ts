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

  it("allows schema-probe cold start slower than 1200ms to resolve schemaVersion=2, then enforces 1200ms on warm requests", async () => {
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

    const warmPromise = worker.run({ kind: "sync", binary: "AQ==", vector: new Uint8Array([0]) });
    const caught = expect(warmPromise).rejects.toMatchObject({ status: 503 });
    await vi.advanceTimersByTimeAsync(1_200);
    await caught;
    expect(state.workers[0]?.terminate).toHaveBeenCalledOnce();
  });

  it("grants cold-start grace again after a worker restart and rejects when startup timeout expires", async () => {
    state.onPostMessage = (worker, { id, request }) => {
      if (request.kind === "sync") return;
      const delayMs = request.kind === "apply" ? 50 : request.kind === "load" ? 2_500 : 20_000;
      setTimeout(() => {
        if (!worker.terminated) worker.emit("message", { id, result: okResult(2) });
      }, delayMs);
    };

    const worker = new DocumentWorker({ startupTimeoutMs: 10_000, requestTimeoutMs: 1_200 });

    // Warm up on a quick apply, then force a timeout on sync.
    const warmup = worker.run({ kind: "apply", binary: "AQ==", update: new Uint8Array([1]) });
    await vi.advanceTimersByTimeAsync(50);
    await expect(warmup).resolves.toMatchObject({ schemaVersion: 2 });

    const timedOut = worker.run({ kind: "sync", binary: "AQ==", vector: new Uint8Array([0]) });
    const timedOutExpectation = expect(timedOut).rejects.toMatchObject({ status: 503 });
    await vi.advanceTimersByTimeAsync(1_200);
    await timedOutExpectation;

    // Newly restarted worker gets startupTimeoutMs (10_000ms) for its first load > 1200ms.
    const restartedLoad = worker.run({ kind: "load", seed: "p", binary: "AQ==", html: null, title: "p" });
    await vi.advanceTimersByTimeAsync(2_500);
    await expect(restartedLoad).resolves.toMatchObject({ schemaVersion: 2 });
    expect(state.workers).toHaveLength(2);

    // Exhausting startupTimeoutMs on schema-probe terminates the hung worker with 503.
    const hungProbe = worker.run({ kind: "schema-probe" });
    const hungExpectation = expect(hungProbe).rejects.toMatchObject({ status: 503 });
    await vi.advanceTimersByTimeAsync(10_000);
    await hungExpectation;
    expect(state.workers[1]?.terminate).toHaveBeenCalledOnce();
  });

  it("preserves the 503 queue limit when more than 32 worker requests are pending", async () => {
    state.onPostMessage = () => {};
    const worker = new DocumentWorker();
    const pending: Promise<DocumentResult>[] = [];
    for (let i = 0; i < 33; i += 1) {
      pending.push(worker.run({ kind: "sync", binary: "AQ==", vector: new Uint8Array([0]) }));
    }
    await expect(worker.run({ kind: "sync", binary: "AQ==", vector: new Uint8Array([0]) })).rejects.toMatchObject({
      status: 503,
    });
    const settled = Promise.allSettled(pending);
    worker.stop();
    await settled;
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

  it("still degrades to schema_version=1 when schema-probe exceeds configured cold-start timeout", async () => {
    state.env.PAGE_LIVE_WORKER_STARTUP_TIMEOUT_MS = 2_000;
    state.onPostMessage = () => {};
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

      const registerCall = state.fetchMock.mock.calls.find(([url]) => String(url).endsWith("/nodes/register/"));
      const payload = JSON.parse(String(registerCall?.[1]?.body)) as { protocol: number; schema_version: number };
      expect(payload).toMatchObject({ protocol: 2, schema_version: 1 });
    } finally {
      await protocol.stop();
    }
  });
});
