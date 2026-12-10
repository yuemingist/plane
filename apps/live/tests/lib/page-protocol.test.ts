/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { createHash, createHmac } from "node:crypto";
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

  it("recovers across 3 worker generations with 3310ms single-flight warmup while business requests fail fast at 1200ms without killing warming workers", async () => {
    let hangWarmRequest = false;
    state.onPostMessage = (worker, { id, request }) => {
      if (request.kind === "schema-probe") {
        setTimeout(() => {
          if (!worker.terminated) worker.emit("message", { id, result: okResult(2) });
        }, 3_310);
        return;
      }
      if (hangWarmRequest) return;
      setTimeout(() => {
        if (!worker.terminated) worker.emit("message", { id, result: okResult(2) });
      }, 20);
    };

    const worker = new DocumentWorker();

    // Generation 1: 3310ms cold start via shared single-flight schema-probe, then business request succeeds.
    const probe1a = worker.run({ kind: "schema-probe" });
    const probe1b = worker.run({ kind: "schema-probe" });
    expect(state.workers[0]?.posted.filter((m) => m.request.kind === "schema-probe")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(3_310);
    await expect(probe1a).resolves.toMatchObject({ schemaVersion: 2 });
    await expect(probe1b).resolves.toMatchObject({ schemaVersion: 2 });

    const req1 = worker.run({ kind: "sync", binary: "AQ==", vector: new Uint8Array([0]) });
    await vi.advanceTimersByTimeAsync(20);
    await expect(req1).resolves.toMatchObject({ schemaVersion: 2 });

    // Force a warm timeout on generation 1 -> stops generation 1.
    hangWarmRequest = true;
    const hung1 = worker.run({ kind: "sync", binary: "AQ==", vector: new Uint8Array([0]) });
    const hung1Expectation = expect(hung1).rejects.toMatchObject({ status: 503 });
    await vi.advanceTimersByTimeAsync(1_200);
    await hung1Expectation;
    expect(state.workers[0]?.terminate).toHaveBeenCalledOnce();

    // Generation 2: restarted by business traffic; concurrent requests fail fast at 1200ms WITHOUT killing gen 2.
    hangWarmRequest = false;
    const gen2Load = worker.run({ kind: "load", seed: "p", binary: "AQ==", html: null, title: "p" });
    const gen2Sync = worker.run({ kind: "sync", binary: "AQ==", vector: new Uint8Array([0]) });
    expect(state.workers).toHaveLength(2);
    expect(state.workers[1]?.posted.filter((m) => m.request.kind === "schema-probe")).toHaveLength(1);

    const gen2LoadExp = expect(gen2Load).rejects.toMatchObject({ status: 503 });
    const gen2SyncExp = expect(gen2Sync).rejects.toMatchObject({ status: 503 });
    await vi.advanceTimersByTimeAsync(1_200);
    await gen2LoadExp;
    await gen2SyncExp;
    expect(state.workers[1]?.terminate).not.toHaveBeenCalled();

    // Second wave at t=1200ms also fails fast at t=2400ms without killing gen 2.
    const gen2Apply = worker.run({ kind: "apply", binary: "AQ==", update: new Uint8Array([1]) });
    const gen2ApplyExp = expect(gen2Apply).rejects.toMatchObject({ status: 503 });
    await vi.advanceTimersByTimeAsync(1_200);
    await gen2ApplyExp;
    expect(state.workers[1]?.terminate).not.toHaveBeenCalled();

    // Remaining 910ms completes the 3310ms warmup -> gen 2 becomes ready and serves requests cleanly.
    await vi.advanceTimersByTimeAsync(910);
    const gen2ReadyReq = worker.run({ kind: "load", seed: "p", binary: "AQ==", html: null, title: "p" });
    await vi.advanceTimersByTimeAsync(20);
    await expect(gen2ReadyReq).resolves.toMatchObject({ schemaVersion: 2 });

    // Force a warm timeout on generation 2 -> triggers generation 3 recovery too.
    hangWarmRequest = true;
    const hung2 = worker.run({ kind: "apply", binary: "AQ==", update: new Uint8Array([2]) });
    const hung2Exp = expect(hung2).rejects.toMatchObject({ status: 503 });
    await vi.advanceTimersByTimeAsync(1_200);
    await hung2Exp;
    expect(state.workers[1]?.terminate).toHaveBeenCalledOnce();

    hangWarmRequest = false;
    const gen3Early = worker.run({ kind: "selections", binary: "AQ==", selections: [], strict: false });
    expect(state.workers).toHaveLength(3);
    const gen3EarlyExp = expect(gen3Early).rejects.toMatchObject({ status: 503 });
    await vi.advanceTimersByTimeAsync(1_200);
    await gen3EarlyExp;
    expect(state.workers[2]?.terminate).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(2_110);
    const gen3ReadyReq = worker.run({ kind: "selections", binary: "AQ==", selections: [], strict: false });
    await vi.advanceTimersByTimeAsync(20);
    await expect(gen3ReadyReq).resolves.toMatchObject({ schemaVersion: 2 });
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
    // Background warmup must still be running (not killed by the 33 business timeouts) until startupTimeoutMs.
    expect(state.workers[0]?.terminate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(28_800);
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
    expect(state.fetchMock.mock.calls.some(([url]) => String(url).endsWith("/nodes/retire/"))).toBe(true);
  });

  it("does not call nodes/retire when stopped before nodes/register succeeds after schema-probe failure", async () => {
    state.env.PAGE_LIVE_WORKER_STARTUP_TIMEOUT_MS = 2_000;
    state.onPostMessage = () => {};
    state.fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    const protocol = new PageProtocol();
    const starting = protocol.start();
    await vi.advanceTimersByTimeAsync(2_000);
    await starting;

    expect(protocol.isReady()).toBe(false);
    expect(state.fetchMock.mock.calls.some(([url]) => String(url).endsWith("/nodes/register/"))).toBe(false);

    await protocol.stop();
    expect(state.fetchMock.mock.calls.some(([url]) => String(url).endsWith("/nodes/retire/"))).toBe(false);
  });

  it("waits for inflight nodes/register during stop() and calls nodes/retire when late 204 arrives", async () => {
    state.onPostMessage = (worker, { id, request }) => {
      if (request.kind === "schema-probe") {
        setTimeout(() => {
          if (!worker.terminated) worker.emit("message", { id, result: okResult(2) });
        }, 50);
      }
    };

    let resolveRegister!: (value: Response) => void;
    const registerPending = new Promise<Response>((resolve) => {
      resolveRegister = resolve;
    });

    state.fetchMock.mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/nodes/register/")) return registerPending;
      return Promise.resolve(new Response(null, { status: 204 }));
    });

    const protocol = new PageProtocol();
    const startPromise = protocol.start();
    await vi.advanceTimersByTimeAsync(50);

    // nodes/register is now inflight; stop() must wait for it before deciding on nodes/retire.
    expect(state.fetchMock.mock.calls.some(([url]) => String(url).endsWith("/nodes/register/"))).toBe(true);
    let stopResolved = false;
    const stopPromise = protocol.stop().then(() => {
      stopResolved = true;
      return undefined;
    });
    await Promise.resolve();
    expect(stopResolved).toBe(false);
    expect(state.fetchMock.mock.calls.some(([url]) => String(url).endsWith("/nodes/retire/"))).toBe(false);

    // Late 204 arrives for nodes/register -> stop() must follow up with nodes/retire and stay not ready.
    resolveRegister(new Response(null, { status: 204 }));
    await Promise.all([startPromise, stopPromise]);
    expect(stopResolved).toBe(true);
    expect(protocol.isReady()).toBe(false);
    expect(state.fetchMock.mock.calls.some(([url]) => String(url).endsWith("/nodes/retire/"))).toBe(true);
  });

  it("calls nodes/retire when nodes/register fails with 5xx/network error (uncertain) and succeeds on 204 or 404", async () => {
    state.onPostMessage = (worker, { id, request }) => {
      if (request.kind === "schema-probe") {
        setTimeout(() => {
          if (!worker.terminated) worker.emit("message", { id, result: okResult(2) });
        }, 50);
      }
    };

    // Case 1: nodes/register hits 503 (response lost after server commit) -> stop() calls nodes/retire (204).
    state.fetchMock.mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/nodes/register/")) return Promise.resolve(new Response(null, { status: 503 }));
      return Promise.resolve(new Response(null, { status: 204 }));
    });

    const p1 = new PageProtocol();
    const s1 = p1.start();
    await vi.advanceTimersByTimeAsync(50);
    await s1;
    expect(p1.isReady()).toBe(false);
    await expect(p1.stop()).resolves.toBeUndefined();
    expect(state.fetchMock.mock.calls.some(([url]) => String(url).endsWith("/nodes/retire/"))).toBe(true);

    // Case 2: nodes/register throws network error (uncertain), and nodes/retire returns 404 (not committed) -> clean exit.
    state.fetchMock.mockReset();
    state.fetchMock.mockImplementation((input) => {
      const url = String(input);
      if (url.endsWith("/nodes/register/")) return Promise.reject(new TypeError("network reset"));
      if (url.endsWith("/nodes/retire/")) return Promise.resolve(new Response(null, { status: 404 }));
      return Promise.resolve(new Response(null, { status: 204 }));
    });

    const p2 = new PageProtocol();
    const s2 = p2.start();
    await vi.advanceTimersByTimeAsync(50);
    await s2;
    expect(p2.isReady()).toBe(false);
    await expect(p2.stop()).resolves.toBeUndefined();
    expect(state.fetchMock.mock.calls.some(([url]) => String(url).endsWith("/nodes/retire/"))).toBe(true);
  });

  it.each([409, 403])(
    "skips nodes/retire on stop() when nodes/register was explicitly rejected with %i",
    async (status) => {
      state.onPostMessage = (worker, { id, request }) => {
        if (request.kind === "schema-probe") {
          setTimeout(() => {
            if (!worker.terminated) worker.emit("message", { id, result: okResult(2) });
          }, 50);
        }
      };

      state.fetchMock.mockImplementation((input) => {
        const url = String(input);
        if (url.endsWith("/nodes/register/")) return Promise.resolve(new Response(null, { status }));
        return Promise.resolve(new Response(null, { status: 204 }));
      });

      const protocol = new PageProtocol();
      const starting = protocol.start();
      await vi.advanceTimersByTimeAsync(50);
      await starting;
      expect(protocol.isReady()).toBe(false);

      await protocol.stop();
      expect(state.fetchMock.mock.calls.some(([url]) => String(url).endsWith("/nodes/retire/"))).toBe(false);
    }
  );

  it("never caches or registers schema_version=1 when schema-probe fails, and registers v2 once retry succeeds", async () => {
    state.env.PAGE_LIVE_WORKER_STARTUP_TIMEOUT_MS = 2_000;
    let probeAttempts = 0;
    state.onPostMessage = (worker, { id, request }) => {
      if (request.kind !== "schema-probe") return;
      probeAttempts += 1;
      if (probeAttempts === 1) {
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

      expect(probeAttempts).toBe(1);
      expect(state.fetchMock.mock.calls.some(([url]) => String(url).endsWith("/nodes/register/"))).toBe(false);
      expect(protocol.isReady()).toBe(false);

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

  it("verifies readiness & HMAC on initializeTemplateSeed and compiles canonical template document", async () => {
    state.onPostMessage = (worker, { id, request }) => {
      if (request.kind === "schema-probe") {
        setTimeout(() => {
          if (!worker.terminated) worker.emit("message", { id, result: okResult(2) });
        }, 50);
        return;
      }
      if (request.kind === "load") {
        setTimeout(() => {
          if (!worker.terminated)
            worker.emit("message", {
              id,
              result: {
                binary: "c2VlZC1iaW4=",
                html: request.html ?? "<p></p>",
                json: { type: "doc", content: [{ type: "paragraph" }] },
                title: request.title,
                schemaVersion: request.schemaVersion ?? 1,
              },
            });
        }, 10);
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
    const makeRes = () => {
      const headers = new Map<string, string>();
      const res = {
        statusCode: 200,
        body: undefined as unknown,
        setHeader: vi.fn((k: string, v: string) => headers.set(k, v)),
        sendStatus: vi.fn((code: number) => {
          res.statusCode = code;
        }),
        status: vi.fn((code: number) => {
          res.statusCode = code;
          return res;
        }),
        json: vi.fn((data: unknown) => {
          res.body = data;
          return res;
        }),
      };
      return res;
    };
    let nonceCounter = 0;
    const makeSignedReq = (payloadObj: object) => {
      const body = Buffer.from(JSON.stringify(payloadObj), "utf8");
      const ts = String(Math.floor(Date.now() / 1000));
      nonceCounter += 1;
      const nonce = String(nonceCounter).padStart(32, "0");
      const path = "/internal/page-template-seed/";
      const checksum = createHash("sha256").update(body).digest("hex");
      const sig = createHmac("sha256", state.env.PAGE_LIVE_INTERNAL_SECRET)
        .update(["POST", path, ts, nonce, checksum].join("\n"))
        .digest("hex");
      return {
        path,
        body,
        headers: { authorization: `PageLive ${ts}:${nonce}:${sig}` },
      };
    };

    try {
      // Before start()/ready -> 503
      const unreadyRes = makeRes();
      await protocol.initializeTemplateSeed(
        makeSignedReq({
          page_id: "11111111-1111-1111-1111-111111111111",
          title: "Runbook",
          description_html: "<p>Restart steps</p>",
          schema_version: 1,
        }) as never,
        unreadyRes as never
      );
      expect(unreadyRes.statusCode).toBe(503);

      const starting = protocol.start();
      await vi.advanceTimersByTimeAsync(50);
      await starting;
      expect(protocol.isReady()).toBe(true);

      const okRes = makeRes();
      const promise = protocol.initializeTemplateSeed(
        makeSignedReq({
          page_id: "11111111-1111-1111-1111-111111111111",
          title: "Runbook",
          description_html: "<p>Restart steps</p>",
          schema_version: 1,
        }) as never,
        okRes as never
      );
      await vi.advanceTimersByTimeAsync(20);
      await promise;
      expect(okRes.statusCode).toBe(200);
      expect(okRes.body).toMatchObject({
        schema_version: 1,
        description_binary: "c2VlZC1iaW4=",
        description_html: "<p>Restart steps</p>",
        title: "Runbook",
      });
    } finally {
      await protocol.stop();
    }
  });
});
