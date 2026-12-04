/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { spawn } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { IncomingMessage, MessageType, OutgoingMessage } from "@hocuspocus/server";
import { Awareness } from "y-protocols/awareness";
import { PDFParse } from "pdf-parse";
import { afterAll, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import * as Y from "yjs";

const fixture = process.env.PAGE_LIVE_INTEGRATION_FIXTURE;
const api = process.env.API_BASE_URL;
const redis = process.env.PAGE_LIVE_INTEGRATION_REDIS;
const celery = process.env.PAGE_LIVE_INTEGRATION_CELERY === "1";
const origin = "http://127.0.0.1:3600";
const ports = [13162, 13163];
const status = async (port: number) => (await fetch(`http://127.0.0.1:${port}/live/health/`)).status;
type Fixture = {
  slug: string;
  project: string;
  page: string;
  cookies: [string, string];
  member: string;
  collection: string;
  anchor: boolean;
  rich_page?: string;
  legacy_page?: string;
  rich_issue?: string;
  rich_target_project?: string;
};
type Ticket = { token: string; room: string; mode: string; epoch: string; can_write_schema_v2?: boolean };

function watchPresence(provider: HocuspocusProvider) {
  const received = vi.fn();
  provider.on("message", ({ event }: { event: MessageEvent }) => {
    const msg = new IncomingMessage(event.data);
    msg.readVarString();
    if (msg.readVarUint() !== MessageType.Awareness) return;
    const awareness = new IncomingMessage(msg.readVarUint8Array());
    expect(awareness.readVarUint()).toBe(1);
    const clientId = awareness.readVarUint();
    const clock = awareness.readVarUint();
    received(clientId, clock, JSON.parse(awareness.readVarString()));
  });
  return received;
}

function announce(provider: HocuspocusProvider, room: string, awareness: Awareness) {
  provider.configuration.websocketProvider.webSocket?.send(
    new OutgoingMessage(room).createAwarenessUpdateMessage(awareness, [awareness.clientID]).toUint8Array()
  );
}

async function renderSnapshot(format: "markdown" | "pdf") {
  const path = "/live/internal/page-export/";
  const image = "assets/33cb5bcd-dca4-4128-879d-3bf619cc7e2c.png";
  const body = JSON.stringify({
    format,
    title: "Page snapshot",
    html: `<p>Snapshot body${format === "pdf" && process.env.PAGE_EXPORT_PDF_FONT_PATH ? " 页面导出验证" : ""}</p><img src="${image}" alt="Snapshot image">`,
    assets:
      format === "pdf"
        ? {
            [image]: {
              mime: "image/png",
              data: "iVBORw0KGgoAAAANSUhEUgAAAAUAAAAHCAIAAABPxRC5AAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQImWP4z8CAjFA4NOADAMQOIt6I6y9pAAAAAElFTkSuQmCC",
            },
          }
        : {},
  });
  const now = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(16).toString("hex");
  const sha = createHash("sha256").update(body).digest("hex");
  const signature = createHmac("sha256", process.env.PAGE_LIVE_INTERNAL_SECRET ?? "")
    .update(["POST", path, now, nonce, sha].join("\n"))
    .digest("hex");
  const response = await fetch(`http://127.0.0.1:${ports[0]}${path}`, {
    method: "POST",
    body,
    headers: {
      "Content-Type": "application/json",
      Authorization: `PageLive ${now}:${nonce}:${signature}`,
    },
  });
  expect(response.status).toBe(200);
  return Buffer.from(await response.arrayBuffer());
}

describe.skipIf(!fixture || !api || !redis)("Page Live v2 (real API, two Live processes and Redis)", () => {
  const children: ChildProcess[] = [];
  const providers: HocuspocusProvider[] = [];
  const transports: HocuspocusProviderWebsocket[] = [];
  const documents: Y.Doc[] = [];
  const logs: string[] = [];
  afterAll(async () => {
    for (const provider of providers) provider.destroy();
    for (const transport of transports) transport.destroy();
    for (const doc of documents) doc.destroy();
    await Promise.all(
      children.map(async (child) => {
        if (child.exitCode !== null) return;
        const exited = once(child, "exit");
        child.kill("SIGCONT");
        child.kill("SIGTERM");
        const timer = setTimeout(() => child.kill("SIGKILL"), 2500);
        await exited;
        clearTimeout(timer);
      })
    );
  });

  it("commits across nodes, blocks during a missing ACK, physically closes and rejects stale tickets", async () => {
    const data = JSON.parse(fixture!) as Fixture;
    const request = (
      path: string,
      actor: number,
      method: "GET" | "POST" | "PATCH" | "DELETE" = "GET",
      payload?: object
    ) => {
      const url = new URL(path, api);
      const headers = { Cookie: data.cookies[actor], "Content-Type": "application/json" };
      if (method === "GET") return fetch(url, { method: "GET", headers });
      const body = payload ? JSON.stringify(payload) : undefined;
      if (method === "PATCH") return fetch(url, { method: "PATCH", headers, body });
      if (method === "DELETE") return fetch(url, { method: "DELETE", headers, body });
      return fetch(url, { method: "POST", headers, body });
    };
    const workspace = `/api/workspaces/${data.slug}`;
    const ticketPath = `${workspace}/pages/${data.page}/live-token/`;
    const page = `${workspace}/projects/${data.project}/pages/${data.page}`;
    const getTicket = async (actor: number) => {
      const response = await request(ticketPath, actor, "POST", {});
      if (response.status !== 201) throw new Error(`Ticket HTTP ${response.status}: ${await response.text()}`);
      return (await response.json()) as Ticket;
    };
    for (const port of ports) {
      const child = spawn(process.execPath, ["dist/start.mjs"], {
        env: {
          ...process.env,
          PORT: String(port),
          REDIS_URL: redis,
          CORS_ALLOWED_ORIGINS: origin,
          LIVE_SERVER_SECRET_KEY: process.env.LIVE_SERVER_SECRET_KEY || "local-integration-only",
          LIVE_BASE_PATH: "/live",
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      children.push(child);
      child.stdout?.on("data", (piece) => logs.push(String(piece)));
      child.stderr?.on("data", (piece) => logs.push(String(piece)));
    }
    try {
      for (const port of ports) {
        // eslint-disable-next-line no-await-in-loop -- Keep the readiness timeout per node.
        await vi.waitFor(async () => expect(await status(port)).toBe(200), { timeout: 5000 });
      }
      const urls = ports.map((port) => `ws://127.0.0.1:${port}/live/collaboration/?protocol=2`);
      const tickets = await Promise.all([getTicket(0), getTicket(1)]);
      const physicalClose: (number | null)[] = [null, null];
      const connect = (actor: number, ticket: Ticket, closed = physicalClose) => {
        class CookieWebSocket extends WebSocket {
          constructor(address: string) {
            super(address, { headers: { Cookie: data.cookies[actor], Origin: origin } });
            this.on("error", (error) => logs.push(`ws ${actor}: ${error.message}\n`));
            this.once("open", () => logs.push(`ws ${actor}: open\n`));
            this.once("close", (code, reason) => {
              closed[actor] = code;
              logs.push(`ws ${actor}: ${code} ${reason.toString()}\n`);
            });
          }
        }
        const doc = new Y.Doc();
        documents.push(doc);
        const websocketProvider = new HocuspocusProviderWebsocket({
          url: urls[actor],
          autoConnect: false,
          maxAttempts: 1,
          WebSocketPolyfill: CookieWebSocket,
        });
        transports.push(websocketProvider);
        const provider = new HocuspocusProvider({
          name: ticket.room,
          websocketProvider,
          token: ticket.token,
          document: doc,
          awareness: null,
        });
        providers.push(provider);
        provider.attach();
        provider.configuration.websocketProvider.on("close", () => {
          provider.configuration.websocketProvider.shouldConnect = false;
        });
        void websocketProvider.connect().catch(() => {});
        return provider;
      };
      connect(0, tickets[0]);
      connect(1, tickets[1]);
      await vi.waitFor(
        () => {
          expect(providers.every((p) => p.synced)).toBe(true);
          expect(documents.every((doc) => doc.getXmlFragment("default").length > 0)).toBe(true);
        },
        { timeout: 5000 }
      );
      const editor = documents[0].getXmlFragment("default").get(0) as Y.XmlElement;
      const text = new Y.XmlText();
      documents[0].transact(() => {
        editor.setAttribute("id", "integration-block");
        editor.insert(0, [text]);
        text.insert(0, "committed over a real API");
      });
      await vi.waitFor(
        () => expect(documents[1].getXmlFragment("default").toString()).toContain("committed over a real API"),
        { timeout: 5000 }
      );
      const seen = watchPresence(providers[1]);
      const echo = watchPresence(providers[0]);
      const local = new Awareness(documents[0]);
      try {
        const pos = Buffer.from(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text, 1, -1))).toString(
          "base64url"
        );
        local.setLocalState({ cursor: { anchor: pos, head: pos } });
        announce(providers[0], tickets[0].room, local);
        const owner = (
          (await (await request(`${workspace}/pages/${data.page}/`, 0)).json()) as { owner: { id: string } }
        ).owner.id;
        await vi.waitFor(() =>
          expect(seen).toHaveBeenCalledWith(
            documents[0].clientID,
            expect.any(Number),
            expect.objectContaining({
              v: 1,
              user: expect.objectContaining({ id: owner }),
              mode: "editor",
              cursor: { anchor: pos, head: pos },
            })
          )
        );
        expect(echo).not.toHaveBeenCalled();
        local.setLocalState(null);
        announce(providers[0], tickets[0].room, local);
        await vi.waitFor(() => expect(seen).toHaveBeenCalledWith(documents[0].clientID, expect.any(Number), null));
      } finally {
        local.destroy();
      }
      const [markdown, pdf] = await Promise.all([renderSnapshot("markdown"), renderSnapshot("pdf")]);
      expect(markdown.toString()).toContain("Snapshot body");
      expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
      expect(pdf.includes("/Subtype /Image")).toBe(true);
      if (process.env.PAGE_EXPORT_PDF_FONT_PATH) {
        const parser = new PDFParse(new Uint8Array(pdf));
        try {
          expect((await parser.getText()).text.replace(/\s+/gu, "")).toContain("页面导出验证");
        } finally {
          await parser.destroy();
        }
      }
      const legacyPdf = await fetch(`http://127.0.0.1:${ports[0]}/live/pdf-export/`, {
        method: "POST",
        headers: { Cookie: data.cookies[0], "Content-Type": "application/json" },
        body: JSON.stringify({ pageId: data.page, workspaceSlug: data.slug, projectId: data.project }),
      });
      expect(legacyPdf.status).toBe(404);
      if (celery) {
        const endpoint = `${workspace}/wiki/exports/`;
        for (const format of ["markdown", "html", "pdf"]) {
          // eslint-disable-next-line no-await-in-loop -- Run one real export job at a time.
          const created = await fetch(new URL(endpoint, api), {
            method: "POST",
            headers: { Cookie: data.cookies[0], "Content-Type": "application/json", "Idempotency-Key": `w2-${format}` },
            body: JSON.stringify({ format, page_ids: [data.page] }),
          });
          expect(created.status).toBe(202);
          // eslint-disable-next-line no-await-in-loop -- Read this job's ID before polling it.
          const { id } = (await created.json()) as { id: string };
          // eslint-disable-next-line no-await-in-loop -- Complete this job before submitting the next.
          await vi.waitFor(
            async () => {
              const job = await (await request(`${endpoint}${id}/`, 0)).json();
              expect(job, JSON.stringify(job)).toMatchObject({ status: "completed" });
            },
            { timeout: 5000 }
          );
          // eslint-disable-next-line no-await-in-loop -- Download this completed job before advancing.
          const downloaded = await request(`${endpoint}${id}/download/`, 0);
          expect(downloaded.status).toBe(200);
          // eslint-disable-next-line no-await-in-loop -- Verify this download before submitting the next job.
          const bytes = Buffer.from(await downloaded.arrayBuffer());
          expect(format === "pdf" ? bytes.subarray(0, 5).toString() : bytes.toString()).toContain(
            format === "pdf" ? "%PDF-" : "committed over a real API"
          );
        }
        process.stdout.write(
          "Page Live W2: real Celery + private object-store authenticated Markdown/HTML/PDF downloads passed.\n"
        );
      }
      expect((await request(`${page}/description/`, 0)).status).toBe(200);
      expect((await request(`${page}/description/`, 0, "PATCH", {})).status).toBe(409);
      if (data.anchor) {
        const pageUrl = `${workspace}/pages/${data.page}/`;
        const detail = (await (await request(pageUrl, 0)).json()) as { content_revision: string };
        const rel = (index: number) =>
          Buffer.from(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text, index, -1))).toString(
            "base64url"
          );
        const threads = `${pageUrl}comment-threads/`;
        const selection = {
          revision: detail.content_revision,
          from: rel(0),
          to: rel(9),
          block_id: "integration-block",
          quote: "committed",
        };
        const anchored = await request(threads, 0, "POST", { kind: "inline", body: "Verify the anchor", selection });
        expect(anchored.status, JSON.stringify(await anchored.json())).toBe(201);
        const staleAnchor = await request(threads, 0, "POST", {
          kind: "inline",
          body: "Different selection",
          selection: { ...selection, quote: "not the quote" },
        });
        expect(staleAnchor.status).toBe(409);
        expect(await (await request(threads, 1)).json()).toMatchObject({
          results: [{ anchor: { state: "attached" } }],
        });
        if (data.rich_page) {
          const selectionBody = { target_project_id: data.project, selection, title: "Explicit selection title" };
          const create = (body: object, key: string) =>
            fetch(new URL(`${pageUrl}work-items/from-selection/`, api), {
              method: "POST",
              headers: { Cookie: data.cookies[0], "Content-Type": "application/json", "Idempotency-Key": key },
              body: JSON.stringify(body),
            });
          const blocked = await create({ ...selectionBody, copy_selected_text: true }, "w3-copy");
          expect(blocked.status).toBe(409);
          expect(await blocked.json()).toMatchObject({ code: "selection_scope_mismatch" });
          const created = await create(selectionBody, "w3-manual");
          const result = await created.json();
          expect(created.status, JSON.stringify(result)).toBe(201);
          expect(result).toMatchObject({ work_item: { title: "Explicit selection title" } });
          expect(await (await create(selectionBody, "w3-manual")).json()).toEqual(result);
        }
      }
      if (data.legacy_page) {
        const legacyProjectPage = `${workspace}/projects/${data.project}/pages/${data.legacy_page}/`;
        const detail = (await (await request(legacyProjectPage, 0)).json()) as { description_html: string };
        expect(detail.description_html).toContain("[Reference]");
        expect(detail.description_html).not.toMatch(
          /legacy-target-metadata|legacy-project-metadata|legacy target title/
        );
        const legacyReader = connect(
          0,
          (await (await request(`${workspace}/pages/${data.legacy_page}/live-token/`, 0, "POST", {})).json()) as Ticket,
          []
        );
        await vi.waitFor(() =>
          expect(legacyReader.document.getXmlFragment("default").toString()).toContain("[Reference]")
        );
        expect(legacyReader.document.getXmlFragment("default").toString()).not.toContain("legacy-target");
      }
      if (data.rich_page && data.rich_issue) {
        const rich = `${workspace}/pages/${data.rich_page}`;
        const ticket = `${rich}/live-token/`;
        const richTicketResponse = await request(ticket, 0, "POST", { schema_version: 2 });
        const richTicket = (await richTicketResponse.json()) as Ticket;
        expect(richTicketResponse.status, JSON.stringify(richTicket)).toBe(201);
        expect(richTicket.can_write_schema_v2).toBe(true);
        const legacyTicket = (await (await request(ticket, 1, "POST", {})).json()) as Ticket;
        expect(legacyTicket.can_write_schema_v2).toBe(false);
        const closed: (number | null)[] = [null, null];
        const writer = connect(0, richTicket, closed);
        const oldReader = connect(1, legacyTicket, closed);
        await vi.waitFor(() => expect(writer.synced && oldReader.synced).toBe(true));
        const register = await request(`${rich}/embed-refs/`, 0, "POST", { kind: "issue", target_id: data.rich_issue });
        expect(register.status).toBe(201);
        const { ref_id } = (await register.json()) as { ref_id: string };
        let privateAsset: string | undefined;
        const clip = Uint8Array.from([0, 0, 0, 24, ...Buffer.from("ftypmp42abcd")]);
        if (celery) {
          const base = `/api/assets/v2/workspaces/${data.slug}/projects/${data.project}/`;
          const signed = await request(base, 0, "POST", {
            entity_type: "PAGE_DESCRIPTION",
            entity_identifier: data.rich_page,
            size: clip.byteLength,
            type: "video/mp4",
            name: "fixture.mp4",
          });
          const upload = (await signed.json()) as {
            asset_id: string;
            upload_data: { url: string; fields: Record<string, string> };
          };
          expect(signed.status, JSON.stringify({ status: signed.status, asset: Boolean(upload.asset_id) })).toBe(200);
          privateAsset = upload.asset_id;
          expect((await request(`${base}${privateAsset}/`, 0, "PATCH", {})).status).toBe(409);
          const form = new FormData();
          for (const [key, value] of Object.entries(upload.upload_data.fields)) form.append(key, value);
          form.append("file", new Blob([clip], { type: "video/mp4" }), "fixture.mp4");
          expect((await fetch(upload.upload_data.url, { method: "POST", body: form })).ok).toBe(true);
          const anonymous = new URL(upload.upload_data.url);
          anonymous.pathname = `${anonymous.pathname.replace(/\/$/u, "")}/${upload.upload_data.fields.key.split("/").map(encodeURIComponent).join("/")}`;
          expect((await fetch(anonymous, { method: "HEAD" })).ok).toBe(false);
          expect((await request(`${base}${privateAsset}/`, 0, "PATCH", {})).status).toBe(204);
          const allowed = await fetch(new URL(`${base}${privateAsset}/?disposition=inline`, api), {
            headers: { Cookie: data.cookies[1], Range: "bytes=0-15" },
          });
          expect(allowed.status).toBe(206);
          expect(allowed.headers.get("Location")).toBeNull();
          expect(allowed.headers.get("Content-Type")).toBe("video/mp4");
          expect(allowed.headers.get("Cache-Control")).toBe("private, no-store");
          expect(new Uint8Array(await allowed.arrayBuffer())).toEqual(clip);
        }
        const fragment = writer.document.getXmlFragment("default");
        const embed = new Y.XmlElement("issue-embed-component");
        const tabs = new Y.XmlElement("tabs");
        const richBlockId = "05e5d66c-ea50-4b51-ae21-0c33e2a1f743";
        writer.document.transact(() => {
          tabs.setAttribute("id", richBlockId);
          embed.setAttribute("ref_id", ref_id);
          embed.setAttribute("kind", "issue");
          embed.setAttribute("block_id", "opaque-ref-fixture");
          for (const label of ["First tab", "Second tab"]) {
            const tab = new Y.XmlElement("tab");
            tab.setAttribute("label", label);
            const p = new Y.XmlElement("paragraph");
            p.push([new Y.XmlText(`${label} body`)]);
            if (label === "Second tab") {
              const equation = new Y.XmlElement("equationInline");
              equation.setAttribute("latex", "x^2");
              p.push([equation]);
            }
            tab.push([p]);
            tabs.push([tab]);
          }
          fragment.push([embed, tabs]);
          if (privateAsset) {
            const video = new Y.XmlElement("videoComponent");
            video.setAttribute("asset_id", privateAsset);
            fragment.push([video]);
          }
        });
        await vi.waitFor(() => expect(closed[1]).toBe(4409), { timeout: 4000 });
        expect(oldReader.document.getXmlFragment("default").toString()).not.toContain(ref_id);
        const legacyRetry = await request(ticket, 1, "POST", {});
        expect(legacyRetry.status).toBe(409);
        expect(await legacyRetry.json()).toEqual({ code: "page_schema_upgrade_required", required_schema_version: 2 });
        const allowRead = await request(ticket, 1, "POST", { schema_version: 2 });
        expect(allowRead.status).toBe(201);
        const newReader = connect(1, (await allowRead.json()) as Ticket, []);
        const readDoc = newReader.document.getXmlFragment("default");
        await vi.waitFor(() => expect(readDoc.toString()).toContain("Second tab body"));
        expect(readDoc.toString()).toContain(ref_id);
        expect(readDoc.toString()).not.toContain(data.rich_issue);
        expect(readDoc.toString()).not.toContain("target-sentinel");
        expect(readDoc.toString()).toContain('latex="x^2"');
        if (privateAsset) expect(readDoc.toString()).toContain(privateAsset);
        const projectRich = `${workspace}/projects/${data.project}/pages/${data.rich_page}/`;
        const richHTML = (await (await request(projectRich, 0)).json()) as { description_html: string };
        expect(richHTML.description_html).toContain(`data-id="${richBlockId}"`);
        expect(richHTML.description_html).toContain('data-type="equation-inline"');
        expect(richHTML.description_html).toContain("Work item reference");
        expect(richHTML.description_html).not.toContain(data.rich_issue);
        const richRevision = async () =>
          ((await (await request(`${rich}/`, 0)).json()) as { content_revision: string }).content_revision;
        const acceptedRevision = await richRevision();
        const badTicket = await request(ticket, 0, "POST", { schema_version: 2 });
        const badClose: (number | null)[] = [null, null];
        const badWriter = connect(0, (await badTicket.json()) as Ticket, badClose);
        await vi.waitFor(() => expect(badWriter.synced).toBe(true));
        const outside = new Y.XmlElement("videoComponent");
        const unbound = "581d6241-363f-4378-a733-f5cb529bfc58";
        outside.setAttribute("asset_id", unbound);
        badWriter.document.getXmlFragment("default").push([outside]);
        await vi.waitFor(() => expect(badClose[0]).toBe(1008));
        expect(await richRevision()).toBe(acceptedRevision);
        expect(readDoc.toString()).not.toContain(unbound);
        expect(await (await request(`${rich}/embed-refs/resolve/`, 1, "POST", { ref_ids: [ref_id] })).json()).toEqual({
          results: [{ ref_id, status: "unavailable" }],
        });
        expect(await (await request(`${rich}/work-item-links/`, 0)).json()).toMatchObject({
          results: [{ issue_id: data.rich_issue, sources: ["embed"] }],
        });
        expect(
          (await request(`${workspace}/projects/${data.rich_target_project}/issues/${data.rich_issue}/page-links/`, 1))
            .status
        ).toBe(404);
        expect(
          (await request(`${workspace}/projects/${data.project}/pages/${data.rich_page}/description/`, 0, "PATCH", {}))
            .status
        ).toBe(409);
        if (celery) {
          const endpoint = `${workspace}/wiki/exports/`;
          for (const format of ["markdown", "html", "pdf", "zip"]) {
            // eslint-disable-next-line no-await-in-loop -- Run one real export job at a time.
            const job = await fetch(new URL(endpoint, api), {
              method: "POST",
              headers: {
                Cookie: data.cookies[0],
                "Content-Type": "application/json",
                "Idempotency-Key": `w3-${format}`,
              },
              body: JSON.stringify({
                format: format === "zip" ? "html" : format,
                page_ids: [data.rich_page],
                no_assets: format !== "zip",
              }),
            });
            expect(job.status).toBe(202);
            // eslint-disable-next-line no-await-in-loop -- Read this job's ID before polling it.
            const { id } = (await job.json()) as { id: string };
            // eslint-disable-next-line no-await-in-loop -- Complete this job before submitting the next.
            await vi.waitFor(
              async () => {
                const content = await (await request(`${endpoint}${id}/`, 0)).json();
                expect(content, JSON.stringify(content)).toMatchObject({ status: "completed" });
              },
              { timeout: 5000 }
            );
            // eslint-disable-next-line no-await-in-loop -- Download this completed job before advancing.
            const file = await request(`${endpoint}${id}/download/`, 0);
            expect(file.status).toBe(200);
            if (format === "zip") {
              // eslint-disable-next-line no-await-in-loop -- Verify this archive before advancing.
              const archive = Buffer.from(await file.arrayBuffer());
              expect(archive.subarray(0, 2).toString()).toBe("PK");
              expect(archive.includes(`assets/${privateAsset}.mp4`)).toBe(true);
              expect(archive.includes(`page-${data.rich_page}.html`)).toBe(true);
              continue;
            }
            let output: string;
            if (format === "pdf") {
              // eslint-disable-next-line no-await-in-loop -- Load this PDF before starting the next export.
              const parser = new PDFParse(new Uint8Array(await file.arrayBuffer()));
              try {
                // eslint-disable-next-line no-await-in-loop -- Read the current PDF fully before disposing it.
                output = (await parser.getText()).text;
              } finally {
                // eslint-disable-next-line no-await-in-loop -- Release the parser before starting the next job.
                await parser.destroy();
              }
            } else {
              // eslint-disable-next-line no-await-in-loop -- Verify this download before submitting the next job.
              output = await file.text();
            }
            for (const expected of ["First tab body", "Second tab body", "Reference", "x^2"])
              expect(output).toContain(expected);
            if (privateAsset) expect(output).not.toContain(privateAsset);
            for (const hidden of [ref_id, data.rich_issue, "target-sentinel"]) expect(output).not.toContain(hidden);
          }
        }
        process.stdout.write(
          "Page Live W3: real schema upgrade closed the old transport with 4409 before it received rich bytes; opaque ACL and active link projection passed.\n"
        );
      }
      const unused = await getTicket(1);
      children[1].kill("SIGSTOP");
      const started = performance.now();
      const lock = await request(`${page}/lock/`, 0, "POST", {});
      expect(lock.status).toBe(202);
      const operation = (await lock.json()) as { operation_id: string };
      const changes = `${workspace}/page-access-changes/${operation.operation_id}/`;
      try {
        await vi.waitFor(() => expect(physicalClose[0]).toBe(4409), { timeout: 1000 });
        expect(await (await request(changes, 0)).json()).toMatchObject({ status: "pending" });
        expect((await request(ticketPath, 1, "POST", {})).status).toBe(503);
        expect((await request(`${page}/description/`, 1)).ok).toBe(false);
      } finally {
        children[1].kill("SIGCONT");
      }
      await vi.waitFor(() => expect(physicalClose[1]).toBe(4409), { timeout: 1000 });
      const closedMs = Math.round(performance.now() - started);
      await vi.waitFor(
        async () => expect(await (await request(changes, 0)).json()).toMatchObject({ status: "applied" }),
        { timeout: 2000 }
      );
      expect(await getTicket(1)).toMatchObject({ mode: "viewer", epoch: String(Number(unused.epoch) + 1) });
      const staleTransport = new HocuspocusProviderWebsocket({
        url: urls[1],
        autoConnect: false,
        maxAttempts: 1,
        WebSocketPolyfill: class extends WebSocket {
          constructor(address: string) {
            super(address, { headers: { Cookie: data.cookies[1], Origin: origin } });
            this.on("error", () => {});
          }
        },
      });
      transports.push(staleTransport);
      const stale = new HocuspocusProvider({
        name: unused.room,
        websocketProvider: staleTransport,
        token: unused.token,
        awareness: null,
      });
      providers.push(stale);
      stale.attach();
      const staleClosed = vi.fn();
      stale.configuration.websocketProvider.on("close", ({ event }: { event: { code: number } }) => {
        stale.configuration.websocketProvider.shouldConnect = false;
        staleClosed(event.code);
      });
      void staleTransport.connect().catch(() => {});
      await vi.waitFor(() => expect(staleClosed).toHaveBeenCalledWith(4403), { timeout: 3000 });
      expect(stale.isAuthenticated).toBe(false);
      for (const transport of transports) transport.destroy();
      physicalClose.fill(null);
      const current = await Promise.all([getTicket(0), getTicket(1)]);
      const reopened = current.map((ticket, actor) => connect(actor, ticket));
      await vi.waitFor(
        () =>
          expect(
            reopened.every((provider) => provider.isAuthenticated && provider.authorizedScope === "readonly")
          ).toBe(true),
        { timeout: 4000 }
      );
      await vi.waitFor(() =>
        expect(reopened.every((provider) => provider.document.getXmlFragment("default").length > 0)).toBe(true)
      );
      const viewer = reopened[1];
      const denied = vi.fn();
      viewer.on("message", ({ event }: { event: MessageEvent }) => {
        const frame = new IncomingMessage(event.data);
        frame.readVarString();
        if (frame.readVarUint() === MessageType.SyncStatus && frame.readVarUint() === 0) denied();
      });
      const observedAwareness = vi.fn();
      reopened[0].on("message", ({ event }: { event: MessageEvent }) => {
        const frame = new IncomingMessage(event.data);
        frame.readVarString();
        if (frame.readVarUint() === MessageType.Awareness) observedAwareness();
      });
      const aw = new Awareness(viewer.document);
      try {
        aw.setLocalState({ user: { name: "test-viewer" } });
        viewer.configuration.websocketProvider.webSocket?.send(
          new OutgoingMessage(current[1].room).createAwarenessUpdateMessage(aw).toUint8Array()
        );
      } finally {
        aw.destroy();
      }
      const viewerText = (viewer.document.getXmlFragment("default").get(0) as Y.XmlElement).get(0) as Y.XmlText;
      viewerText.insert(viewerText.length, " readonly changes must not propagate");
      await vi.waitFor(() => expect(denied).toHaveBeenCalled());
      expect(observedAwareness).not.toHaveBeenCalled();
      expect(reopened[0].document.getXmlFragment("default").toString()).not.toContain("readonly changes");
      const revokeStarted = performance.now();
      const revoke = await request(
        `${workspace}/projects/${data.project}/wiki/collections/${data.collection}/members/${data.member}/`,
        0,
        "DELETE"
      );
      expect(revoke.status).toBe(202);
      const revokeId = ((await revoke.json()) as { operation_id: string }).operation_id;
      await vi.waitFor(() => expect(physicalClose).toEqual([4409, 4409]), { timeout: 1500 });
      const revokeMs = Math.round(performance.now() - revokeStarted);
      await vi.waitFor(
        async () =>
          expect(await (await request(`${workspace}/page-access-changes/${revokeId}/`, 0)).json()).toMatchObject({
            status: "applied",
          }),
        { timeout: 2000 }
      );
      expect((await request(ticketPath, 1, "POST", {})).status).toBe(404);
      expect((await request(`${workspace}/pages/${data.page}/`, 1)).status).toBe(404);
      expect((await request(`${workspace}/pages/${data.page}/comment-threads/`, 1)).status).toBe(404);
      process.stdout.write(
        `Page Live v2 integration: two real WS closes 4409/4409 in ${closedMs}ms from lock request and ${revokeMs}ms from ACL removal, pending blocked, stale token 4403, revoked member HTTP 404${data.anchor ? ", real anchor resolved" : ""}.\n`
      );
    } catch (error) {
      // No cookies, signed headers or content are written by either node's normal request logging.
      console.error(logs.slice(-60).join(""));
      throw error;
    }
  }, 75000);
});
