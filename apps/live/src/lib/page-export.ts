/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { Worker } from "node:worker_threads";
import type { Request, Response } from "express";
import { env } from "@/env";
import type { RenderInput } from "@/lib/page-export.worker";

const nonces = new Map<string, number>();
let active = 0;

function admit(request: Request): boolean {
  const secret = env.PAGE_LIVE_INTERNAL_SECRET;
  const signed = /^PageLive (\d{10}):([a-f\d]{32}):([a-f\d]{64})$/u.exec(request.headers.authorization ?? "");
  if (!secret || !signed || request.headers.cookie || !Buffer.isBuffer(request.body)) return false;
  const [, timestamp, nonce, digest] = signed;
  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - Number(timestamp)) > 15) return false;
  const body = createHash("sha256").update(request.body).digest("hex");
  const expected = createHmac("sha256", secret)
    .update(["POST", request.path, timestamp, nonce, body].join("\n"))
    .digest();
  if (!timingSafeEqual(Buffer.from(digest, "hex"), expected)) return false;
  for (const [key, expires] of nonces) if (expires < now) nonces.delete(key);
  if (nonces.has(nonce) || nonces.size >= 3000) return false;
  nonces.set(nonce, now + 31);
  return true;
}

function render(input: RenderInput, res: Response) {
  return new Promise<Uint8Array>((resolve, reject) => {
    const worker = new Worker(new URL("./lib/page-export.worker.mjs", import.meta.url), {
      resourceLimits: { maxOldGenerationSizeMb: 192, stackSizeMb: 4 },
    });
    const aborted = () => finish(null);
    const timer = setTimeout(aborted, 15_000);
    const finish = (data: Uint8Array | null) => {
      clearTimeout(timer);
      res.off("close", aborted);
      worker.removeAllListeners();
      void worker.terminate();
      if (data instanceof Uint8Array && data.byteLength <= 50 * 1024 * 1024) resolve(data);
      else reject(new Error("Render did not complete"));
    };
    res.once("close", aborted);
    worker.once("message", finish);
    worker.once("error", aborted);
    worker.once("exit", aborted);
    // eslint-disable-next-line unicorn/require-post-message-target-origin -- Node workers do not accept a target origin.
    worker.postMessage(input);
  });
}

export async function pageExportRenderer(request: Request, res: Response) {
  res.setHeader("Cache-Control", "no-store");
  if (!admit(request)) {
    res.sendStatus(404);
    return;
  }
  if (active >= 2) {
    res.sendStatus(503);
    return;
  }
  active++;
  try {
    const input = JSON.parse(request.body.toString("utf8")) as RenderInput;
    if (
      !input ||
      !["markdown", "pdf"].includes(input.format) ||
      typeof input.title !== "string" ||
      input.title.length > 2000 ||
      typeof input.html !== "string" ||
      Buffer.byteLength(input.html) > 20 * 1024 * 1024 ||
      !input.assets ||
      typeof input.assets !== "object" ||
      Array.isArray(input.assets) ||
      Object.keys(input.assets).length > 200
    ) {
      res.sendStatus(400);
      return;
    }
    const result = await render(input, res);
    res.type(input.format === "pdf" ? "application/pdf" : "text/markdown").send(Buffer.from(result));
  } catch {
    if (!res.destroyed) res.sendStatus(503);
  } finally {
    active--;
  }
}
