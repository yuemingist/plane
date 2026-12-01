/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { AxiosHeaders } from "axios";
import { fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useNavigationItems } from "@/components/navigation/use-navigation-items";
import { projectWikiService } from "@/services/project/project-wiki.service";
import type { TWikiCollection, TWikiTreeNode } from "@/services/project/project-wiki.service";
import { ProjectWikiView } from "./project-wiki-view";
import { buildWikiTree, getSiblingBeforeIdAfterStep, getSubtreeIds, swapOrderIds } from "./project-wiki.utils";

const context = vi.hoisted(() => ({
  isAdmin: true,
  push: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key, currentLocale: "en" }),
}));

vi.mock("@plane/blocks/toast", () => ({
  setToast: (args: unknown) => context.toast(args),
}));

vi.mock("@/hooks/use-app-router", () => ({
  useAppRouter: () => ({ push: context.push }),
}));

vi.mock("@/hooks/store/user", () => ({
  useUserPermissions: () => ({ allowPermissions: () => context.isAdmin }),
}));

vi.mock("@/hooks/store/use-issue-type", () => ({
  useIssueType: () => ({
    hasEpicType: () => false,
    fetchProjectWorkItemTypes: async () => [],
    areTypesFetched: () => true,
  }),
}));

const okResponse = (data: unknown, status = 200) => ({
  data,
  status,
  statusText: "OK",
  headers: {},
  config: { headers: new AxiosHeaders() },
});

const basePath = "/api/workspaces/team/projects/proj-1/wiki";

const c1: TWikiCollection = {
  id: "col-1",
  name: "Handbook",
  position: 0,
  visibility: "project",
  capabilities: { can_edit: true, can_manage: true },
};

const c2: TWikiCollection = {
  id: "col-2",
  name: "Architecture",
  position: 1,
  visibility: "project",
  capabilities: { can_edit: true, can_manage: true },
};

const rootPage: TWikiTreeNode = {
  id: "page-1",
  name: "Onboarding",
  logo_props: null,
  parent_id: null,
  collection_id: "col-1",
  position: 0,
  capabilities: { can_edit: true, can_move: true },
};

const childPage: TWikiTreeNode = {
  id: "page-2",
  name: "Dev Setup",
  logo_props: null,
  parent_id: "page-1",
  collection_id: "col-1",
  position: 0,
  capabilities: { can_edit: true, can_move: true },
};

const lockedRoot: TWikiTreeNode = {
  id: "page-3",
  name: "Compliance Policy",
  logo_props: null,
  parent_id: null,
  collection_id: "col-1",
  position: 1,
  capabilities: { can_edit: false, can_move: false },
};

const unfiledPage: TWikiTreeNode = {
  id: "page-legacy",
  name: "Legacy Notes",
  logo_props: null,
  parent_id: null,
  collection_id: null,
  position: 0,
  capabilities: { can_edit: true, can_move: true },
};

function mountWiki() {
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
      <ProjectWikiView workspaceSlug="team" projectId="proj-1" />
    </SWRConfig>
  );
}

afterEach(() => {
  context.isAdmin = true;
  context.push.mockReset();
  context.toast.mockReset();
  vi.restoreAllMocks();
});

describe("wiki tree utilities", () => {
  it("builds nested branches, computes subtree exclusions, and resolves move/reorder targets", () => {
    const branches = buildWikiTree([childPage, lockedRoot, rootPage]);
    expect(branches.map((item) => item.id)).toEqual(["page-1", "page-3"]);
    expect(branches[0]?.children.map((item) => item.id)).toEqual(["page-2"]);

    expect(Array.from(getSubtreeIds([rootPage, childPage, lockedRoot], "page-1"))).toEqual(["page-1", "page-2"]);
    expect(swapOrderIds(["col-1", "col-2"], 0, "down")).toEqual(["col-2", "col-1"]);
    expect(getSiblingBeforeIdAfterStep([rootPage, lockedRoot], "page-1", "down")).toBeNull();
    expect(getSiblingBeforeIdAfterStep([rootPage, lockedRoot], "page-3", "up")).toBe("page-1");
  });

  it("registers the Wiki sidebar navigation item when page_view is enabled", () => {
    const enabled = renderHook(() =>
      useNavigationItems({
        workspaceSlug: "team",
        projectId: "proj-1",
        project: { id: "proj-1", page_view: true } as never,
        allowPermissions: () => true,
      })
    );
    expect(enabled.result.current.find((item) => item.key === "wiki")?.href).toBe("/team/projects/proj-1/wiki");

    const disabled = renderHook(() =>
      useNavigationItems({
        workspaceSlug: "team",
        projectId: "proj-1",
        project: { id: "proj-1", page_view: false } as never,
        allowPermissions: () => true,
      })
    );
    expect(disabled.result.current.some((item) => item.key === "wiki")).toBe(false);
  });
});

describe("ProjectWikiView", () => {
  it("renders collection tree respecting capabilities, opens existing editor routes, creates sub-pages, and adopts unfiled pages", async () => {
    vi.spyOn(projectWikiService, "get").mockImplementation(async (url, config) => {
      if (url === `${basePath}/collections/`) return okResponse([c1, c2]);
      if (url === `${basePath}/tree/`) {
        const colId = (config as { params?: { collection_id?: string } } | undefined)?.params?.collection_id;
        if (!colId) return okResponse({ collection_id: null, nodes: [unfiledPage], next_cursor: null });
        if (colId === "col-1") {
          return okResponse({ collection_id: "col-1", nodes: [rootPage, childPage, lockedRoot], next_cursor: null });
        }
        return okResponse({ collection_id: "col-2", nodes: [], next_cursor: null });
      }
      throw new Error(`Unexpected GET ${url}`);
    });

    const post = vi.spyOn(projectWikiService, "post").mockImplementation(async (url) => {
      if (url === `${basePath}/collections/`) return okResponse({ ...c1, id: "col-3", name: "Runbooks" }, 201);
      if (url === `${basePath}/pages/`) {
        return okResponse({ ...childPage, id: "page-new", name: "Checklist", parent_id: "page-1" }, 201);
      }
      if (url === `${basePath}/pages/page-legacy/move/`) {
        return okResponse({ ...unfiledPage, collection_id: "col-2", parent_id: null });
      }
      throw new Error(`Unexpected POST ${url}`);
    });

    mountWiki();

    expect(await screen.findByText("Onboarding")).toBeTruthy();
    expect(screen.getByText("Dev Setup")).toBeTruthy();
    expect(screen.getByText("Compliance Policy")).toBeTruthy();
    expect(screen.getByText("Legacy Notes")).toBeTruthy();

    // Locked page renders link to existing Page editor without write buttons on its row
    const lockedLink = screen.getByRole("link", { name: "Compliance Policy" });
    expect(lockedLink.getAttribute("href")).toBe("/team/projects/proj-1/pages/page-3");
    const lockedRow = lockedLink.closest("li")!;
    expect(within(lockedRow).queryByRole("button", { name: "wiki.project_tree.create_child_page" })).toBeNull();
    expect(within(lockedRow).queryByRole("button", { name: "wiki.project_tree.move_page" })).toBeNull();

    // Create sub-page under Onboarding
    const rootRow = screen.getByRole("link", { name: "Onboarding" }).closest("div")!.parentElement!;
    fireEvent.click(within(rootRow).getByRole("button", { name: "wiki.project_tree.create_child_page" }));
    const createDialog = within(screen.getByRole("dialog"));
    fireEvent.change(createDialog.getByLabelText("wiki.project_tree.page_title"), { target: { value: "Checklist" } });
    fireEvent.click(createDialog.getByRole("button", { name: "common.create" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(`${basePath}/pages/`, {
        name: "Checklist",
        collection_id: "col-1",
        parent_id: "page-1",
      })
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // Adopt unfiled legacy page into Architecture (col-2) via Move modal
    fireEvent.click(screen.getByRole("button", { name: "wiki.project_tree.adopt_page" }));
    const moveDialog = within(screen.getByRole("dialog"));
    fireEvent.change(moveDialog.getByLabelText("wiki.project_tree.target_collection"), { target: { value: "col-2" } });
    fireEvent.click(moveDialog.getByRole("button", { name: "wiki_collections.add_existing_page_modal.submit" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(`${basePath}/pages/page-legacy/move/`, {
        from: { collection_id: null, parent_id: null },
        collection_id: "col-2",
        parent_id: null,
        before_id: null,
      })
    );
  });

  it("handles collection order/rename/non-empty 409 and reloads tree on 409 wiki_tree_changed", async () => {
    let collectionFetches = 0;
    let treeFetches = 0;
    vi.spyOn(projectWikiService, "get").mockImplementation(async (url, config) => {
      if (url === `${basePath}/collections/`) {
        collectionFetches += 1;
        return okResponse([c1, c2]);
      }
      if (url === `${basePath}/tree/`) {
        const colId = (config as { params?: { collection_id?: string } } | undefined)?.params?.collection_id;
        if (!colId) return okResponse({ collection_id: null, nodes: [], next_cursor: null });
        treeFetches += 1;
        return okResponse({ collection_id: "col-1", nodes: [rootPage, lockedRoot], next_cursor: null });
      }
      throw new Error(`Unexpected GET ${url}`);
    });

    const put = vi.spyOn(projectWikiService, "put").mockResolvedValue(okResponse([c2, c1]));

    const del = vi.spyOn(projectWikiService, "delete").mockRejectedValue({
      response: {
        status: 409,
        data: { code: "collection_not_empty", error: "Only empty collections can be deleted." },
      },
    });

    const post = vi.spyOn(projectWikiService, "post").mockRejectedValue({
      response: { status: 409, data: { code: "wiki_tree_changed", error: "The page tree changed." } },
    });

    mountWiki();
    expect(await screen.findByText("Onboarding")).toBeTruthy();

    // Reorder first collection down -> PUT /collections/order/ with full ordered ID array
    fireEvent.click(screen.getAllByRole("button", { name: "wiki.project_tree.move_collection_down" })[0]!);
    await waitFor(() =>
      expect(put).toHaveBeenCalledWith(`${basePath}/collections/order/`, { collection_ids: ["col-2", "col-1"] })
    );

    // Attempt delete on non-empty collection (Handbook = col-1) -> surfaces non-empty message
    const handbookRow = screen.getByRole("button", { name: "Handbook" }).closest("li")!;
    fireEvent.click(within(handbookRow).getByRole("button", { name: "common.delete" }));
    const deleteDialog = within(screen.getByRole("dialog"));
    fireEvent.click(deleteDialog.getByRole("button", { name: "wiki_collections.delete_modal.submit" }));
    await waitFor(() => expect(del).toHaveBeenCalledWith(`${basePath}/collections/col-1/`));
    expect(context.toast).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error", message: "wiki.project_tree.delete_non_empty" })
    );
    fireEvent.click(deleteDialog.getByRole("button", { name: "common.cancel" }));

    // Trigger 409 wiki_tree_changed on move -> shows conflict toast and re-fetches tree
    const initialCollections = collectionFetches;
    const initialTree = treeFetches;
    fireEvent.click(screen.getByRole("button", { name: "wiki.project_tree.move_page_down" }));
    await waitFor(() => expect(post).toHaveBeenCalled());
    await waitFor(() => expect(treeFetches).toBeGreaterThan(initialTree));
    expect(collectionFetches).toBeGreaterThan(initialCollections);
    expect(context.toast).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error", message: "wiki.project_tree.tree_changed_conflict" })
    );
  });
});
