/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig, useSWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  TPageCommentThread,
  TWikiCollectionProjection,
  TWikiPageLabel,
  TWikiPageListItem,
  TWikiShareMember,
} from "@plane/types";
import { EPageAccess, EUserPermissions } from "@plane/constants";
import type { TProjectMembership } from "@plane/types";
import { PageCommentsPane } from "@/components/pages/comments/page-comments-pane";
import { PageShareModal } from "@/components/pages/modals/page-share-modal";
import projectMemberService from "@/services/project/project-member.service";
import { projectWikiService } from "@/services/project/project-wiki.service";
import type { TWikiCollection } from "@/services/project/project-wiki.service";
import {
  extractWikiApiError,
  isWikiAclPendingError,
  isWikiCursorResetError,
  workspaceWikiService,
} from "@/services/wiki/workspace-wiki.service";
import type { TPageInstance } from "@/store/pages/base-page";
import { CollectionMembersModal } from "./collection-members-modal";
import { PageWikiLabelsPicker } from "./page-wiki-labels-picker";
import { WikiLabelsModal } from "./wiki-labels-modal";
import { WorkspaceWikiView } from "./workspace-wiki-view";

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  isAdmin: true,
  lastLabelGetValues: null as null | ((params: { cursor?: string; search?: string }) => Promise<unknown>),
  projectMap: {
    "proj-1": { id: "proj-1", name: "Core Engineering", identifier: "CORE" },
    "proj-2": { id: "proj-2", name: "Platform", identifier: "PLAT" },
  } as Record<string, { id: string; name: string; identifier: string }>,
  members: new Map<string, { id: string; display_name: string }>([
    ["user-1", { id: "user-1", display_name: "Alice" }],
    ["user-guest", { id: "user-guest", display_name: "Bob Guest" }],
  ]),
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: { href: string; children?: React.ReactNode }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key, currentLocale: "en" }),
}));

vi.mock("@plane/blocks/toast", () => ({
  setToast: (args: unknown) => mocks.toast(args),
}));

vi.mock("@/hooks/store/user", () => ({
  useUserPermissions: () => ({ allowPermissions: () => mocks.isAdmin }),
  useUserProfile: () => ({ data: { submit_on_enter: false } }),
}));

vi.mock("@/hooks/store/use-project", () => ({
  useProject: () => ({
    workspaceProjectIds: Object.keys(mocks.projectMap),
    getProjectById: (id?: string) => (id ? mocks.projectMap[id] : undefined),
    getPartialProjectById: (id?: string) => (id ? mocks.projectMap[id] : undefined),
  }),
}));

vi.mock("@/hooks/store/use-member", () => ({
  useMember: () => ({
    getUserDetails: (id: string) => mocks.members.get(id),
  }),
}));

vi.mock("@plane/blocks/property-select", () => ({
  LabelPill: ({ label }: { label: { id: string; name: string } }) => (
    <span data-testid={`label-pill-${label.id}`}>{label.name}</span>
  ),
  LabelSelect: ({
    value,
    getValues,
    onChange,
    placeholder,
  }: {
    value: Array<{ id: string; name: string }>;
    getValues?: (params: { cursor?: string; search?: string }) => Promise<unknown>;
    onChange: (ids: string[]) => void;
    placeholder?: string;
  }) => {
    mocks.lastLabelGetValues = getValues ?? null;
    return (
      <div>
        <span>{placeholder}</span>
        <span data-testid="label-select-value">{value.map((v) => v.name).join(",")}</span>
        <button type="button" onClick={() => onChange([...value.map((v) => v.id), "lbl-2"])}>
          trigger-label-change
        </button>
      </div>
    );
  },
}));

const renderWithSWR = (ui: React.ReactNode) =>
  render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>);

const sampleLabels: TWikiPageLabel[] = [
  { id: "lbl-1", name: "Architecture", color: "#2563EB" },
  { id: "lbl-2", name: "RFC", color: "#16A34A" },
];

const sampleCollections: TWikiCollectionProjection[] = [
  {
    id: "col-1",
    project_id: "proj-1",
    name: "Private Specs",
    visibility: "restricted",
    position: 0,
    visible_page_count: 1,
    capabilities: { can_edit: true, can_manage: true },
  },
];

const samplePages: TWikiPageListItem[] = [
  {
    id: "page-1",
    name: "Protocol 2 Spec",
    project_id: "proj-1",
    collection_id: "col-1",
    parent_id: null,
    archived_at: null,
    updated_at: "2026-12-01T10:00:00Z",
    owner: { id: "user-1", name: "Alice", avatar_url: null },
    label_ids: ["lbl-1"],
    capabilities: {
      can_read: true,
      can_edit: true,
      can_comment: true,
      can_share: true,
      can_subscribe: true,
      can_export: true,
    },
  },
];

const createMockPageInstance = (overrides: Partial<TPageInstance> = {}): TPageInstance =>
  ({
    id: "page-1",
    name: "Protocol 2 Spec",
    access: EPageAccess.PUBLIC,
    archived_at: undefined,
    collection_id: null,
    sharing_mode: "inherit",
    wiki_label_ids: ["lbl-1"],
    content_revision: "rev-1",
    project_ids: ["proj-1"],
    isContentEditable: true,
    canCurrentUserChangeAccess: true,
    capabilities: {
      can_read: true,
      can_edit: true,
      can_comment: true,
      can_share: true,
      can_subscribe: true,
      can_export: true,
    },
    mutateProperties: vi.fn(),
    editor: {
      editorRef: null,
      setEditorRef: vi.fn(),
      updateAssetsList: vi.fn(),
    },
    ...overrides,
  }) as unknown as TPageInstance;

describe("Wave 1 Workspace Wiki, Labels, ACL & Comments", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    mocks.toast.mockReset();
    mocks.isAdmin = true;
    mocks.lastLabelGetValues = null;
  });

  it("renders WorkspaceWikiView with view tabs, filters, capabilities badge, and title search q", async () => {
    const listPagesSpy = vi
      .spyOn(workspaceWikiService, "listPages")
      .mockResolvedValue({ results: samplePages, next_cursor: null });
    vi.spyOn(workspaceWikiService, "listCollections").mockResolvedValue({
      results: sampleCollections,
      next_cursor: null,
    });
    vi.spyOn(workspaceWikiService, "listLabelsPage").mockResolvedValue({
      results: sampleLabels,
      next_cursor: null,
    });

    renderWithSWR(<WorkspaceWikiView workspaceSlug="team" />);

    expect(await screen.findByText("Protocol 2 Spec")).toBeTruthy();
    expect(screen.getByText("wiki_acl.roles.editor")).toBeTruthy();
    expect(screen.getByTestId("label-pill-lbl-1")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "wiki_workspace.tabs.shared" }));
    await waitFor(() =>
      expect(listPagesSpy).toHaveBeenCalledWith(
        "team",
        expect.objectContaining({
          view: "shared",
        })
      )
    );

    const searchInput = screen.getByPlaceholderText("wiki_workspace.search_placeholder");
    fireEvent.change(searchInput, { target: { value: "RFC" } });
    await waitFor(() =>
      expect(listPagesSpy).toHaveBeenCalledWith(
        "team",
        expect.objectContaining({
          q: "RFC",
        })
      )
    );
  });

  it("isolates page Wiki labels via wiki_label_ids and PUT D/labels/", async () => {
    vi.spyOn(workspaceWikiService, "listLabels").mockResolvedValue(sampleLabels);
    const replaceSpy = vi
      .spyOn(workspaceWikiService, "replacePageLabels")
      .mockResolvedValue({ label_ids: ["lbl-1", "lbl-2"] });
    const onUpdated = vi.fn();

    renderWithSWR(
      <PageWikiLabelsPicker workspaceSlug="team" pageId="page-1" labelIds={["lbl-1"]} canEdit onUpdated={onUpdated} />
    );

    const triggerBtn = await screen.findByText("trigger-label-change");
    fireEvent.click(triggerBtn);

    await waitFor(() => expect(replaceSpy).toHaveBeenCalledWith("team", "page-1", ["lbl-1", "lbl-2"]));
    expect(onUpdated).toHaveBeenCalledWith(["lbl-1", "lbl-2"]);
  });

  it("validates WikiLabelsModal creation with hex color", async () => {
    vi.spyOn(workspaceWikiService, "listLabels").mockResolvedValue(sampleLabels);
    const createSpy = vi
      .spyOn(workspaceWikiService, "createLabel")
      .mockResolvedValue({ id: "lbl-3", name: "Runbook", color: "#2563EB" });

    renderWithSWR(<WikiLabelsModal isOpen onClose={vi.fn()} workspaceSlug="team" />);

    const input = await screen.findByPlaceholderText("wiki_labels.name_placeholder");
    fireEvent.change(input, { target: { value: "Runbook" } });
    fireEvent.click(screen.getByRole("button", { name: "common.create" }));

    await waitFor(() =>
      expect(createSpy).toHaveBeenCalledWith("team", {
        name: "Runbook",
        color: "#2563EB",
      })
    );
  });

  it("restricts Guest members to viewer in CollectionMembersModal and handles 202 ACL settle", async () => {
    const collection: TWikiCollection = {
      id: "col-1",
      name: "Private Specs",
      position: 0,
      visibility: "restricted",
      capabilities: { can_edit: true, can_manage: true },
    };
    const members: TWikiShareMember[] = [];
    vi.spyOn(projectWikiService, "listCollectionMembers").mockResolvedValue(members);
    vi.spyOn(projectMemberService, "fetchProjectMembers").mockResolvedValue([
      {
        id: "pm-guest",
        member: "user-guest",
        role: EUserPermissions.GUEST,
        original_role: null,
      } as unknown as TProjectMembership,
    ]);
    const upsertSpy = vi.spyOn(projectWikiService, "upsertCollectionMember").mockResolvedValue({
      project_member_id: "pm-guest",
      user: { id: "user-guest", name: "Bob Guest", avatar_url: null },
      role: "viewer",
    });

    renderWithSWR(
      <CollectionMembersModal
        onClose={vi.fn()}
        basePath="/api/workspaces/team/projects/proj-1/wiki"
        workspaceSlug="team"
        projectId="proj-1"
        collection={collection}
      />
    );

    const memberSelect = await screen.findByLabelText("wiki_acl.select_member");
    fireEvent.change(memberSelect, { target: { value: "pm-guest" } });

    const roleSelect = screen.getByLabelText("wiki_acl.role_label");
    const editorOption = Array.from(roleSelect.querySelectorAll("option")).find((o) => o.value === "editor");
    expect(editorOption).toBeUndefined();

    fireEvent.click(screen.getByRole("button", { name: "common.add" }));
    await waitFor(() =>
      expect(upsertSpy).toHaveBeenCalledWith("/api/workspaces/team/projects/proj-1/wiki", "col-1", "pm-guest", "viewer")
    );
  });

  it("upgrades PageShareModal from inherit to members mode with 202 polling", async () => {
    const page = createMockPageInstance({ sharing_mode: "inherit" });
    vi.spyOn(workspaceWikiService, "getPageSharing").mockResolvedValue({
      sharing_mode: "inherit",
      members: [],
    });
    vi.spyOn(projectMemberService, "fetchProjectMembers").mockResolvedValue([]);
    const updateModeSpy = vi.spyOn(workspaceWikiService, "enableMemberSharing").mockResolvedValue({
      sharing_mode: "members",
      members: [],
    });

    renderWithSWR(<PageShareModal isOpen onClose={vi.fn()} workspaceSlug="team" projectId="proj-1" page={page} />);

    const upgradeBtn = await screen.findByRole("button", { name: "wiki_acl.enable_members_sharing" });
    fireEvent.click(upgradeBtn);

    await waitFor(() => expect(updateModeSpy).toHaveBeenCalledWith("team", "page-1"));
    expect(page.mutateProperties).toHaveBeenCalledWith({ sharing_mode: "members" });
  });

  it("renders inline orphaned badge, deleted comment tombstone, and handles 409 conflict in PageCommentsPane", async () => {
    const page = createMockPageInstance();
    const threads: TPageCommentThread[] = [
      {
        id: "thread-1",
        kind: "inline",
        state: "open",
        state_revision: 3,
        author: { id: "user-1", name: "Alice", avatar_url: null },
        created_at: "2026-12-01T10:00:00Z",
        resolved_at: null,
        resolved_by: null,
        last_comment_at: "2026-12-01T10:01:00Z",
        anchor: {
          anchor_id: "anc-1",
          from: "AA",
          to: "BB",
          block_id: "blk-1",
          quote: "Hello",
          state: "orphaned",
        },
        comment_count: 1,
        capabilities: { can_reply: true, can_resolve: true, can_reopen: false, can_delete: true },
        preview_comment: {
          id: "c-1",
          thread_id: "thread-1",
          author: null,
          body: null,
          deleted: true,
          created_at: "2026-12-01T10:00:00Z",
          updated_at: "2026-12-01T10:01:00Z",
          capabilities: { can_edit: false, can_delete: false },
        },
      },
    ];

    vi.spyOn(workspaceWikiService, "listCommentThreads").mockResolvedValue({
      results: threads,
      next_cursor: null,
    });
    const updateStateSpy = vi.spyOn(workspaceWikiService, "updateCommentThreadState").mockRejectedValue({
      response: { status: 409, data: { code: "thread_state_conflict" } },
    });

    const editorRef = { current: null };

    renderWithSWR(
      <PageCommentsPane
        page={page}
        extensionData={{
          workspaceSlug: "team",
          editorRef,
          canComment: true,
          isRevoked: false,
          pendingInlineCapture: null,
          onClearPendingInlineCapture: vi.fn(),
          activeThreadId: null,
          onSelectThreadId: vi.fn(),
        }}
      />
    );

    expect(await screen.findByText("wiki_comments.orphaned_badge")).toBeTruthy();
    expect(screen.getByText("wiki_comments.deleted_placeholder")).toBeTruthy();

    fireEvent.click(screen.getByLabelText("wiki_comments.resolve"));
    await waitFor(() =>
      expect(updateStateSpy).toHaveBeenCalledWith("team", "page-1", "thread-1", {
        state: "resolved",
        if_state_revision: 3,
      })
    );
    await waitFor(() => expect(mocks.toast).toHaveBeenCalled());
  });
});

const makeWikiPageItem = (id: string, overrides: Partial<TWikiPageListItem> = {}): TWikiPageListItem => ({
  id,
  name: `Page ${id}`,
  project_id: "proj-1",
  collection_id: "col-1",
  parent_id: null,
  archived_at: null,
  updated_at: "2026-12-01T10:00:00Z",
  owner: { id: "user-1", name: "Alice", avatar_url: null },
  label_ids: [],
  capabilities: {
    can_read: true,
    can_edit: true,
    can_comment: true,
    can_share: true,
    can_subscribe: true,
    can_export: true,
  },
  ...overrides,
});

const makeCollectionItem = (id: string, position: number): TWikiCollectionProjection => ({
  id,
  project_id: "proj-1",
  name: `Collection ${id}`,
  visibility: "project",
  position,
  visible_page_count: 1,
  capabilities: { can_edit: true, can_manage: true },
});

const makeLabelItem = (id: string): TWikiPageLabel => ({
  id,
  name: `Label ${id}`,
  color: "#2563EB",
});

describe("WorkspaceWikiService & WorkspaceWikiView pagination, epoch reset, 503 pending, and race guards", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    mocks.toast.mockReset();
    mocks.isAdmin = true;
    mocks.lastLabelGetValues = null;
  });

  it("extracts Retry-After, classifies 409/400/503 errors, and keeps listLabels compatible alongside listLabelsPage", async () => {
    const err409 = { response: { status: 409, data: { code: "wiki_tree_changed" } } };
    const err400 = { response: { status: 400, data: { code: "invalid_cursor" } } };
    const err503 = {
      response: {
        status: 503,
        headers: { "Retry-After": "2" },
        data: { code: "page_acl_pending" },
      },
    };
    expect(isWikiCursorResetError(err409)).toBe(true);
    expect(isWikiCursorResetError(err400)).toBe(true);
    expect(isWikiCursorResetError({ response: { status: 409, data: { code: "other" } } })).toBe(false);
    expect(isWikiAclPendingError(err503)).toBe(true);
    expect(extractWikiApiError(err503).retryAfterMs).toBe(2000);

    const getSpy = vi.spyOn(
      workspaceWikiService as unknown as { get: (...args: unknown[]) => Promise<unknown> },
      "get"
    );
    getSpy.mockResolvedValueOnce({
      data: { results: [makeLabelItem("lbl-51")], next_cursor: "lbl-cursor-2" },
    });
    const paged = await workspaceWikiService.listLabelsPage("team", { cursor: "lbl-cursor-1" });
    expect(paged).toEqual({ results: [makeLabelItem("lbl-51")], next_cursor: "lbl-cursor-2" });
    expect(getSpy).toHaveBeenCalledWith("/api/workspaces/team/wiki/page-labels/", {
      params: { cursor: "lbl-cursor-1" },
    });

    getSpy.mockResolvedValueOnce({
      data: { results: sampleLabels, next_cursor: "lbl-cursor-2" },
    });
    const legacy = await workspaceWikiService.listLabels("team");
    expect(legacy).toEqual(sampleLabels);

    const ac = new AbortController();
    getSpy.mockResolvedValueOnce({ data: { results: [], next_cursor: null } });
    await workspaceWikiService.listPages(
      "team",
      { view: "shared", q: "  hello  ", label_ids: ["l1", "l2"] },
      ac.signal
    );
    expect(getSpy).toHaveBeenLastCalledWith(
      "/api/workspaces/team/wiki/pages/?view=shared&q=hello&label_id=l1&label_id=l2",
      { signal: ac.signal }
    );
  });

  it("resets extra pages & selection and re-queries page 1 on 409 wiki_tree_changed and 400 invalid_cursor", async () => {
    const page1Old = makeWikiPageItem("p-old-1");
    const page2Old = makeWikiPageItem("p-old-2");
    const page1New = makeWikiPageItem("p-new-1");

    const listPagesSpy = vi
      .spyOn(workspaceWikiService, "listPages")
      .mockResolvedValueOnce({ results: [page1Old], next_cursor: "cur-2" })
      .mockResolvedValueOnce({ results: [page2Old], next_cursor: "cur-3" })
      .mockRejectedValueOnce({ response: { status: 409, data: { code: "wiki_tree_changed" } } })
      .mockResolvedValueOnce({ results: [page1New], next_cursor: "cur-new-2" })
      .mockRejectedValueOnce({ response: { status: 400, data: { code: "invalid_cursor" } } })
      .mockResolvedValueOnce({ results: [makeWikiPageItem("p-final-1")], next_cursor: null });

    vi.spyOn(workspaceWikiService, "listCollections").mockResolvedValue({
      results: sampleCollections,
      next_cursor: null,
    });
    vi.spyOn(workspaceWikiService, "listLabelsPage").mockResolvedValue({
      results: sampleLabels,
      next_cursor: null,
    });

    renderWithSWR(<WorkspaceWikiView workspaceSlug="team" />);

    expect(await screen.findByText("Page p-old-1")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "wiki_workspace.load_more" }));
    expect(await screen.findByText("Page p-old-2")).toBeTruthy();

    const checkboxes = screen.getAllByRole("checkbox");
    fireEvent.click(checkboxes[0]);
    fireEvent.click(checkboxes[1]);
    expect(screen.getByRole("button", { name: "wiki_export.export_selected" })).toBeTruthy();

    // Trigger 409 wiki_tree_changed on 3rd page -> clears tail & selection, re-fetches page 1
    fireEvent.click(screen.getByRole("button", { name: "wiki_workspace.load_more" }));
    expect(await screen.findByText("Page p-new-1")).toBeTruthy();
    expect(screen.queryByText("Page p-old-1")).toBeNull();
    expect(screen.queryByText("Page p-old-2")).toBeNull();
    expect(screen.queryByRole("button", { name: "wiki_export.export_selected" })).toBeNull();
    expect(mocks.toast).toHaveBeenCalledWith(
      expect.objectContaining({ message: "wiki.project_tree.tree_changed_conflict" })
    );

    // Trigger 400 invalid_cursor -> clears tail and re-fetches page 1 again
    fireEvent.click(screen.getByRole("button", { name: "wiki_workspace.load_more" }));
    expect(await screen.findByText("Page p-final-1")).toBeTruthy();
    expect(screen.queryByText("Page p-new-1")).toBeNull();
    expect(listPagesSpy).toHaveBeenCalledTimes(6);
  });

  it("hides old authorized results and clears tail on 503 page_acl_pending with bounded Retry-After retries", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const p1 = makeWikiPageItem("p-auth-1");
    const p2 = makeWikiPageItem("p-auth-2");
    const err503 = {
      response: {
        status: 503,
        headers: { "Retry-After": "1" },
        data: { code: "page_acl_pending" },
      },
    };

    const listPagesSpy = vi
      .spyOn(workspaceWikiService, "listPages")
      .mockResolvedValueOnce({ results: [p1], next_cursor: "cur-2" })
      .mockResolvedValueOnce({ results: [p2], next_cursor: "cur-3" })
      // Load more hits 503, then bounded retries (max 2) also return 503 and stop
      .mockRejectedValueOnce(err503)
      .mockRejectedValueOnce(err503)
      .mockRejectedValueOnce(err503)
      // Manual retry succeeds
      .mockResolvedValueOnce({ results: [makeWikiPageItem("p-reauth-1")], next_cursor: null });

    vi.spyOn(workspaceWikiService, "listCollections").mockResolvedValue({
      results: sampleCollections,
      next_cursor: null,
    });
    vi.spyOn(workspaceWikiService, "listLabelsPage").mockResolvedValue({
      results: sampleLabels,
      next_cursor: null,
    });

    renderWithSWR(<WorkspaceWikiView workspaceSlug="team" />);

    expect(await screen.findByText("Page p-auth-1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "wiki_workspace.load_more" }));
    expect(await screen.findByText("Page p-auth-2")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("checkbox")[0]);

    // Trigger 503 on Load More -> hides old authorized pages, clears selection, schedules bounded retry
    fireEvent.click(screen.getByRole("button", { name: "wiki_workspace.load_more" }));
    await waitFor(() => expect(screen.getByText("wiki_acl.pending_apply")).toBeTruthy());
    expect(screen.queryByText("Page p-auth-1")).toBeNull();
    expect(screen.queryByText("Page p-auth-2")).toBeNull();
    expect(screen.queryByRole("button", { name: "wiki_export.export_selected" })).toBeNull();

    // Retry #1 after 1000ms -> 503
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(listPagesSpy).toHaveBeenCalledTimes(4);

    // Retry #2 after 1000ms -> 503 -> exhausted, stops looping
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    await waitFor(() => expect(screen.getByText("wiki_acl.pending_timeout")).toBeTruthy());
    expect(listPagesSpy).toHaveBeenCalledTimes(5);

    // Advance further -> no infinite loop
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(listPagesSpy).toHaveBeenCalledTimes(5);

    // Manual retry recovers
    fireEvent.click(screen.getByRole("button", { name: "common.retry" }));
    expect(await screen.findByText("Page p-reauth-1")).toBeTruthy();
  });

  it("clears extra pages and prunes revoked selection on first-page SWR revalidation and discards stale in-flight tail responses", async () => {
    const p1 = makeWikiPageItem("p-1");
    const p2 = makeWikiPageItem("p-2");
    const p3 = makeWikiPageItem("p-3");

    let resolveSlowTail!: (val: { results: TWikiPageListItem[]; next_cursor: string | null }) => void;
    const slowTailPromise = new Promise<{ results: TWikiPageListItem[]; next_cursor: string | null }>((resolve) => {
      resolveSlowTail = resolve;
    });

    vi.spyOn(workspaceWikiService, "listPages")
      // Initial page 1
      .mockResolvedValueOnce({ results: [p1, p2], next_cursor: "cur-2" })
      // Page 2 load
      .mockResolvedValueOnce({ results: [p3], next_cursor: "cur-3" })
      // Revalidation of page 1 (p2 revoked, new cursor)
      .mockResolvedValueOnce({ results: [p1], next_cursor: "cur-fresh-2" })
      // Slow page 2 under "all" view that resolves after switching to "shared"
      .mockImplementationOnce(() => slowTailPromise)
      // Shared view page 1
      .mockResolvedValueOnce({ results: [makeWikiPageItem("p-shared-1")], next_cursor: null })
      // Other workspace fallback
      .mockResolvedValue({ results: [], next_cursor: null });

    vi.spyOn(workspaceWikiService, "listCollections").mockResolvedValue({
      results: sampleCollections,
      next_cursor: null,
    });
    vi.spyOn(workspaceWikiService, "listLabelsPage").mockResolvedValue({
      results: sampleLabels,
      next_cursor: null,
    });

    const SwrMutateTrigger = () => {
      const { mutate } = useSWRConfig();
      return (
        <button
          type="button"
          onClick={() => void mutate((key) => Array.isArray(key) && key[0] === "WORKSPACE_WIKI_PAGES")}
        >
          trigger-swr-revalidate
        </button>
      );
    };

    const swrCache = new Map();
    const { rerender } = render(
      <SWRConfig value={{ provider: () => swrCache, dedupingInterval: 0 }}>
        <SwrMutateTrigger />
        <WorkspaceWikiView workspaceSlug="team" />
      </SWRConfig>
    );

    expect(await screen.findByText("Page p-1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "wiki_workspace.load_more" }));
    expect(await screen.findByText("Page p-3")).toBeTruthy();

    // Select p-1, p-2 (will be revoked), and p-3 (tail)
    const boxes = screen.getAllByRole("checkbox");
    fireEvent.click(boxes[0]);
    fireEvent.click(boxes[1]);
    fireEvent.click(boxes[2]);

    // Trigger SWR first-page revalidation -> clears extra p-3, prunes p-2 & p-3 from selection
    fireEvent.click(screen.getByRole("button", { name: "trigger-swr-revalidate" }));
    await waitFor(() => expect(screen.queryByText("Page p-3")).toBeNull());
    expect(screen.queryByText("Page p-2")).toBeNull();
    expect(screen.getByText("Page p-1")).toBeTruthy();
    // Only p-1 remains checked
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(true);

    // Start slow Load More, then switch tab to "shared" before it resolves
    fireEvent.click(screen.getByRole("button", { name: "wiki_workspace.load_more" }));
    fireEvent.click(screen.getByRole("tab", { name: "wiki_workspace.tabs.shared" }));
    expect(await screen.findByText("Page p-shared-1")).toBeTruthy();

    // Stale tail resolves late -> must NOT mix into "shared"
    await act(async () => {
      resolveSlowTail({ results: [makeWikiPageItem("p-stale-tail")], next_cursor: "cur-stale" });
    });
    expect(screen.queryByText("Page p-stale-tail")).toBeNull();
    expect(screen.getByText("Page p-shared-1")).toBeTruthy();

    // Switching workspace resets filters cleanly
    rerender(
      <SWRConfig value={{ provider: () => swrCache, dedupingInterval: 0 }}>
        <SwrMutateTrigger />
        <WorkspaceWikiView workspaceSlug="other-team" />
      </SWRConfig>
    );
    await waitFor(() =>
      expect(workspaceWikiService.listPages).toHaveBeenCalledWith(
        "other-team",
        expect.objectContaining({ view: "all" })
      )
    );
  });

  it("supports bounded on-demand cursor pagination for 51+ collections and labels without auto-looping", async () => {
    const first50Cols = Array.from({ length: 50 }, (_, i) => makeCollectionItem(`col-${i + 1}`, i));
    const col51 = makeCollectionItem("col-51", 50);
    const first50Labels = Array.from({ length: 50 }, (_, i) => makeLabelItem(`lbl-${i + 1}`));
    const lbl51 = makeLabelItem("lbl-51");

    const pageWith51 = makeWikiPageItem("p-51", {
      collection_id: "col-51",
      label_ids: ["lbl-51"],
    });

    vi.spyOn(workspaceWikiService, "listPages").mockResolvedValue({ results: [pageWith51], next_cursor: null });

    const listColsSpy = vi
      .spyOn(workspaceWikiService, "listCollections")
      .mockResolvedValueOnce({ results: first50Cols, next_cursor: "col-cur-2" })
      .mockResolvedValueOnce({ results: [col51], next_cursor: "col-cur-3" })
      .mockRejectedValueOnce({ response: { status: 409, data: { code: "wiki_tree_changed" } } })
      .mockResolvedValueOnce({ results: first50Cols, next_cursor: null });

    const listLabelsSpy = vi
      .spyOn(workspaceWikiService, "listLabelsPage")
      .mockResolvedValueOnce({ results: first50Labels, next_cursor: "lbl-cur-2" })
      .mockResolvedValueOnce({ results: [lbl51], next_cursor: null });

    renderWithSWR(<WorkspaceWikiView workspaceSlug="team" />);

    expect(await screen.findByText("Page p-51")).toBeTruthy();
    // Bounded: only 1 page fetched on mount (no auto-loop)
    expect(listColsSpy).toHaveBeenCalledTimes(1);
    expect(listLabelsSpy).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Collection col-51")).toBeNull();
    expect(screen.queryByTestId("label-pill-lbl-51")).toBeNull();

    // Click on-demand Load More for collections -> fetches page 2 once and renders collection badge & option
    fireEvent.click(screen.getByRole("button", { name: "wiki_workspace.filter_collection: wiki_workspace.load_more" }));
    expect(await screen.findAllByText("Collection col-51")).toHaveLength(2);
    expect(listColsSpy).toHaveBeenCalledTimes(2);
    expect(listColsSpy).toHaveBeenLastCalledWith(
      "team",
      { project_id: undefined, cursor: "col-cur-2" },
      expect.any(AbortSignal)
    );

    // Click on-demand Load More for labels -> fetches page 2 once and renders label pill
    fireEvent.click(screen.getByRole("button", { name: "wiki_workspace.filter_labels: wiki_workspace.load_more" }));
    expect(await screen.findByTestId("label-pill-lbl-51")).toBeTruthy();
    expect(listLabelsSpy).toHaveBeenCalledTimes(2);
    expect(listLabelsSpy).toHaveBeenLastCalledWith("team", { cursor: "lbl-cur-2" }, expect.any(AbortSignal));

    // Clicking collection Load More when 409 wiki_tree_changed -> discards tail and re-queries page 1
    fireEvent.click(screen.getByRole("button", { name: "wiki_workspace.filter_collection: wiki_workspace.load_more" }));
    await waitFor(() => expect(listColsSpy).toHaveBeenCalledTimes(4));
    expect(screen.queryByText("Collection col-51")).toBeNull();
  });

  it("hides held first-page collections and labels on 503/403/404 SWR failures and restores interactive pagination on recovery", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const err503 = {
      response: { status: 503, headers: { "Retry-After": "1" }, data: { code: "page_acl_pending" } },
    };
    const err403 = { response: { status: 403, data: { code: "page_action_forbidden" } } };

    vi.spyOn(workspaceWikiService, "listPages").mockResolvedValue({ results: samplePages, next_cursor: "page-cur-2" });
    vi.spyOn(workspaceWikiService, "listLabels").mockResolvedValue(sampleLabels);

    const listColsSpy = vi
      .spyOn(workspaceWikiService, "listCollections")
      .mockResolvedValueOnce({ results: sampleCollections, next_cursor: "col-cur-2" })
      .mockRejectedValueOnce(err503)
      .mockRejectedValueOnce(err503)
      .mockRejectedValueOnce(err503)
      .mockResolvedValueOnce({ results: [makeCollectionItem("col-safe", 0)], next_cursor: "col-safe-cur-2" });

    const listLabelsSpy = vi
      .spyOn(workspaceWikiService, "listLabelsPage")
      .mockResolvedValueOnce({ results: sampleLabels, next_cursor: "lbl-cur-2" })
      .mockRejectedValueOnce(err403)
      .mockResolvedValueOnce({ results: [makeLabelItem("lbl-safe")], next_cursor: "lbl-safe-cur-2" });

    let revalidateCatalogs!: () => void;
    const MutateCatalogTrigger = () => {
      const { mutate } = useSWRConfig();
      revalidateCatalogs = () => {
        void mutate(["WORKSPACE_WIKI_COLLECTIONS", "team", ""]);
        void mutate(["WORKSPACE_WIKI_LABELS_PAGE", "team"]);
      };
      return null;
    };

    renderWithSWR(
      <>
        <MutateCatalogTrigger />
        <WorkspaceWikiView workspaceSlug="team" />
      </>
    );

    expect(await screen.findByText("Protocol 2 Spec")).toBeTruthy();
    expect(screen.getByLabelText("wiki_workspace.filter_collection")).toBeTruthy();
    expect(screen.getByTestId("label-pill-lbl-1")).toBeTruthy();

    // Select a collection, select a label, and open WikiLabelsModal
    fireEvent.change(screen.getByLabelText("wiki_workspace.filter_collection"), { target: { value: "col-1" } });
    fireEvent.click(screen.getByRole("button", { name: "trigger-label-change" }));
    fireEvent.click(screen.getByRole("button", { name: "wiki_labels.manage_title" }));
    expect(screen.getByPlaceholderText("wiki_labels.name_placeholder")).toBeTruthy();

    // Trigger SWR revalidation -> collections hits 503, labels hits 403 -> both hide stale base/selection/modal
    await act(async () => {
      revalidateCatalogs();
    });

    await waitFor(() => expect(screen.queryByLabelText("wiki_workspace.filter_collection")).toBeNull());
    expect(screen.queryByText(/Private Specs/)).toBeNull();
    expect(screen.queryByTestId("label-pill-lbl-1")).toBeNull();
    expect(screen.queryByTestId("label-select-value")).toBeNull();
    expect(screen.queryByRole("button", { name: "wiki_labels.manage_title" })).toBeNull();
    expect(screen.queryByPlaceholderText("wiki_labels.name_placeholder")).toBeNull();
    expect(screen.getByText("wiki_acl.pending_apply")).toBeTruthy();
    expect(screen.getByText("wiki_acl.access_revoked_description")).toBeTruthy();

    // Exhaust bounded 503 retries for collections (2 retries) -> stops without looping
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    await waitFor(() => expect(screen.getByText("wiki_acl.pending_timeout")).toBeTruthy());
    expect(listColsSpy).toHaveBeenCalledTimes(4);
    expect(screen.queryByText(/Private Specs/)).toBeNull();

    // Manual retry restores both catalogs and interactive Load More buttons
    fireEvent.click(screen.getByRole("button", { name: "wiki_workspace.filter_collection: common.retry" }));
    fireEvent.click(screen.getByRole("button", { name: "wiki_workspace.filter_labels: common.retry" }));

    expect(await screen.findByText("Collection col-safe")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "wiki_workspace.filter_collection: wiki_workspace.load_more" })
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "wiki_workspace.filter_labels: wiki_workspace.load_more" })).toBeTruthy();
    expect(listLabelsSpy).toHaveBeenCalledTimes(3);
  });

  it("invalidates held catalogs on pages 503, keeps old restricted names hidden while catalog refresh is delayed/rejected, and shows only new items on recovery", async () => {
    const err503 = {
      response: { status: 503, headers: { "Retry-After": "1" }, data: { code: "page_acl_pending" } },
    };
    const err403 = { response: { status: 403, data: { code: "page_action_forbidden" } } };

    let resolveDelayedCols!: (val: { results: TWikiCollectionProjection[]; next_cursor: string | null }) => void;
    const delayedColsPromise = new Promise<{ results: TWikiCollectionProjection[]; next_cursor: string | null }>(
      (resolve) => {
        resolveDelayedCols = resolve;
      }
    );

    const recoveredPages: TWikiPageListItem[] = [
      makeWikiPageItem("page-recovered", {
        name: "Public Spec",
        collection_id: "col-public",
        label_ids: ["lbl-public"],
      }),
    ];

    vi.spyOn(workspaceWikiService, "listPages")
      .mockResolvedValueOnce({ results: samplePages, next_cursor: "page-cur-2" })
      .mockRejectedValueOnce(err503)
      .mockResolvedValue({ results: recoveredPages, next_cursor: "page-cur-recovered" });

    const listColsSpy = vi
      .spyOn(workspaceWikiService, "listCollections")
      .mockResolvedValueOnce({ results: sampleCollections, next_cursor: "col-cur-2" })
      .mockImplementationOnce(() => delayedColsPromise)
      .mockResolvedValue({
        results: [
          {
            id: "col-public",
            project_id: "proj-1",
            name: "Public Handbook",
            visibility: "project",
            position: 0,
            visible_page_count: 1,
            capabilities: { can_edit: true, can_manage: false },
          },
        ],
        next_cursor: "col-public-cur-2",
      });

    const listLabelsSpy = vi
      .spyOn(workspaceWikiService, "listLabelsPage")
      .mockResolvedValueOnce({ results: sampleLabels, next_cursor: "lbl-cur-2" })
      .mockRejectedValueOnce(err403)
      .mockResolvedValueOnce({
        results: [{ id: "lbl-public", name: "Public Label", color: "#10B981" }],
        next_cursor: "lbl-public-cur-2",
      });

    renderWithSWR(<WorkspaceWikiView workspaceSlug="team" />);
    expect(await screen.findByText("Protocol 2 Spec")).toBeTruthy();
    expect(screen.getAllByText(/Private Specs/)).toHaveLength(2);
    expect(screen.getByTestId("label-pill-lbl-1")).toBeTruthy();

    // Load More hits 503 -> pages AND restricted collection/label catalogs are hidden
    fireEvent.click(screen.getByRole("button", { name: "wiki_workspace.load_more" }));
    await waitFor(() => expect(screen.getByText("wiki_acl.pending_apply")).toBeTruthy());
    expect(screen.queryByText(/Private Specs/)).toBeNull();
    expect(screen.queryByLabelText("wiki_workspace.filter_collection")).toBeNull();
    expect(screen.queryByTestId("label-select-value")).toBeNull();

    // Manual retry recovers pages (200), while collections refresh is delayed and labels refresh rejects (403)
    fireEvent.click(screen.getByRole("button", { name: "common.retry" }));
    expect(await screen.findByText("Public Spec")).toBeTruthy();
    expect(listColsSpy).toHaveBeenCalledTimes(2);
    expect(listLabelsSpy).toHaveBeenCalledTimes(2);

    // Old restricted collection & label must remain invisible during delay/rejection
    expect(screen.queryByText(/Private Specs/)).toBeNull();
    expect(screen.queryByLabelText("wiki_workspace.filter_collection")).toBeNull();
    expect(screen.queryByTestId("label-pill-lbl-1")).toBeNull();
    expect(screen.queryByText("Architecture")).toBeNull();
    expect(screen.getByText("wiki_acl.access_revoked_description")).toBeTruthy();

    // Switching project filter while collections refresh is still unresolved must NOT bypass and expose old catalog
    fireEvent.change(screen.getByLabelText("wiki_workspace.filter_project"), { target: { value: "proj-2" } });
    expect(screen.queryByText(/Private Specs/)).toBeNull();
    expect(screen.queryByLabelText("wiki_workspace.filter_collection")).toBeNull();

    // Resolve delayed collections with only the new authorized item
    await act(async () => {
      resolveDelayedCols({
        results: [
          {
            id: "col-public",
            project_id: "proj-1",
            name: "Public Handbook",
            visibility: "project",
            position: 0,
            visible_page_count: 1,
            capabilities: { can_edit: true, can_manage: false },
          },
        ],
        next_cursor: "col-public-cur-2",
      });
    });

    expect(await screen.findAllByText("Public Handbook")).toHaveLength(2);
    expect(screen.queryByText(/Private Specs/)).toBeNull();
    expect(
      screen.getByRole("button", { name: "wiki_workspace.filter_collection: wiki_workspace.load_more" })
    ).toBeTruthy();
    // Rejected labels remain hidden until a real retry succeeds with new authorized labels
    expect(screen.queryByTestId("label-select-value")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "wiki_workspace.filter_labels: common.retry" }));
    expect(await screen.findByTestId("label-pill-lbl-public")).toBeTruthy();
    expect(screen.queryByTestId("label-pill-lbl-1")).toBeNull();
    expect(screen.getByRole("button", { name: "wiki_workspace.filter_labels: wiki_workspace.load_more" })).toBeTruthy();
    expect(listLabelsSpy).toHaveBeenCalledTimes(3);
  });

  it("invalidates catalogs on pages 409 wiki_tree_changed, cancels in-flight tail, blocks filter bypass, and unlocks only after fresh base succeeds", async () => {
    let resolveStaleColTail!: (val: { results: TWikiCollectionProjection[]; next_cursor: string | null }) => void;
    const staleColTailPromise = new Promise<{ results: TWikiCollectionProjection[]; next_cursor: string | null }>(
      (resolve) => {
        resolveStaleColTail = resolve;
      }
    );
    let resolveNewCols!: (val: { results: TWikiCollectionProjection[]; next_cursor: string | null }) => void;
    const newColsPromise = new Promise<{ results: TWikiCollectionProjection[]; next_cursor: string | null }>(
      (resolve) => {
        resolveNewCols = resolve;
      }
    );

    const recoveredPage = makeWikiPageItem("page-epoch2", {
      name: "Epoch 2 Page",
      collection_id: "col-epoch2",
      label_ids: ["lbl-epoch2"],
    });

    vi.spyOn(workspaceWikiService, "listPages")
      .mockResolvedValueOnce({ results: samplePages, next_cursor: "page-cur-2" })
      .mockResolvedValueOnce({ results: samplePages, next_cursor: "page-cur-2-filtered" })
      .mockRejectedValueOnce({ response: { status: 409, data: { code: "wiki_tree_changed" } } })
      .mockResolvedValue({ results: [recoveredPage], next_cursor: null });

    const listColsSpy = vi
      .spyOn(workspaceWikiService, "listCollections")
      .mockResolvedValueOnce({ results: sampleCollections, next_cursor: "col-cur-2" })
      .mockImplementationOnce(() => staleColTailPromise)
      .mockImplementationOnce(() => newColsPromise);

    const listLabelsSpy = vi
      .spyOn(workspaceWikiService, "listLabelsPage")
      .mockResolvedValueOnce({ results: sampleLabels, next_cursor: null })
      .mockRejectedValueOnce({ response: { status: 403, data: { code: "page_action_forbidden" } } });

    renderWithSWR(<WorkspaceWikiView workspaceSlug="team" />);
    expect(await screen.findByText("Protocol 2 Spec")).toBeTruthy();
    expect(screen.getAllByText(/Private Specs/)).toHaveLength(2);

    // Select collection & start an in-flight collection tail request before pages 409 happens
    fireEvent.change(screen.getByLabelText("wiki_workspace.filter_collection"), { target: { value: "col-1" } });
    await screen.findByText("Protocol 2 Spec");
    fireEvent.click(screen.getByRole("button", { name: "wiki_workspace.filter_collection: wiki_workspace.load_more" }));

    // Trigger pages 409 wiki_tree_changed -> invalidates catalogs, clears selection/tail, re-fetches pages (200)
    fireEvent.click(screen.getByRole("button", { name: "wiki_workspace.load_more" }));
    expect(await screen.findByText("Epoch 2 Page")).toBeTruthy();

    // Even if stale pre-409 collection tail resolves now, it is cancelled/ignored and old names stay hidden
    await act(async () => {
      resolveStaleColTail({ results: [makeCollectionItem("col-stale", 1)], next_cursor: null });
    });
    expect(screen.queryByText(/Private Specs/)).toBeNull();
    expect(screen.queryByText("Collection col-stale")).toBeNull();
    expect(screen.queryByLabelText("wiki_workspace.filter_collection")).toBeNull();
    expect(screen.queryByTestId("label-pill-lbl-1")).toBeNull();
    expect(listColsSpy).toHaveBeenCalledTimes(3);
    expect(listLabelsSpy).toHaveBeenCalledTimes(2);

    // Switching tab while collections refresh is pending cannot bypass hidden catalog
    fireEvent.click(screen.getByRole("tab", { name: "wiki_workspace.tabs.shared" }));
    expect(screen.queryByText(/Private Specs/)).toBeNull();
    expect(screen.queryByLabelText("wiki_workspace.filter_collection")).toBeNull();

    // New collections base resolves -> only new collection renders; rejected labels stay hidden
    await act(async () => {
      resolveNewCols({
        results: [
          {
            id: "col-epoch2",
            project_id: "proj-1",
            name: "Team Docs",
            visibility: "project",
            position: 0,
            visible_page_count: 1,
            capabilities: { can_edit: true, can_manage: false },
          },
        ],
        next_cursor: null,
      });
    });

    expect(await screen.findAllByText("Team Docs")).toHaveLength(2);
    expect(screen.queryByText(/Private Specs/)).toBeNull();
    expect(screen.queryByTestId("label-select-value")).toBeNull();
    expect(screen.getByText("wiki_acl.access_revoked_description")).toBeTruthy();
  });

  it("discards stale in-flight collection/label tail responses and hides stale LabelSelect picker results", async () => {
    let resolveSlowCol!: (val: { results: TWikiCollectionProjection[]; next_cursor: string | null }) => void;
    const slowColPromise = new Promise<{ results: TWikiCollectionProjection[]; next_cursor: string | null }>(
      (resolve) => {
        resolveSlowCol = resolve;
      }
    );

    let resolveSlowLabel!: (val: { results: TWikiPageLabel[]; next_cursor: string | null }) => void;
    const slowLabelPromise = new Promise<{ results: TWikiPageLabel[]; next_cursor: string | null }>((resolve) => {
      resolveSlowLabel = resolve;
    });

    vi.spyOn(workspaceWikiService, "listPages").mockImplementation(async (slug) =>
      slug === "other-team"
        ? { results: [makeWikiPageItem("p-w2", { label_ids: ["lbl-w2"] })], next_cursor: null }
        : { results: [], next_cursor: null }
    );

    vi.spyOn(workspaceWikiService, "listCollections")
      .mockResolvedValueOnce({ results: [makeCollectionItem("col-p1", 0)], next_cursor: "col-cur-p1" })
      .mockImplementationOnce(() => slowColPromise)
      .mockResolvedValue({ results: [makeCollectionItem("col-p2", 0)], next_cursor: null });

    vi.spyOn(workspaceWikiService, "listLabelsPage")
      .mockResolvedValueOnce({ results: [makeLabelItem("lbl-w1")], next_cursor: "lbl-cur-w1" })
      .mockImplementationOnce(() => slowLabelPromise)
      .mockResolvedValue({ results: [makeLabelItem("lbl-w2")], next_cursor: null });

    const swrCache = new Map();
    const { rerender } = render(
      <SWRConfig value={{ provider: () => swrCache, dedupingInterval: 0 }}>
        <WorkspaceWikiView workspaceSlug="team" />
      </SWRConfig>
    );

    expect(await screen.findByText("Collection col-p1")).toBeTruthy();
    expect(mocks.lastLabelGetValues).toBeTruthy();

    // Start slow collection tail load, then switch project to proj-2 before it resolves
    fireEvent.click(screen.getByRole("button", { name: "wiki_workspace.filter_collection: wiki_workspace.load_more" }));
    fireEvent.change(screen.getByLabelText("wiki_workspace.filter_project"), { target: { value: "proj-2" } });
    expect(await screen.findByText("Collection col-p2")).toBeTruthy();

    await act(async () => {
      resolveSlowCol({ results: [makeCollectionItem("col-stale-p1", 1)], next_cursor: "col-stale-cur" });
    });
    expect(screen.queryByText("Collection col-stale-p1")).toBeNull();

    // Start slow LabelSelect cursor load, then switch workspace before it resolves
    const pickerPromise = mocks.lastLabelGetValues!({ cursor: "lbl-cur-w1" });
    rerender(
      <SWRConfig value={{ provider: () => swrCache, dedupingInterval: 0 }}>
        <WorkspaceWikiView workspaceSlug="other-team" />
      </SWRConfig>
    );
    expect(await screen.findByText("Label lbl-w2")).toBeTruthy();

    await act(async () => {
      resolveSlowLabel({ results: [makeLabelItem("lbl-stale-w1")], next_cursor: "lbl-stale-cur" });
    });
    const pickerResult = await pickerPromise;
    expect(pickerResult).toEqual({ results: [], next_page_results: false });
    expect(screen.queryByText("Label lbl-stale-w1")).toBeNull();
  });
});
