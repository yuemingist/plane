/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { createHash } from "node:crypto";
import { IncomingMessage, MessageType } from "@hocuspocus/server";
import type { Redis } from "ioredis";
import * as Y from "yjs";

const UUID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/u;
const COLORS = ["#7741ff", "#0d8050", "#b44219", "#0769ae", "#993d86", "#5e6f11"];
const TTL = 28_000;
const MAX_FRAME = 2048;
const assetUrl = /^\/api\/assets\/v2\/static\/[a-f\d-]{36}\/$/u;
export type Cursor = { anchor: string; head: string };
type Actor = { id: string; name: string; avatar_url: string | null };
export type Claim = { owner: string; clientId?: number; clientClock: number; timestamps: number[] };
export type Presence = {
  v: 1;
  client_id: number;
  clock: number;
  user: Actor & { color: string };
  mode: "viewer" | "editor";
  cursor: Cursor | null;
};
type Envelope = { owner: string; clientId: number; clock: number; expiresAt: number; state: Presence | null };

const MUTATE = `
local now = tonumber(ARGV[1])
local id = ARGV[2]
local owner = ARGV[3]
local previous = redis.call('HGET', KEYS[1], id)
local clock = 0
if previous then
  local row = cjson.decode(previous)
  if row.expiresAt > now and row.owner ~= owner and row.state ~= cjson.null then return '' end
  clock = row.clock
elseif ARGV[4] == 'null' then return '' end
if ARGV[4] == 'null' and previous and cjson.decode(previous).owner ~= owner then return '' end
local cutoff = now - 35000
local stale = redis.call('ZRANGEBYSCORE', KEYS[2], 0, cutoff, 'LIMIT', 0, 64)
for _, field in ipairs(stale) do
  redis.call('ZREM', KEYS[2], field)
  redis.call('HDEL', KEYS[1], field)
end
if not previous and redis.call('HLEN', KEYS[1]) >= 512 then return '' end
local state = cjson.decode(ARGV[4])
clock = clock + 1
if state ~= cjson.null then state.clock = clock end
local expiresAt = now + tonumber(ARGV[5])
local encoded = cjson.encode({owner=owner, clientId=tonumber(id), clock=clock, expiresAt=expiresAt, state=state})
redis.call('HSET', KEYS[1], id, encoded)
redis.call('ZADD', KEYS[2], expiresAt, id)
redis.call('PEXPIRE', KEYS[1], 65000)
redis.call('PEXPIRE', KEYS[2], 65000)
redis.call('PUBLISH', ARGV[6], encoded)
return encoded
`;

const EXPIRE = `
local now = tonumber(ARGV[1])
local ids = redis.call('ZRANGEBYSCORE', KEYS[2], 0, now, 'LIMIT', 0, 256)
for _, id in ipairs(ids) do
  local v = redis.call('HGET', KEYS[1], id)
  if v then
    local row = cjson.decode(v)
    if row.state == cjson.null then
      redis.call('HDEL', KEYS[1], id)
      redis.call('ZREM', KEYS[2], id)
    elseif row.expiresAt <= now then
      row.state = cjson.null
      row.clock = row.clock + 1
      row.expiresAt = now + tonumber(ARGV[2])
      local payload = cjson.encode(row)
      redis.call('HSET', KEYS[1], id, payload)
      redis.call('ZADD', KEYS[2], row.expiresAt, id)
      redis.call('PUBLISH', ARGV[3], payload)
    end
  else
    redis.call('ZREM', KEYS[2], id)
  end
end
local next = redis.call('ZRANGE', KEYS[2], 0, 0, 'WITHSCORES')
return next[2] or ''
`;

function exactArgs(value: unknown, keys: string[]) {
  return (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

function relative(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 683) return false;
  try {
    const buffer = Buffer.from(value, "base64url");
    if (buffer.length > 512 || buffer.toString("base64url") !== value) return false;
    return Buffer.from(Y.encodeRelativePosition(Y.decodeRelativePosition(buffer))).equals(buffer);
  } catch {
    return false;
  }
}

export function decodePresence(bytes: Uint8Array, viewer: boolean) {
  if (bytes.length <= 0 || bytes.length > MAX_FRAME) return null;
  try {
    const message = new IncomingMessage(bytes);
    if (message.readVarUint() !== 1) return null;
    const clientId = message.readVarUint();
    const clock = message.readVarUint();
    const state = JSON.parse(message.readVarString()) as unknown;
    if (
      message.decoder.pos !== bytes.length ||
      !Number.isSafeInteger(clientId) ||
      clientId < 0 ||
      clientId > 0xffffffff ||
      !Number.isSafeInteger(clock) ||
      clock < 0 ||
      clock > 0xffffffff
    )
      return null;
    if (state === null) return { clientId, clock, remove: true, cursor: null };
    // Hocuspocus/Y's first state is {} until the editor decoration sets a cursor.
    if (exactArgs(state, [])) return { clientId, clock, remove: false, cursor: null };
    if (!exactArgs(state, ["cursor"])) return null;
    const cursor = (state as { cursor: unknown }).cursor;
    if (cursor === null) return { clientId, clock, remove: false, cursor: null };
    if (viewer || !exactArgs(cursor, ["anchor", "head"])) return null;
    const { anchor, head } = cursor as Record<string, unknown>;
    if (!relative(anchor) || !relative(head)) return null;
    return { clientId, clock, remove: false, cursor: { anchor, head } };
  } catch {
    return null;
  }
}

function readEnvelope(value: string): Envelope | null {
  if (value.length > 2600) return null;
  try {
    const e = JSON.parse(value) as Envelope;
    if (
      !e ||
      !Number.isInteger(e.clientId) ||
      e.clientId < 0 ||
      e.clientId > 0xffffffff ||
      !Number.isSafeInteger(e.clock) ||
      e.clock < 1 ||
      !Number.isFinite(e.expiresAt)
    )
      return null;
    if (e.state === null) return e;
    const { state } = e;
    if (
      !state ||
      state.v !== 1 ||
      state.client_id !== e.clientId ||
      state.clock !== e.clock ||
      (state.mode !== "viewer" && state.mode !== "editor") ||
      !state.user ||
      !UUID.test(state.user.id) ||
      typeof state.user.name !== "string" ||
      state.user.name.length > 128 ||
      (state.user.avatar_url !== null && !assetUrl.test(state.user.avatar_url)) ||
      !COLORS.includes(state.user.color) ||
      (state.cursor !== null &&
        (state.mode !== "editor" || !relative(state.cursor?.anchor) || !relative(state.cursor?.head)))
    )
      return null;
    e.state = {
      v: 1,
      client_id: e.clientId,
      clock: e.clock,
      user: { id: state.user.id, name: state.user.name, avatar_url: state.user.avatar_url, color: state.user.color },
      mode: state.mode,
      cursor: state.cursor ? { anchor: state.cursor.anchor, head: state.cursor.head } : null,
    };
    return e;
  } catch {
    return null;
  }
}

function varUint(value: number): number[] {
  const bytes = [];
  for (; value >= 128; value = Math.floor(value / 128)) bytes.push((value % 128) | 128);
  bytes.push(value);
  return bytes;
}

export function presenceFrame(room: string, e: Envelope) {
  const name = Buffer.from(room);
  const data = Buffer.from(JSON.stringify(e.state));
  const payload = Buffer.concat([
    Buffer.from([1, ...varUint(e.clientId), ...varUint(e.clock), ...varUint(data.byteLength)]),
    data,
  ]);
  return Buffer.concat([
    Buffer.from(varUint(name.byteLength)),
    name,
    Buffer.from([MessageType.Awareness, ...varUint(payload.byteLength)]),
    payload,
  ]);
}

export class PagePresence {
  readonly prefix: string;
  private readonly deadlines = new Map<string, number>();
  constructor(
    namespace: string,
    private readonly redis: () => Redis | null
  ) {
    this.prefix = `${namespace}page-awareness:v1:`;
  }

  private keys(room: string) {
    // Curly braces keep both keys in the same Redis Cluster hash slot.
    return [`${this.prefix}{${room}}:state`, `${this.prefix}{${room}}:expiry`] as const;
  }

  private async update(room: string, claim: Claim, clientId: number, state: Presence | null) {
    const result = await this.redis()?.eval(
      MUTATE,
      2,
      ...this.keys(room),
      String(Date.now()),
      String(clientId),
      claim.owner,
      JSON.stringify(state),
      String(TTL),
      this.prefix + room
    );
    return typeof result === "string" && result !== "";
  }

  async receive(room: string, claim: Claim, bytes: Uint8Array, actor: Actor, mode: "viewer" | "editor") {
    const now = performance.now();
    claim.timestamps = claim.timestamps.filter((time) => time > now - 1000);
    if (claim.timestamps.length >= 10) return;
    claim.timestamps.push(now);
    const incoming = decodePresence(bytes, mode === "viewer");
    if (
      !incoming ||
      incoming.clock <= claim.clientClock ||
      (claim.clientId !== undefined && claim.clientId !== incoming.clientId)
    )
      return;
    if (incoming.remove && claim.clientId === undefined) return;
    const color = COLORS[createHash("sha256").update(actor.id).digest().readUInt8(0) % COLORS.length];
    const state: Presence | null = incoming.remove
      ? null
      : {
          v: 1,
          client_id: incoming.clientId,
          clock: 0,
          user: {
            id: actor.id,
            name: actor.name.slice(0, 128),
            avatar_url: actor.avatar_url && assetUrl.test(actor.avatar_url) ? actor.avatar_url : null,
            color,
          },
          mode,
          cursor: incoming.cursor,
        };
    if (await this.update(room, claim, incoming.clientId, state)) {
      claim.clientId = incoming.clientId;
      claim.clientClock = incoming.clock;
    }
  }

  async release(room: string, claim: Claim) {
    if (claim.clientId !== undefined) await this.update(room, claim, claim.clientId, null);
  }

  async list(room: string) {
    const [key] = this.keys(room);
    return ((await this.redis()?.hvals(key)) ?? [])
      .map(readEnvelope)
      .filter((value): value is Envelope => !!value?.state && value.expiresAt > Date.now());
  }

  track(room: string, expiry: number) {
    const next = this.deadlines.get(room);
    if (next === undefined || next > expiry) this.deadlines.set(room, expiry);
  }

  async expire(rooms: Set<string>) {
    const now = Date.now();
    await Promise.all(
      [...this.deadlines].map(async ([room, due]) => {
        if (!rooms.has(room)) {
          this.deadlines.delete(room);
          return;
        }
        if (due > now) return;
        this.deadlines.delete(room);
        try {
          const next = await this.redis()?.eval(
            EXPIRE,
            2,
            ...this.keys(room),
            String(now),
            String(TTL),
            this.prefix + room
          );
          if (typeof next === "string" && next) this.track(room, Number(next));
        } catch {
          this.track(room, now + 500);
        }
      })
    );
  }

  decode(value: string) {
    const received = readEnvelope(value);
    return received && received.expiresAt > Date.now() ? received : null;
  }
}
