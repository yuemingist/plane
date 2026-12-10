/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { Worker } from "node:worker_threads";
import { IncomingMessage, MessageType, OutgoingMessage } from "@hocuspocus/server";
import type { Request, Response } from "express";
import type { Redis } from "ioredis";
import { WebSocket } from "ws";
import type { RawData } from "ws";
import { env } from "@/env";
import { redisManager } from "@/redis";
import { waitForRedisReady } from "@/lib/wait-for-redis";
import type { DocumentRequest, DocumentResult } from "@/lib/page-protocol-document.worker";
import { PagePresence, presenceFrame } from "@/lib/page-presence";
import type { Claim } from "@/lib/page-presence";

const UUID = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/u;
const ROOM = /^[a-f\d-]{36}:[a-f\d-]{36}:(?:0|[1-9]\d{0,18})$/u;
const LEASE_MS = 2_000;
const POLL_MS = 500;
const MAX_FRAME = 256 * 1024;
const MAX_BUFFER = 16 * 1024 * 1024;
const POLL_BATCH = 100;
const AUTH_TIMEOUT = 3000;
const WORKER_STARTUP_TIMEOUT_MS = 15_000;
const WORKER_REQUEST_TIMEOUT_MS = 1_200;
const RECHECK = { close: 4409, label: "ACCESS_RECHECK_REQUIRED", code: "access_recheck_required" };
const REVOKED = { close: 4403, label: "ACCESS_REVOKED", code: "access_revoked" };
const UNAVAILABLE = { close: 1013, label: "ACCESS_TEMPORARILY_UNAVAILABLE", code: "access_unavailable" };
const BAD_FRAME = { close: 1008, label: "INVALID_MESSAGE", code: "invalid_message" };
const LARGE_FRAME = { close: 1009, label: "MESSAGE_TOO_BIG", code: "page_limit_exceeded" };
const hash = (s: string) => createHash("sha256").update(s).digest("hex");

class ApiError extends Error {
  constructor(
    public status: number,
    public code?: string
  ) {
    super("Page Live API refused the operation");
  }
}

type Session = {
  workspace_id: string;
  page_id: string;
  project_id: string;
  user_id: string;
  session_handle: string;
  epoch: string;
  mode: "viewer" | "editor";
  schema_version?: 1 | 2;
  actor: { id: string; name: string; avatar_url: string | null };
};
type Fence = { workspace_id: string; epoch: string; operation_id: string | null; state: "open" | "pending" };
type Pulse = { fences: Fence[]; sessions: Record<string, string>; pending: Fence[]; schema_recheck?: string[] };
type Snapshot = {
  description_binary: string | null;
  description_html: string | null;
  title: string;
  content_revision: string;
  schema_version?: 1 | 2;
  seed_id?: string | null;
};
type Confirmation = { content_revision: string };
type Canonical = {
  revision: string;
  binary: string;
  schemaVersion: 1 | 2;
  html: string;
  json: object;
  title: string;
  seedId?: string;
};
type Socket = {
  ws: WebSocket;
  dead: boolean;
  room?: string;
  workspaceId?: string;
  epoch?: string;
  session?: Session;
  lease: number;
  lastSent: number;
  revision: string;
  binary?: string;
  schemaVersion?: 1 | 2;
  queued: number;
  chain: Promise<void>;
  closed: Promise<void>;
  presence: Claim;
};

export class DocumentWorker {
  private worker?: Worker;
  private workerReady = false;
  private warmup?: Promise<DocumentResult>;
  private activeCount = 0;
  private sequence = 0;
  private pending = new Map<
    number,
    { resolve: (value: DocumentResult) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }
  >();

  constructor(
    private readonly options: {
      startupTimeoutMs?: number;
      requestTimeoutMs?: number;
    } = {}
  ) {}

  private get startupTimeoutMs(): number {
    return this.options.startupTimeoutMs ?? env.PAGE_LIVE_WORKER_STARTUP_TIMEOUT_MS ?? WORKER_STARTUP_TIMEOUT_MS;
  }

  private get requestTimeoutMs(): number {
    return this.options.requestTimeoutMs ?? WORKER_REQUEST_TIMEOUT_MS;
  }

  async run(request: DocumentRequest): Promise<DocumentResult> {
    if (this.activeCount > 32) throw new ApiError(503);
    this.activeCount += 1;
    try {
      const worker = this.worker ?? this.start();
      if (request.kind === "schema-probe") {
        if (this.warmup) return await this.warmup;
        return await this.dispatch(worker, request, this.startupTimeoutMs);
      }
      if (this.workerReady) {
        return await this.dispatch(worker, request, this.requestTimeoutMs);
      }
      return await this.runAfterWarmup(worker, request);
    } finally {
      this.activeCount -= 1;
    }
  }

  private async runAfterWarmup(worker: Worker, request: DocumentRequest): Promise<DocumentResult> {
    const deadline = Date.now() + this.requestTimeoutMs;
    const warmup = this.warmup;
    if (warmup) {
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        // Timeout of a business request during warmup only fails this request with 503;
        // it must not stop() the worker that is still cold-starting in the background.
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          reject(new ApiError(503));
        }, this.requestTimeoutMs);
        void warmup.then(
          () => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              resolve();
            }
            return undefined;
          },
          (error: unknown) => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              reject(error instanceof Error ? error : new ApiError(503));
            }
          }
        );
      });
    }
    const remainingMs = deadline - Date.now();
    if (!this.workerReady || this.worker !== worker || remainingMs <= 0) {
      throw new ApiError(503);
    }
    return this.dispatch(worker, request, remainingMs);
  }

  private dispatch(worker: Worker, request: DocumentRequest, timeoutMs: number): Promise<DocumentResult> {
    if (this.worker !== worker) return Promise.reject(new ApiError(503));
    return new Promise<DocumentResult>((resolve, reject) => {
      const id = ++this.sequence;
      const timer = setTimeout(() => this.stop(worker), timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      // eslint-disable-next-line unicorn/require-post-message-target-origin -- Node workers do not accept a target origin.
      worker.postMessage({ id, request });
    });
  }

  private start() {
    const worker = new Worker(new URL("./lib/page-protocol-document.worker.mjs", import.meta.url), {
      resourceLimits: { maxOldGenerationSizeMb: 128, stackSizeMb: 4 },
    });
    this.worker = worker;
    this.workerReady = false;
    worker.on("message", ({ id, result }: { id: number; result?: DocumentResult }) => {
      const ticket = this.pending.get(id);
      if (!ticket) return;
      this.pending.delete(id);
      clearTimeout(ticket.timer);
      if (result) {
        if (this.worker === worker) this.workerReady = true;
        ticket.resolve(result);
      } else {
        ticket.reject(new ApiError(400, "invalid_document"));
      }
    });
    worker.on("error", () => this.stop(worker));
    worker.on("exit", () => this.stop(worker));
    const warmup = this.dispatch(worker, { kind: "schema-probe" }, this.startupTimeoutMs)
      .then((result) => {
        if (this.worker === worker) this.workerReady = true;
        return result;
      })
      .catch((error: unknown) => {
        this.stop(worker);
        throw error;
      })
      .finally(() => {
        if (this.warmup === warmup) this.warmup = undefined;
      });
    // Observe background warmup rejections so an unawaited warmup failure never triggers unhandledRejection.
    warmup.catch(() => {});
    this.warmup = warmup;
    return worker;
  }

  stop(worker = this.worker) {
    if (!worker || this.worker !== worker) return;
    this.worker = undefined;
    this.workerReady = false;
    this.warmup = undefined;
    for (const { reject, timer } of this.pending.values()) {
      clearTimeout(timer);
      reject(new ApiError(503));
    }
    this.pending.clear();
    void worker.terminate();
  }
}

function rawBuffer(data: RawData): Uint8Array {
  if (Array.isArray(data)) return Buffer.concat(data);
  return data instanceof ArrayBuffer ? new Uint8Array(data) : data;
}

function varUint(value: number): number[] {
  const output: number[] = [];
  for (; value > 127; value >>>= 7) output.push((value & 127) | 128);
  output.push(value);
  return output;
}

function syncFrame(room: string, kind: number, payload: Uint8Array) {
  const name = Buffer.from(room, "utf8");
  return Buffer.concat([
    Buffer.from(varUint(name.length)),
    name,
    Buffer.from([MessageType.Sync, kind, ...varUint(payload.byteLength)]),
    payload,
  ]);
}

export class PageProtocol {
  private readonly bootId = randomUUID();
  private readonly clients = new Set<Socket>();
  private readonly fences = new Map<string, Fence>();
  private readonly inflightAcks = new Map<string, Promise<void>>();
  private readonly documents = new DocumentWorker();
  private schemaVersion?: 1 | 2;
  private readonly selectionNonces = new Map<string, number>();
  private readonly namespace = `plane:${env.PAGE_LIVE_DEPLOYMENT}:`;
  private readonly presence = new PagePresence(this.namespace, () => redisManager.getClient());
  private subscriber?: Redis;
  private timer?: NodeJS.Timeout;
  private ready = false;
  private registrationState: "none" | "registered" | "uncertain" = "none";
  private inflightRegister?: Promise<void>;
  private polling = false;
  private subscribing = false;
  private stopped = false;

  private verifyInternalSignature(req: Request, res: Response): boolean {
    res.setHeader("Cache-Control", "no-store");
    const secret = env.PAGE_LIVE_INTERNAL_SECRET;
    const auth = /^PageLive (\d{10}):([a-f\d]{32}):([a-f\d]{64})$/u.exec(req.headers.authorization ?? "");
    if (!secret || !auth || !Buffer.isBuffer(req.body) || req.headers.cookie) {
      res.sendStatus(404);
      return false;
    }
    const [, timestamp, nonce, digest] = auth;
    const now = Math.floor(Date.now() / 1000);
    if (Math.abs(now - Number(timestamp)) > 15) {
      res.sendStatus(404);
      return false;
    }
    const checksum = createHash("sha256").update(req.body).digest("hex");
    const expected = createHmac("sha256", secret)
      .update(["POST", req.path, timestamp, nonce, checksum].join("\n"))
      .digest();
    if (!timingSafeEqual(Buffer.from(digest, "hex"), expected)) {
      res.sendStatus(404);
      return false;
    }
    for (const [key, expiry] of this.selectionNonces) if (expiry < now) this.selectionNonces.delete(key);
    if (this.selectionNonces.has(nonce) || this.selectionNonces.size >= 2000) {
      res.sendStatus(429);
      return false;
    }
    this.selectionNonces.set(nonce, now + 31);
    return true;
  }

  async initializeTemplateSeed(req: Request, res: Response) {
    if (!this.verifyInternalSignature(req, res)) return;
    if (!this.ready || this.stopped || this.schemaVersion === undefined) {
      res.status(503).json({ code: "page_access_unavailable" });
      return;
    }
    try {
      const payload = JSON.parse(req.body.toString("utf8")) as {
        page_id?: unknown;
        title?: unknown;
        description_html?: unknown;
        schema_version?: unknown;
      };
      const requestedSchemaVersion = payload.schema_version === undefined ? 1 : payload.schema_version;
      if (
        typeof payload.page_id !== "string" ||
        !UUID.test(payload.page_id) ||
        typeof payload.title !== "string" ||
        payload.title.length > 1000 ||
        typeof payload.description_html !== "string" ||
        payload.description_html.length > 5 * 1024 * 1024 ||
        (requestedSchemaVersion !== 1 && requestedSchemaVersion !== 2)
      ) {
        res.sendStatus(400);
        return;
      }
      if (requestedSchemaVersion > this.schemaVersion) {
        res.status(409).json({ code: "page_schema_live_upgrade_required" });
        return;
      }
      const document = await this.documents.run({
        kind: "load",
        schemaVersion: requestedSchemaVersion,
        seed: payload.page_id,
        binary: null,
        html: payload.description_html,
        title: payload.title,
      });
      res.json({
        boot_id: this.bootId,
        schema_version: document.schemaVersion ?? requestedSchemaVersion,
        description_binary: document.binary,
        description_html: document.html,
        description_json: document.json,
        title: document.title,
      });
    } catch (error) {
      if (error instanceof ApiError) {
        res.status(error.status).json(error.code ? { code: error.code } : undefined);
        return;
      }
      res.sendStatus(503);
    }
  }

  async resolveSelection(req: Request, res: Response) {
    if (!this.verifyInternalSignature(req, res)) return;
    try {
      const request = JSON.parse(req.body.toString("utf8")) as Extract<DocumentRequest, { kind: "selections" }>;
      if (
        typeof request.binary !== "string" ||
        !Array.isArray(request.selections) ||
        request.selections.length > 50 ||
        typeof request.strict !== "boolean" ||
        !request.selections.every(
          (entry) =>
            entry &&
            [entry.from, entry.to].every((v) => typeof v === "string" && v.length <= 683) &&
            typeof entry.block_id === "string" &&
            entry.block_id.length <= 200 &&
            typeof entry.quote === "string" &&
            entry.quote.length <= 2000 &&
            [entry.prefix, entry.suffix].every((v) => v === undefined || (typeof v === "string" && v.length <= 128))
        )
      ) {
        res.sendStatus(400);
        return;
      }
      const result = await this.documents.run({ ...request, kind: "selections" });
      res.json({ attached: result.attached });
    } catch {
      res.sendStatus(503);
    }
  }

  private async api<T>(path: string, data: object, cookie = ""): Promise<T> {
    const body = JSON.stringify(data);
    const target = `/api/internal/live/v1/${path}/`;
    const time = String(Math.floor(Date.now() / 1000));
    const nonce = randomBytes(16).toString("hex");
    const signature = createHmac("sha256", env.PAGE_LIVE_INTERNAL_SECRET ?? "")
      .update(["POST", target, time, nonce, this.bootId, hash(cookie), hash(body)].join("\n"))
      .digest("hex");
    const response = await fetch(new URL(target, env.API_BASE_URL), {
      method: "POST",
      body,
      redirect: "error",
      signal: AbortSignal.timeout(1200),
      headers: {
        "Content-Type": "application/json",
        "X-Live-Time": time,
        "X-Live-Nonce": nonce,
        "X-Live-Boot": this.bootId,
        "X-Live-Signature": signature,
        ...(cookie ? { Cookie: cookie } : {}),
      },
    });
    if (!response.ok) {
      const result = (await response.json().catch(() => ({}))) as { code?: string };
      throw new ApiError(response.status, result.code);
    }
    return (response.status === 204 ? undefined : await response.json()) as T;
  }

  async start(): Promise<void> {
    if (!env.PAGE_LIVE_INTERNAL_SECRET) return;
    const redis = redisManager.getClient();
    if (!redis) throw new Error("Page Live v2 requires Redis");
    const subscriber = redis.duplicate({ enableOfflineQueue: false, autoResubscribe: false });
    this.subscriber = subscriber;
    await waitForRedisReady(subscriber);
    subscriber.on("close", () => this.freeze());
    subscriber.on("error", () => this.freeze());
    subscriber.on("ready", () => {
      void this.subscribe().catch(() => this.freeze());
    });
    subscriber.on("pmessage", this.onWakeup);
    await this.subscribe().catch(() => this.freeze());
    this.timer = setInterval(() => {
      for (const socket of this.clients) {
        if (socket.session && socket.lease <= performance.now()) this.disconnect(socket, UNAVAILABLE);
      }
      if (!this.ready && this.subscriber?.status === "ready") void this.subscribe().catch(() => this.freeze());
      else void this.poll();
      if (this.ready) {
        const rooms = new Set([...this.clients].flatMap((c) => (c.session && c.room ? [c.room] : [])));
        void this.presence.expire(rooms);
      }
    }, POLL_MS);
  }

  isReady(): boolean {
    return !env.PAGE_LIVE_INTERNAL_SECRET || this.ready;
  }

  private async subscribe() {
    const sub = this.subscriber;
    if (!sub || this.stopped || this.subscribing) return;
    this.subscribing = true;
    try {
      await sub.psubscribe(
        `${this.namespace}page-acl:v1`,
        `${this.namespace}page-content:v1:*`,
        `${this.presence.prefix}*`
      );
      if (this.schemaVersion === undefined) {
        const probe = await this.documents.run({ kind: "schema-probe" });
        if (probe.schemaVersion !== 1 && probe.schemaVersion !== 2) {
          throw new ApiError(503, "schema_probe_incomplete");
        }
        this.schemaVersion = probe.schemaVersion;
      }
      if (this.stopped) return;
      const register = this.api("nodes/register", {
        boot_id: this.bootId,
        protocol: 2,
        schema_version: this.schemaVersion,
      }).then(
        () => {
          this.registrationState = "registered";
          return undefined;
        },
        (error: unknown) => {
          const explicitClientRejection = error instanceof ApiError && error.status >= 400 && error.status < 500;
          if (!explicitClientRejection) {
            this.registrationState = "uncertain";
          }
          throw error;
        }
      );
      this.inflightRegister = register;
      try {
        await register;
      } finally {
        if (this.inflightRegister === register) this.inflightRegister = undefined;
      }
      if (this.stopped) return;
      this.ready = sub.status === "ready";
      void this.poll();
    } finally {
      this.subscribing = false;
    }
  }

  private freeze() {
    this.ready = false;
    for (const socket of this.clients) this.disconnect(socket, UNAVAILABLE);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    const sockets = [...this.clients];
    this.freeze();
    await Promise.all(sockets.map((socket) => socket.closed));
    await Promise.allSettled(this.inflightAcks.values());
    this.documents.stop();
    this.subscriber?.disconnect();
    if (this.inflightRegister) {
      await Promise.allSettled([this.inflightRegister]);
    }
    const state = this.registrationState;
    this.registrationState = "none";
    if (state === "registered" || state === "uncertain") {
      try {
        await this.api("nodes/retire", {});
      } catch (error) {
        // An uncertain registration may have never committed; 404 on retire is a clean idempotent exit.
        if (!(state === "uncertain" && error instanceof ApiError && error.status === 404)) {
          throw error;
        }
      }
    }
  }

  accept(ws: WebSocket, request: Request) {
    const allowed = new Set(
      env.CORS_ALLOWED_ORIGINS.split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    );
    const origin = request.headers.origin;
    if (!this.ready || !origin || !allowed.has(origin) || !request.headers.cookie) {
      ws.close(this.ready ? REVOKED.close : UNAVAILABLE.close, this.ready ? REVOKED.label : UNAVAILABLE.label);
      return;
    }
    if (this.clients.size >= 1_000) {
      ws.close(UNAVAILABLE.close, UNAVAILABLE.label);
      return;
    }
    let resolveClose!: () => void;
    const closed = new Promise<void>((resolve) => {
      resolveClose = resolve;
    });
    const socket: Socket = {
      ws,
      dead: false,
      lease: 0,
      lastSent: 0,
      revision: "0",
      queued: 0,
      chain: Promise.resolve(),
      closed,
      presence: { owner: `${this.bootId}:${randomUUID()}`, clientClock: -1, timestamps: [] },
    };
    this.clients.add(socket);
    const deadline = setTimeout(() => {
      if (!socket.session) this.disconnect(socket, REVOKED);
    }, AUTH_TIMEOUT);
    ws.once("close", () => {
      clearTimeout(deadline);
      socket.dead = true;
      this.clients.delete(socket);
      const room = socket.room;
      if (room) void socket.chain.then(() => this.presence.release(room, socket.presence)).catch(() => {});
      resolveClose();
    });
    ws.on("error", () => ws.terminate());
    ws.on("message", (raw: RawData | string, binary?: boolean) => {
      // express-ws uses ws 7 (no isBinary argument), while the direct ws 8 API supplies it.
      if (binary === false || typeof raw === "string") {
        this.disconnect(socket, BAD_FRAME);
        return;
      }
      const body = rawBuffer(raw);
      if (body.byteLength > MAX_FRAME || socket.queued >= 8) {
        this.disconnect(socket, body.byteLength > MAX_FRAME ? LARGE_FRAME : BAD_FRAME);
        return;
      }
      this.enqueue(socket, () => this.receive(socket, body, request.headers.cookie ?? ""));
    });
  }

  private enqueue(socket: Socket, fn: () => Promise<void>) {
    if (socket.dead) return;
    socket.queued++;
    socket.chain = socket.chain
      .then(async () => {
        if (!socket.dead) await fn();
        return undefined;
      })
      .catch((e: unknown) => {
        if (e instanceof ApiError) {
          if (
            [
              "page_acl_pending",
              "page_revision_conflict",
              "page_schema_upgrade_required",
              "page_schema_write_disabled",
              "page_schema_downgrade",
            ].includes(e.code ?? "")
          )
            this.disconnect(socket, RECHECK);
          else if ([401, 403, 404].includes(e.status)) this.disconnect(socket, REVOKED);
          else if (e.status >= 500) this.disconnect(socket, UNAVAILABLE);
          else this.disconnect(socket, BAD_FRAME);
        } else if (e instanceof TypeError || (e instanceof Error && e.name === "TimeoutError")) {
          this.disconnect(socket, UNAVAILABLE);
        } else this.disconnect(socket, BAD_FRAME);
      })
      .finally(() => {
        socket.queued--;
      });
  }

  private eligible(socket: Socket): boolean {
    if (socket.dead) return false;
    if (!this.ready || socket.lease <= performance.now()) {
      this.disconnect(socket, UNAVAILABLE);
      return false;
    }
    const fence = socket.workspaceId && this.fences.get(socket.workspaceId);
    if (fence && BigInt(fence.epoch) > BigInt(socket.epoch ?? "0")) {
      this.disconnect(socket, RECHECK, fence.epoch);
      return false;
    }
    return true;
  }

  private send(socket: Socket, frame: Uint8Array) {
    if (!this.eligible(socket) || socket.ws.readyState !== WebSocket.OPEN) return;
    if (socket.ws.bufferedAmount + frame.byteLength > MAX_BUFFER) {
      this.disconnect(socket, UNAVAILABLE);
      return;
    }
    socket.lastSent = performance.now();
    socket.ws.send(frame, { binary: true });
  }

  private disconnect(socket: Socket, reason: typeof RECHECK, epoch?: string) {
    if (socket.dead) return;
    socket.dead = true;
    socket.binary = undefined;
    const ws = socket.ws;
    if (ws.readyState === WebSocket.OPEN) {
      // Do not flush a congested buffer ahead of the close frame. That transport must be terminated.
      if (ws.bufferedAmount) ws.terminate();
      else {
        if (socket.room && [REVOKED.close, RECHECK.close, UNAVAILABLE.close].includes(reason.close)) {
          const control = {
            v: 1,
            type: "page_access",
            code: reason.code,
            epoch: epoch ?? socket.epoch ?? "0",
            retry: reason === REVOKED ? "never" : "reauthorize",
          };
          ws.send(new OutgoingMessage(socket.room).writeStateless(JSON.stringify(control)).toUint8Array(), {
            binary: true,
          });
        }
        ws.close(reason.close, reason.label);
      }
    }
    const deadline = setTimeout(() => ws.terminate(), 175);
    void socket.closed.then(() => clearTimeout(deadline));
  }

  private async receive(socket: Socket, bytes: Uint8Array, cookie: string) {
    const msg = new IncomingMessage(bytes);
    const room = msg.readVarString();
    const [workspaceId, pageId, epoch] = room.split(":");
    if (
      !ROOM.test(room) ||
      !workspaceId ||
      !pageId ||
      !epoch ||
      !UUID.test(workspaceId) ||
      !UUID.test(pageId) ||
      (socket.room && room !== socket.room)
    )
      throw new ApiError(400, "invalid_room");
    const type = msg.readVarUint();
    if (!socket.session) {
      if (type !== MessageType.Auth || msg.readVarUint() !== 0) throw new ApiError(403);
      const token = msg.readVarString();
      if (msg.decoder.pos !== bytes.byteLength || token.length !== 43) throw new ApiError(403);
      socket.room = room;
      socket.workspaceId = workspaceId;
      socket.epoch = epoch;
      socket.lease = performance.now() + LEASE_MS;
      if (socket.dead || !this.ready) return;
      const session = await this.api<Session>("tokens/redeem", { room, token, boot_id: this.bootId }, cookie);
      if (!this.eligible(socket)) return;
      if (session.workspace_id !== workspaceId || session.page_id !== pageId || session.epoch !== epoch)
        throw new ApiError(403);
      socket.session = session;
      const snapshot = await this.load(session);
      if (!this.eligible(socket)) return;
      socket.binary = snapshot.binary;
      socket.schemaVersion = snapshot.schemaVersion;
      socket.revision = snapshot.revision;
      if (snapshot.seedId && session.mode === "editor") {
        await this.commitSeedSnapshot(socket, session, snapshot);
        if (!this.eligible(socket)) return;
      }
      this.send(socket, new OutgoingMessage(room).writeAuthenticated(session.mode !== "editor").toUint8Array());
      void this.sendPresenceSnapshot(socket, room).catch(() => {});
      return;
    }
    if (!this.eligible(socket)) return;
    if (type === MessageType.CLOSE) {
      this.disconnect(socket, { close: 1000, label: "CLOSED", code: "closed" });
      return;
    }
    // Neither raw awareness nor raw sync frames are given to the legacy receiver/Redis extension.
    if (type === MessageType.Awareness) {
      if (bytes.byteLength > 2048) return;
      const state = msg.readVarUint8Array();
      if (msg.decoder.pos !== bytes.byteLength || !socket.session.actor) return;
      await this.presence
        .receive(room, socket.presence, state, socket.session.actor, socket.session.mode)
        .catch(() => {});
      return;
    }
    if (type === MessageType.QueryAwareness || type === MessageType.Stateless) return;
    if (type !== MessageType.Sync && type !== MessageType.SyncReply) throw new ApiError(400);
    const kind = msg.readVarUint();
    const payload = msg.readVarUint8Array();
    if (msg.decoder.pos !== bytes.byteLength || !socket.binary) throw new ApiError(400);
    if (kind === 0) {
      const sync = await this.documents.run({ kind: "sync", binary: socket.binary, vector: payload });
      if (!sync.delta || !sync.vector) throw new ApiError(503);
      this.send(socket, syncFrame(room, 1, sync.delta));
      if (type !== MessageType.SyncReply) this.send(socket, syncFrame(room, 0, sync.vector));
    } else if (kind === 1 || kind === 2) {
      if (socket.session.mode === "viewer") {
        this.send(socket, new OutgoingMessage(room).writeSyncStatus(false).toUint8Array());
        return;
      }
      await this.commit(socket, socket.session, payload);
    } else throw new ApiError(400);
  }

  private async sendPresenceSnapshot(socket: Socket, room: string) {
    for (const entry of await this.presence.list(room)) {
      this.presence.track(room, entry.expiresAt);
      if (entry.owner !== socket.presence.owner && socket.session) this.send(socket, presenceFrame(room, entry));
    }
  }

  private async load(session: Session): Promise<Canonical> {
    const snapshot = await this.api<Snapshot>(`pages/${session.page_id}/snapshot`, {
      session_handle: session.session_handle,
    });
    const schemaVersion = snapshot.schema_version ?? 1;
    if (schemaVersion > (session.schema_version ?? 1)) throw new ApiError(409, "page_schema_upgrade_required");
    const document = await this.documents.run({
      kind: "load",
      schemaVersion,
      seed: session.page_id,
      binary: snapshot.description_binary,
      html: snapshot.description_html,
      title: snapshot.title,
    });
    return {
      binary: document.binary,
      html: document.html,
      json: document.json,
      title: document.title,
      revision: snapshot.content_revision,
      schemaVersion,
      seedId: snapshot.seed_id ?? undefined,
    };
  }

  private async commitSeedSnapshot(socket: Socket, session: Session, snapshot: Canonical): Promise<void> {
    if (!snapshot.seedId || !socket.room || !this.eligible(socket)) return;
    try {
      const saved = await this.api<Confirmation>(`pages/${session.page_id}/commits`, {
        session_handle: session.session_handle,
        epoch: session.epoch,
        base_revision: snapshot.revision,
        update_id: randomUUID(),
        schema_version: snapshot.schemaVersion,
        commit_kind: "seed_init",
        seed_id: snapshot.seedId,
        description_binary: snapshot.binary,
        description_html: snapshot.html,
        description_json: snapshot.json,
        title: snapshot.title,
      });
      if (!this.eligible(socket)) return;
      socket.revision = saved.content_revision;
      this.refreshRoom(socket.room, saved.content_revision);
    } catch (error) {
      if (
        error instanceof ApiError &&
        (error.code === "page_revision_conflict" || error.code === "page_template_seed_already_consumed")
      ) {
        await this.refreshSocket(socket, undefined);
        return;
      }
      throw error;
    }
  }

  private async commit(socket: Socket, session: Session, update: Uint8Array) {
    const update_id = randomUUID();
    for (let attempts = 0; attempts < 3; attempts++) {
      if (!socket.room || !socket.binary || !this.eligible(socket)) return;
      // eslint-disable-next-line no-await-in-loop -- Each retry must apply the update to the latest canonical binary.
      const candidate = await this.documents.run({ kind: "apply", binary: socket.binary, update });
      if (!this.eligible(socket)) return;
      if (candidate.binary === socket.binary) {
        this.send(socket, new OutgoingMessage(socket.room).writeSyncStatus(true).toUint8Array());
        return;
      }
      const schemaVersion = socket.schemaVersion === 2 || candidate.schemaVersion === 2 ? 2 : 1;
      if (schemaVersion > (session.schema_version ?? 1)) throw new ApiError(409, "page_schema_upgrade_required");
      try {
        // eslint-disable-next-line no-await-in-loop -- The commit outcome determines whether a retry is needed.
        const saved = await this.api<Confirmation>(`pages/${session.page_id}/commits`, {
          session_handle: session.session_handle,
          epoch: session.epoch,
          base_revision: socket.revision,
          update_id,
          commit_kind: "edit",
          schema_version: schemaVersion,
          description_binary: candidate.binary,
          description_html: candidate.html,
          description_json: candidate.json,
          title: candidate.title,
        });
        if (!this.eligible(socket)) return;
        socket.binary = candidate.binary;
        socket.schemaVersion = schemaVersion;
        socket.revision = saved.content_revision;
        this.send(socket, new OutgoingMessage(socket.room).writeSyncStatus(true).toUint8Array());
        this.refreshRoom(socket.room, saved.content_revision);
        return;
      } catch (error) {
        if (!(error instanceof ApiError) || error.code !== "page_revision_conflict" || attempts === 2) throw error;
        // eslint-disable-next-line no-await-in-loop -- Reload the newer revision before retrying the update.
        await this.refreshSocket(socket, undefined);
      }
    }
  }

  private async refreshSocket(socket: Socket, revision?: string) {
    if (
      !socket.session ||
      !socket.room ||
      !this.eligible(socket) ||
      (revision !== undefined && BigInt(revision) <= BigInt(socket.revision))
    )
      return;
    const current = await this.load(socket.session);
    if (!this.eligible(socket) || BigInt(current.revision) <= BigInt(socket.revision)) return;
    socket.binary = current.binary;
    socket.schemaVersion = current.schemaVersion;
    socket.revision = current.revision;
    this.send(
      socket,
      new OutgoingMessage(socket.room)
        .createSyncMessage()
        .writeUpdate(Buffer.from(current.binary, "base64"))
        .toUint8Array()
    );
  }

  private refreshRoom(room: string, revision: string) {
    for (const socket of this.clients) {
      if (
        socket.room === room &&
        socket.session &&
        !socket.dead &&
        !socket.queued &&
        BigInt(socket.revision) < BigInt(revision)
      ) {
        this.enqueue(socket, () => this.refreshSocket(socket, revision));
      }
    }
  }

  private readonly onWakeup = (_pattern: string, channel: string, raw: string) => {
    if (!this.ready || raw.length > 2048) return;
    try {
      if (channel === `${this.namespace}page-acl:v1`) {
        // A Redis event is a wake-up, never an authorization decision. Check durable state before ACK.
        void this.poll();
      } else if (channel.startsWith(this.presence.prefix)) {
        const room = channel.slice(this.presence.prefix.length);
        if (!ROOM.test(room)) return;
        const entry = this.presence.decode(raw);
        if (!entry) return;
        const peers = [...this.clients].filter(
          (socket) => socket.session && socket.room === room && socket.presence.owner !== entry.owner
        );
        if (!peers.length) return;
        this.presence.track(room, entry.expiresAt);
        const frame = presenceFrame(room, entry);
        for (const peer of peers) this.send(peer, frame);
      } else if (channel.startsWith(`${this.namespace}page-content:v1:`)) {
        const room = channel.slice(`${this.namespace}page-content:v1:`.length);
        const event = JSON.parse(raw) as { revision?: string; epoch?: string; v?: number };
        if (
          ROOM.test(room) &&
          event.v === 1 &&
          event.epoch === room.split(":")[2] &&
          typeof event.revision === "string" &&
          /^\d{1,19}$/u.test(event.revision)
        )
          this.refreshRoom(room, event.revision);
      }
    } catch {
      /* Malformed wake-up, next primary pulse reconciles. */
    }
  };

  private async poll() {
    if (this.polling || !this.ready) return;
    this.polling = true;
    try {
      const clients = [...this.clients].filter((c) => !c.dead && c.session);
      const batches = Array.from({ length: Math.max(1, Math.ceil(clients.length / POLL_BATCH)) }, (_, i) =>
        clients.slice(i * POLL_BATCH, (i + 1) * POLL_BATCH)
      );
      const started = performance.now();
      const replies = await Promise.all(
        batches.map(async (batch) => ({
          batch,
          pulse: await this.api<Pulse>("fences/check", {
            workspaces: [...new Set(batch.map((c) => c.workspaceId))],
            session_handles: batch.map((c) => c.session?.session_handle),
          }),
        }))
      );
      for (const { batch, pulse } of replies) {
        for (const fence of [...pulse.fences, ...pulse.pending]) {
          const old = this.fences.get(fence.workspace_id);
          if (!old || BigInt(old.epoch) <= BigInt(fence.epoch)) this.fences.set(fence.workspace_id, fence);
          if (fence.state === "pending" && fence.operation_id) this.fence(fence, fence.operation_id);
        }
        for (const socket of batch) {
          if (socket.dead || !socket.session) continue;
          const modeRevision = pulse.sessions[socket.session.session_handle];
          if (pulse.schema_recheck?.includes(socket.session.session_handle)) this.disconnect(socket, RECHECK);
          else if (modeRevision === undefined) this.disconnect(socket, REVOKED);
          else {
            socket.lease = started + LEASE_MS;
            if (socket.room && performance.now() - socket.lastSent > 10_000) {
              this.send(
                socket,
                new OutgoingMessage(socket.room).writeStateless('{"v":1,"type":"page_keepalive"}').toUint8Array()
              );
            }
            if (!socket.queued && BigInt(modeRevision) > BigInt(socket.revision))
              this.enqueue(socket, () => this.refreshSocket(socket, modeRevision));
          }
        }
      }
    } catch {
      // No lease renewal when the primary is unavailable. No guessing from Redis.
      this.freeze();
    } finally {
      this.polling = false;
    }
  }

  private fence(fence: Fence, operationId: string) {
    if (this.inflightAcks.has(operationId)) return;
    const affected = [...this.clients].filter(
      (s) => s.workspaceId === fence.workspace_id && BigInt(s.epoch ?? "0") < BigInt(fence.epoch)
    );
    for (const socket of affected) this.disconnect(socket, RECHECK, fence.epoch);
    const confirmed = Promise.all(affected.map((s) => s.closed))
      .then(() =>
        this.api(`access-changes/${operationId}/ack`, {
          boot_id: this.bootId,
          epoch: fence.epoch,
          status: "fenced",
          closed_count: affected.length,
        })
      )
      .then(() => undefined)
      .catch(() => undefined)
      .finally(() => this.inflightAcks.delete(operationId));
    this.inflightAcks.set(operationId, confirmed);
  }
}

export const pageProtocol = new PageProtocol();
