/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PublishedViewHttpError,
  fetchPublishedViewIssues,
  fetchPublishedViewMeta,
  parsePublishedViewIssuesPage,
  parsePublishedViewMeta,
} from "@/services/published-view.service";

describe("published-view.service", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("fetches view meta with credentials: omit and strips non-allowlisted fields", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          name: "Release Checklist",
          project_identifier: "PUB",
          filters: {
            priority: ["high", "invalid-priority"],
            created_by: ["user-secret-uuid"],
            assignees: ["assignee-secret-uuid"],
          },
          rich_filters: {
            and: [{ state_group__exact: "started" }],
          },
          filters_redacted: true,
          display_filters: {
            layout: "list",
            group_by: "state__group",
            order_by: "sequence_id",
            sub_issue: false,
            secret_flag: true,
          },
          display_properties: {
            key: true,
            state: true,
            priority: true,
            start_date: false,
            due_date: true,
            assignee: true,
          },
          published_at: "2026-12-07T10:00:00Z",
          read_only: true,
          workspace_id: "secret-workspace-id",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const meta = await fetchPublishedViewMeta("valid_anchor-123");

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(String(url)).toMatch(/\/api\/public\/anchor\/valid_anchor-123\/view\/meta\/$/);
    expect(init?.method).toBe("GET");
    expect(init?.credentials).toBe("omit");
    expect(init?.cache).toBe("no-store");

    expect(meta).toEqual({
      name: "Release Checklist",
      project_identifier: "PUB",
      filters: { priority: ["high"] },
      rich_filters: { and: [{ state_group__exact: "started" }] },
      filters_redacted: true,
      display_filters: {
        layout: "list",
        group_by: "state__group",
        order_by: "sequence_id",
        sub_issue: false,
      },
      display_properties: {
        key: true,
        state: true,
        priority: true,
        start_date: false,
        due_date: true,
      },
      published_at: "2026-12-07T10:00:00Z",
      read_only: true,
    });
    expect("workspace_id" in meta).toBe(false);
    expect("assignees" in meta.filters).toBe(false);
    expect("created_by" in meta.filters).toBe(false);
    expect("assignee" in meta.display_properties).toBe(false);
  });

  it("drops unwhitelisted rich_filters nodes at runtime", () => {
    const parsed = parsePublishedViewMeta({
      name: "V1",
      project_identifier: "PRJ",
      filters: {},
      rich_filters: { assignees__in: ["secret-user-id"] },
      filters_redacted: true,
    });

    expect(parsed.rich_filters).toEqual({});
  });

  it("fetches issues with per_page and cursor only, and strips unwhitelisted item attributes", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          next_cursor: "cursor-page-2",
          next_page_results: true,
          total_results: 51,
          results: [
            {
              id: "11111111-1111-1111-1111-111111111111",
              name: "Ship visitor route",
              sequence_id: 42,
              priority: "urgent",
              state_group: "started",
              start_date: "2026-12-01",
              target_date: "2026-12-09",
              description_html: "<p>Secret internal body</p>",
              assignees: [{ display_name: "Alice", email: "alice@example.com" }],
              comments: ["Internal comment"],
              attachments: ["secret.pdf"],
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    const page = await fetchPublishedViewIssues("anchor_abc", { perPage: 50, cursor: "cursor-1" });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0];
    expect(String(url)).toMatch(/\/api\/public\/anchor\/anchor_abc\/view\/issues\/\?per_page=50&cursor=cursor-1$/);
    expect(init?.credentials).toBe("omit");

    expect(page).toEqual({
      next_cursor: "cursor-page-2",
      next_page_results: true,
      total_results: 51,
      results: [
        {
          id: "11111111-1111-1111-1111-111111111111",
          name: "Ship visitor route",
          sequence_id: 42,
          priority: "urgent",
          state_group: "started",
          start_date: "2026-12-01",
          target_date: "2026-12-09",
        },
      ],
    });
    const first = page.results[0] as unknown as Record<string, unknown>;
    expect(first.description_html).toBeUndefined();
    expect(first.assignees).toBeUndefined();
    expect(first.comments).toBeUndefined();
    expect(first.attachments).toBeUndefined();
  });

  it("treats next_page_results=false as end of pagination even when next_cursor is non-empty", () => {
    const parsed = parsePublishedViewIssuesPage({
      next_cursor: "50:1:0",
      next_page_results: false,
      total_results: 1,
      results: [
        {
          id: "item-1",
          name: "Only item",
          sequence_id: 1,
          priority: "none",
          state_group: "backlog",
          start_date: null,
          target_date: null,
        },
      ],
    });

    expect(parsed.next_cursor).toBe("50:1:0");
    expect(parsed.next_page_results).toBe(false);
  });

  it("rejects invalid anchors locally without making network requests", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    await expect(fetchPublishedViewMeta("../secret")).rejects.toMatchObject({
      name: "PublishedViewHttpError",
      status: 404,
    });
    await expect(fetchPublishedViewIssues("bad/anchor")).rejects.toBeInstanceOf(PublishedViewHttpError);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
