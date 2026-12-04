/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TPageVersion, TWikiPresenceEntry, TWikiVersionDiffResponse } from "@plane/types";
import { EPageAccess } from "@plane/constants";
import { ExportDownloadError } from "@/helpers/export-download.helper";
import { PageOnlinePresence } from "@/components/pages/header/presence-control";
import { PageSubscriptionControl } from "@/components/pages/header/subscription-control";
import { PageNavigationPaneInfoTabSubscribers } from "@/components/pages/navigation-pane/tab-panels/info/subscribers-info";
import { PageVersionsMainContent } from "@/components/pages/version/main-content";
import { NotificationItem } from "@/components/workspace-notifications/sidebar/notification-card/item";
import { WikiExportModal } from "@/components/wiki/wiki-export-modal";
import { EPageStoreType } from "@/hooks/store";
import { workspaceWikiService } from "@/services/wiki/workspace-wiki.service";
import type { TPageInstance } from "@/store/pages/base-page";

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  push: vi.fn(),
  params: { workspaceSlug: "team", projectId: "proj-1" } as Record<string, string>,
  searchParams: new URLSearchParams(),
  markNotificationAsRead: vi.fn().mockResolvedValue(undefined),
  setCurrentSelectedNotificationId: vi.fn(),
  notification: {
    id: "notif-1",
    entity_name: "page",
    entity_identifier: "page-1",
    title: "Architecture RFC",
    data: {
      kind: "page.edited",
      count: 3,
      latest_at: "2026-12-03T04:00:00Z",
      page: { id: "page-1", name: "Architecture RFC" },
    },
    read_at: null,
    archived_at: null,
    snoozed_till: null,
    workspace: "ws-1",
    project: "proj-1",
    created_at: "2026-12-03T03:00:00Z",
    triggered_by_details: {
      id: "u1",
      display_name: "Alice",
      first_name: "Alice",
      avatar_url: "",
    },
  } as Record<string, unknown>,
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key, currentLocale: "en" }),
}));

vi.mock("@plane/blocks/toast", () => ({
  setToast: (args: unknown) => mocks.toast(args),
}));

vi.mock("next/navigation", () => ({
  useParams: () => mocks.params,
  usePathname: () => "/team/wiki/page-1",
  useRouter: () => ({ push: mocks.push }),
  useSearchParams: () => mocks.searchParams,
}));

vi.mock("@/hooks/use-app-router", () => ({
  useAppRouter: () => ({ push: mocks.push }),
}));

vi.mock("@/hooks/store/use-workspace", () => ({
  useWorkspace: () => ({
    getWorkspaceBySlug: (slug: string) => (slug === "team" ? { id: "ws-1", slug: "team" } : undefined),
  }),
}));

vi.mock("@/hooks/store/notifications", () => ({
  useWorkspaceNotifications: () => ({
    currentSelectedNotificationId: undefined,
    setCurrentSelectedNotificationId: mocks.setCurrentSelectedNotificationId,
  }),
}));

vi.mock("@/hooks/store/notifications/use-notification", () => ({
  useNotification: () => ({
    asJson: mocks.notification,
    markNotificationAsRead: mocks.markNotificationAsRead,
  }),
}));

vi.mock("@/hooks/store/use-issue-detail", () => ({
  useIssueDetail: () => ({
    getIsIssuePeeked: () => false,
    setPeekIssue: vi.fn(),
  }),
}));

vi.mock("@/components/workspace-notifications/sidebar/notification-card/options", () => ({
  NotificationOption: () => null,
}));

const renderWithSWR = (ui: React.ReactNode) =>
  render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>);

const createMockPageInstance = (overrides: Partial<TPageInstance> = {}): TPageInstance =>
  ({
    id: "page-1",
    name: "Architecture RFC",
    access: EPageAccess.PUBLIC,
    archived_at: undefined,
    canCurrentUserAccessPage: true,
    canCurrentUserChangeAccess: true,
    isContentEditable: true,
    capabilities: {
      can_read: true,
      can_edit: true,
      can_comment: true,
      can_share: true,
      can_subscribe: true,
      can_export: true,
    },
    editor: {
      editorRef: null,
      assetsList: [],
      onlinePresence: [],
      setEditorRef: vi.fn(),
      updateAssetsList: vi.fn(),
      setOnlinePresence: vi.fn(),
    },
    ...overrides,
  }) as unknown as TPageInstance;

describe("Wave 2 C02/C05/C03 features", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    mocks.toast.mockReset();
    mocks.push.mockReset();
    mocks.searchParams = new URLSearchParams();
  });

  it("deduplicates PageOnlinePresence avatars by user.id and marks viewer sessions", () => {
    const presence: TWikiPresenceEntry[] = [
      {
        v: 1,
        client_id: 1,
        clock: 2,
        mode: "viewer",
        user: { id: "u1", name: "Alice", avatar_url: null, color: "#2563EB" },
        cursor: null,
      },
      {
        v: 1,
        client_id: 2,
        clock: 4,
        mode: "editor",
        user: { id: "u1", name: "Alice", avatar_url: null, color: "#2563EB" },
        cursor: null,
      },
      {
        v: 1,
        client_id: 3,
        clock: 1,
        mode: "viewer",
        user: { id: "u2", name: "Bob", avatar_url: null, color: "#16A34A" },
        cursor: null,
      },
    ];

    const page = createMockPageInstance({
      editor: {
        editorRef: null,
        assetsList: [],
        onlinePresence: presence,
        setEditorRef: vi.fn(),
        updateAssetsList: vi.fn(),
        setOnlinePresence: vi.fn(),
      },
    });

    const { container } = render(<PageOnlinePresence page={page} />);
    const renderedUsers = container.querySelectorAll("[data-presence-user-id]");
    expect(renderedUsers).toHaveLength(2);
    expect(container.querySelector('[data-presence-user-id="u1"]')?.getAttribute("data-presence-mode")).toBe("editor");
    expect(container.querySelector('[data-presence-user-id="u2"]')?.getAttribute("data-presence-mode")).toBe("viewer");
  });

  it("renders Version Diff highlights, contributors, truncated/block_only banners, and falls back on 413", async () => {
    mocks.searchParams = new URLSearchParams("version=ver-1&diffHead=current");
    const baseVersion: TPageVersion = {
      id: "ver-1",
      created_at: "2026-12-01T10:00:00Z",
      created_by: "u1",
      deleted_at: null,
      description_html: "<p>Legacy paragraph</p>",
      last_saved_at: "2026-12-01T10:00:00Z",
      owned_by: "u1",
      page: "page-1",
      updated_at: "2026-12-01T10:00:00Z",
      updated_by: "u1",
      workspace: "ws-1",
      attribution_state: "legacy_unknown",
    };

    const diffPayload: TWikiVersionDiffResponse = {
      base: {
        id: "ver-1",
        revision: "rev-1",
        title: null,
        description_json: {},
        description_html: "",
        saved_at: "2026-12-01T10:00:00Z",
        saved_by: null,
        updated_by: null,
        contributors: [],
        attribution_state: "legacy_unknown",
      },
      head: {
        id: null,
        revision: "rev-99",
        title: "Architecture RFC v2",
        description_json: {},
        description_html: "",
        saved_at: "2026-12-03T02:00:00Z",
        saved_by: { id: "u1", name: "Alice", avatar_url: null },
        updated_by: { id: "u2", name: "Bob", avatar_url: null },
        contributors: [
          { id: "u1", name: "Alice", avatar_url: null },
          { id: "u2", name: "Bob", avatar_url: null },
        ],
        attribution_state: "recorded",
      },
      mode: "structured",
      truncated: true,
      changes: [
        {
          op: "update",
          block_id: "blk-1",
          segments: [
            { op: "keep", text: "Hello " },
            { op: "delete", text: "old" },
            { op: "insert", text: "new" },
          ],
          contributors: [
            { id: "u1", name: "Alice", avatar_url: null },
            { id: "u2", name: "Bob", avatar_url: null },
          ],
          attribution_state: "recorded",
        },
      ],
    };

    vi.spyOn(workspaceWikiService, "listPageVersions").mockResolvedValue({
      results: [baseVersion],
      next_cursor: null,
    });
    const diffSpy = vi.spyOn(workspaceWikiService, "fetchVersionDiff").mockResolvedValue(diffPayload);

    renderWithSWR(
      <PageVersionsMainContent
        activeVersion="ver-1"
        editorComponent={({ versionDetails }) => <div data-testid="single-preview">{versionDetails?.id}</div>}
        fetchVersionDetails={async () => baseVersion}
        handleClose={vi.fn()}
        handleRestore={vi.fn()}
        pageId="page-1"
        restoreEnabled
        storeType={EPageStoreType.PROJECT}
        workspaceSlug="team"
      />
    );

    expect(await screen.findByText("wiki_versions.truncated_notice")).toBeTruthy();
    expect(screen.getByText("wiki_versions.untitled_legacy")).toBeTruthy();
    expect(screen.getAllByText("wiki_versions.multiple_contributors").length).toBeGreaterThan(0);
    expect(screen.getByText("old").tagName.toLowerCase()).toBe("del");
    expect(screen.getByText("new").tagName.toLowerCase()).toBe("ins");

    // Verify 413 version_diff_too_large gracefully falls back to single version preview
    diffSpy.mockRejectedValue({
      response: { status: 413, data: { code: "version_diff_too_large" } },
    });

    renderWithSWR(
      <PageVersionsMainContent
        activeVersion="ver-1"
        editorComponent={({ versionDetails }) => <div data-testid="fallback-single-preview">{versionDetails?.id}</div>}
        fetchVersionDetails={async () => baseVersion}
        handleClose={vi.fn()}
        handleRestore={vi.fn()}
        pageId="page-1"
        restoreEnabled={false}
        storeType={EPageStoreType.PROJECT}
        workspaceSlug="team"
      />
    );

    expect(await screen.findByText("wiki_versions.diff_too_large_fallback")).toBeTruthy();
    expect(await screen.findByTestId("fallback-single-preview")).toBeTruthy();
  });

  it("supports C05 opt-in subscription, archived unsubscribe, and manager subscriber removal", async () => {
    vi.spyOn(workspaceWikiService, "getPageSubscription").mockResolvedValue({ subscribed: true });
    const unsubSpy = vi.spyOn(workspaceWikiService, "unsubscribeFromPage").mockResolvedValue({ subscribed: false });
    vi.spyOn(workspaceWikiService, "listPageSubscribers").mockResolvedValue({
      results: [{ id: "u2", name: "Bob", avatar_url: null }],
      next_cursor: null,
    });
    const removeSpy = vi.spyOn(workspaceWikiService, "removePageSubscriber").mockResolvedValue();

    const archivedPage = createMockPageInstance({ archived_at: "2026-12-01T00:00:00Z" });

    renderWithSWR(<PageSubscriptionControl page={archivedPage} />);
    const subButton = await screen.findByRole("button", { name: "wiki_notifications.subscribed_button" });
    fireEvent.click(subButton);
    await waitFor(() => expect(unsubSpy).toHaveBeenCalledWith("team", "page-1"));

    renderWithSWR(<PageNavigationPaneInfoTabSubscribers page={archivedPage} />);
    expect(await screen.findByText("Bob")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("wiki_notifications.remove_subscriber"));
    await waitFor(() => expect(removeSpy).toHaveBeenCalledWith("team", "page-1", "u2"));
  });

  it("renders C05 page notification card with aggregate count and handles 404 access revocation on click", async () => {
    const detailSpy = vi
      .spyOn(workspaceWikiService, "fetchPageDetail")
      .mockRejectedValue({ response: { status: 404, data: { code: "not_found" } } });

    renderWithSWR(<NotificationItem workspaceSlug="team" notificationId="notif-1" />);

    expect(screen.getByText("wiki_notifications.kinds.edited")).toBeTruthy();
    expect(screen.getByText("wiki_notifications.aggregate_count")).toBeTruthy();
    expect(screen.getByText("Architecture RFC")).toBeTruthy();

    fireEvent.click(screen.getByText("Architecture RFC"));
    await waitFor(() => expect(detailSpy).toHaveBeenCalledWith("team", "page-1"));
    expect(mocks.push).not.toHaveBeenCalled();
    expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
  });

  it("submits C03 async export with Idempotency-Key and default no_assets=true, polls, downloads, and shows 410 expired error", async () => {
    const createSpy = vi
      .spyOn(workspaceWikiService, "createExport")
      .mockResolvedValue({ id: "exp-1", status: "queued", format: "markdown", expires_at: null });
    const statusSpy = vi
      .spyOn(workspaceWikiService, "getExportStatus")
      .mockResolvedValue({ id: "exp-1", status: "completed", format: "markdown", expires_at: null });
    const downloadSpy = vi.spyOn(workspaceWikiService, "downloadExport").mockResolvedValue();

    renderWithSWR(<WikiExportModal isOpen onClose={vi.fn()} workspaceSlug="team" pageIds={["page-1", "page-2"]} />);

    const noAssetsCheckbox = screen.getByLabelText("wiki_export.no_assets_label") as HTMLInputElement;
    expect(noAssetsCheckbox.checked).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "wiki_export.start_export" }));

    await waitFor(() =>
      expect(createSpy).toHaveBeenCalledWith(
        "team",
        {
          page_ids: ["page-1", "page-2"],
          include_children: false,
          format: "markdown",
          no_assets: true,
        },
        expect.any(String)
      )
    );
    await waitFor(() => expect(statusSpy).toHaveBeenCalledWith("team", "exp-1"));
    await waitFor(() => expect(downloadSpy).toHaveBeenCalledWith("team", "exp-1", "wiki-export.zip"));

    // Verify 410 Expired Download error surfaces clean message
    downloadSpy.mockRejectedValue(new ExportDownloadError("Expired", 410));
    const onClose2 = vi.fn();
    renderWithSWR(<WikiExportModal isOpen onClose={onClose2} workspaceSlug="team" pageIds={["page-1"]} />);
    const startButtons = screen.getAllByRole("button", { name: "wiki_export.start_export" });
    fireEvent.click(startButtons[startButtons.length - 1]);

    expect(await screen.findByText("wiki_export.errors.expired")).toBeTruthy();
    expect(onClose2).not.toHaveBeenCalled();
  });
});
