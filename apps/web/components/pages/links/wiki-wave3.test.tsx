/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EditorRefApi } from "@plane/editor";
import type { TPageCommentSelection, TResolvedPageEmbedRef, TWikiPageDetail } from "@plane/types";
import { createPageEmbedResolver } from "@/services/wiki/page-embeds";
import { extractWikiApiError, workspaceWikiService } from "@/services/wiki/workspace-wiki.service";
import type { TPageInstance } from "@/store/pages/base-page";
import { PageWorkItemLinks, WorkItemPageLinks } from "./page-link-widgets";
import { CreateWorkItemFromSelection } from "./work-item-selection";

vi.mock("@plane/i18n", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("next/navigation", () => ({ useParams: () => ({ workspaceSlug: "team" }) }));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: ReactNode }) => <a href={href}>{children}</a>,
}));
vi.mock("@/hooks/store/user", () => ({
  useUser: () => ({ data: { id: "user" }, projectsWithCreatePermissions: { a: 20, b: 20 } }),
}));
vi.mock("./link-dialog", () => ({
  PageLinkDialog: ({ children }: { children: ReactNode }) => <div role="dialog">{children}</div>,
}));
vi.mock("@/components/dropdowns/project/project-select", () => ({
  ProjectSelect: ({
    disabled,
    value,
    onChange,
  }: {
    disabled: boolean;
    value: string;
    onChange: (value: string) => void;
  }) => (
    <select aria-label="Project" disabled={disabled} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Select</option>
      <option value="a">A</option>
      <option value="b">B</option>
    </select>
  ),
}));

const selection: TPageCommentSelection = {
  revision: "12",
  from: "Aa",
  to: "Bb",
  block_id: "block",
  quote: "Protected text",
};
const selectionResult = {
  work_item: { id: "item", project_id: "a", identifier: "A-1", title: "Manual title" },
  link: { page_id: "page", issue_id: "item" },
};
const setupSelection = (copy = true) => {
  vi.spyOn(workspaceWikiService, "fetchPageDetail").mockResolvedValue({
    content_revision: "19",
    capabilities: { can_edit: true },
  } as TWikiPageDetail);
  const created = vi.fn();
  render(
    <CreateWorkItemFromSelection
      workspaceSlug="team"
      pageId="page"
      projectId="a"
      mayOfferCopy={copy}
      selection={selection}
      editorRef={{ current: { getInlineSelectionStatus: () => "ready" } as unknown as EditorRefApi }}
      close={vi.fn()}
      onCreated={created}
    />
  );
  return created;
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Wiki Wave 3", () => {
  it("requests schema version 2 without changing protocol and reads a structured upgrade rejection", async () => {
    const error = {
      response: { status: 409, data: { code: "page_schema_upgrade_required", required_schema_version: 2 } },
    };
    const post = vi.spyOn(workspaceWikiService, "post").mockRejectedValueOnce(error);
    await expect(workspaceWikiService.fetchLiveToken("team", "page")).rejects.toEqual(error);
    expect(post).toHaveBeenCalledWith(
      "/api/workspaces/team/pages/page/live-token/",
      { schema_version: 2 },
      { signal: undefined }
    );
    expect(extractWikiApiError(error)).toMatchObject({
      status: 409,
      code: "page_schema_upgrade_required",
      requiredSchemaVersion: 2,
    });
  });

  it("coalesces and deduplicates refs up to 50, does not hold metadata, and masks resolver failures", async () => {
    const resolve = vi.fn(
      async (ids: string[]): Promise<TResolvedPageEmbedRef[]> =>
        ids.includes("0")
          ? [
              {
                ref_id: "0",
                status: "ok",
                target: { kind: "page", id: "p", title: "Visible", project_id: "a", href: "/team/wiki/p" },
              },
            ]
          : []
    );
    const queued = createPageEmbedResolver(resolve);
    const results = await Promise.all([...Array.from({ length: 52 }, (_, i) => queued(String(i))), queued("0")]);
    expect(resolve.mock.calls.map(([ids]) => ids.length)).toEqual([50, 2]);
    expect(results[0]).toEqual(results.at(-1));
    expect(results[51]).toEqual({ ref_id: "51", status: "unavailable" });
    resolve.mockRejectedValueOnce(new Error("Denied"));
    expect(await queued("0")).toEqual({ ref_id: "0", status: "unavailable" });
    expect(resolve).toHaveBeenCalledTimes(3);
  });

  it("on scope mismatch requires a manual title, sends false and a new key, and never puts the quote in title", async () => {
    const create = vi
      .spyOn(workspaceWikiService, "createWorkItemFromSelection")
      .mockRejectedValueOnce({ response: { status: 409, data: { code: "selection_scope_mismatch" } } })
      .mockResolvedValueOnce(selectionResult);
    const onCreated = setupSelection();
    fireEvent.click(screen.getByRole("checkbox", { name: "wiki_links.copy_selected_text" }));
    fireEvent.click(screen.getByRole("button", { name: "create_work_item" }));
    await screen.findByRole("alert");
    expect(screen.getByRole("alert").textContent).toBe("wiki_links.scope_mismatch");
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect((screen.getByRole("textbox", { name: "common.title" }) as HTMLInputElement).value).toBe("");
    expect((screen.getByRole("button", { name: "create_work_item" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByRole("textbox", { name: "common.title" }), { target: { value: "Manual title" } });
    fireEvent.click(screen.getByRole("button", { name: "create_work_item" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledOnce());
    const first = create.mock.calls[0];
    const second = create.mock.calls[1];
    expect(first[2]).toMatchObject({ copy_selected_text: true, selection: { revision: "19" } });
    expect(first[2]).not.toHaveProperty("title");
    expect(second[2]).toMatchObject({
      copy_selected_text: false,
      title: "Manual title",
      selection: { revision: "19" },
    });
    expect(first[3]).not.toBe(second[3]);
  });

  it("blocks a duplicate click and retries an uncertain submission using its original key and committed revision", async () => {
    const create = vi
      .spyOn(workspaceWikiService, "createWorkItemFromSelection")
      .mockRejectedValueOnce(new TypeError("Network interrupted"))
      .mockResolvedValueOnce(selectionResult);
    const onCreated = setupSelection(false);
    fireEvent.change(screen.getByRole("textbox", { name: "common.title" }), { target: { value: "Manual title" } });
    const submit = screen.getByRole("button", { name: "create_work_item" });
    fireEvent.click(submit);
    fireEvent.click(submit);
    await screen.findByRole("button", { name: "common.retry" });
    expect(create).toHaveBeenCalledOnce();
    expect((screen.getByRole("textbox", { name: "common.title" }) as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "common.retry" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledOnce());
    expect(create.mock.calls[0].slice(0, 4)).toEqual(create.mock.calls[1].slice(0, 4));
  });

  it("keeps copy disabled on a different project, never sending the quote as a title", async () => {
    const create = vi.spyOn(workspaceWikiService, "createWorkItemFromSelection").mockResolvedValue(selectionResult);
    const onCreated = setupSelection();
    fireEvent.click(screen.getByRole("checkbox", { name: "wiki_links.copy_selected_text" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Project" }), { target: { value: "b" } });
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect((screen.getByRole("textbox", { name: "common.title" }) as HTMLInputElement).value).toBe("");
    fireEvent.change(screen.getByRole("textbox", { name: "common.title" }), { target: { value: "Explicit title" } });
    fireEvent.click(screen.getByRole("button", { name: "create_work_item" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledOnce());
    expect(create.mock.calls[0][2]).toMatchObject({
      target_project_id: "b",
      title: "Explicit title",
      copy_selected_text: false,
    });
  });

  it("forwards opaque cursors and shows each reverse page once", async () => {
    const first = { id: "page-1", name: "First page", project_id: "a", sources: ["manual"] as const };
    const next = { id: "page-2", name: "Second page", project_id: "a", sources: ["embed"] as const };
    const list = vi
      .spyOn(workspaceWikiService, "listWorkItemPageLinks")
      .mockImplementation(async (_ws, _proj, _item, cursor) => ({
        results: cursor
          ? [
              { ...first, sources: [...first.sources] },
              { ...next, sources: [...next.sources] },
            ]
          : [{ ...first, sources: [...first.sources] }],
        next_cursor: cursor ? null : "next:opaque",
      }));
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <WorkItemPageLinks workspaceSlug="team" projectId="a" issueId="item" />
      </SWRConfig>
    );
    const more = await screen.findByRole("button", { name: "common.load_more" });
    fireEvent.click(more);
    await screen.findByText("Second page");
    expect(list).toHaveBeenCalledWith("team", "a", "item", "next:opaque");
    expect(screen.getAllByText("First page")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "common.load_more" })).toBeNull();
  });

  it("removes only explicit relations in the UI and hides stale reverse titles on denial", async () => {
    const allow = {
      issue_id: "item",
      project_id: "a",
      identifier: "A-1",
      title: "Shown",
      sources: ["manual", "embed"] as ("manual" | "embed")[],
    };
    const reverse = vi.spyOn(workspaceWikiService, "listWorkItemPageLinks").mockResolvedValue({
      results: [{ id: "page", name: "Public title", project_id: "a", sources: ["manual"] }],
      next_cursor: null,
    });
    const list = vi
      .spyOn(workspaceWikiService, "listPageWorkItemLinks")
      .mockResolvedValue({ results: [allow], next_cursor: null });
    const unlink = vi.spyOn(workspaceWikiService, "unlinkPageWorkItem").mockResolvedValue();
    const page = { id: "page", canCurrentUserAccessPage: true, isContentEditable: true } as TPageInstance;
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <PageWorkItemLinks page={page} />
        <WorkItemPageLinks workspaceSlug="team" projectId="a" issueId="item" />
      </SWRConfig>
    );
    await screen.findByText("Public title");
    await screen.findByRole("button", { name: "wiki_links.unlink" });
    list.mockResolvedValue({ results: [{ ...allow, sources: ["embed"] }], next_cursor: null });
    reverse.mockRejectedValue({ response: { status: 404 } });
    fireEvent.click(screen.getByRole("button", { name: "wiki_links.unlink" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "wiki_links.unlink" })).toBeNull());
    expect(unlink).toHaveBeenCalledWith("team", "page", "item");
    await waitFor(() => expect(screen.queryByText("Public title")).toBeNull());
    expect(screen.getByText("A-1 Shown")).toBeTruthy();
  });

  it("creates a work item with an RFC 4122 UUID v4 key even when crypto.randomUUID is unavailable", async () => {
    vi.stubGlobal("crypto", {
      getRandomValues: (bytes: Uint8Array) => bytes.fill(0x42),
    });
    const create = vi.spyOn(workspaceWikiService, "createWorkItemFromSelection").mockResolvedValue(selectionResult);
    const onCreated = setupSelection(false);
    fireEvent.change(screen.getByRole("textbox", { name: "common.title" }), { target: { value: "HTTP context item" } });
    fireEvent.click(screen.getByRole("button", { name: "create_work_item" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledOnce());
    expect(create.mock.calls[0][3]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  });
});
