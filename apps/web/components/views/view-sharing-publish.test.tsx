/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useRef } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { runInAction } from "mobx";
import type { IProjectView, IProjectViewMember, IProjectViewPublishStatus } from "@plane/types";
import { EUserProjectRoles, EViewAccess } from "@plane/types";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ProjectViewStore } from "@/store/project-view.store";
import { ViewAccessSharingModal } from "./access-sharing-modal";
import { ViewPublishModal } from "./publish";
import { ViewQuickActions } from "./quick-actions";

const state = vi.hoisted(() => ({
  currentUserId: "user-owner",
  isAdmin: false,
  views: {} as Record<string, IProjectView>,
  viewMembers: {} as Record<string, IProjectViewMember[]>,
  publishStatus: {} as Record<string, IProjectViewPublishStatus>,
  projectGuestViewAllFeatures: true,
  updateView: vi.fn(async (_ws: string, _pid: string, _vid: string, data: Partial<IProjectView>) => data),
  fetchViewMembers: vi.fn(async () => [] as IProjectViewMember[]),
  updateViewMembers: vi.fn(async (_ws: string, _pid: string, _vid: string, ids: string[]) =>
    ids.map((id) => ({ member_id: id, role: "viewer" as const }))
  ),
  fetchViewPublishStatus: vi.fn(async () => ({ published: false, anchor: null, published_at: null })),
  publishView: vi.fn(async () => ({
    published: true,
    anchor: "pub-anchor-1",
    published_at: "2026-12-01T12:00:00Z",
  })),
  unpublishView: vi.fn(async () => undefined),
  copyTextToClipboard: vi.fn(async () => true),
  toast: vi.fn(),
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key, currentLocale: "en" }),
}));

vi.mock("@plane/blocks/toast", () => ({
  setToast: state.toast,
}));

vi.mock("@plane/utils", async () => {
  const actual = await vi.importActual<typeof import("@plane/utils")>("@plane/utils");
  return {
    ...actual,
    copyTextToClipboard: state.copyTextToClipboard,
    copyUrlToClipboard: vi.fn(async () => true),
    getPublishViewLink: (anchor?: string) => (anchor ? `https://space.example.test/views/${anchor}` : undefined),
  };
});

vi.mock("@/hooks/store/user", () => ({
  useUser: () => ({ data: { id: state.currentUserId } }),
  useUserPermissions: () => ({
    allowPermissions: () => state.isAdmin,
  }),
}));

vi.mock("@/hooks/store/use-project", () => ({
  useProject: () => ({
    getProjectById: () => ({
      id: "proj-1",
      guest_view_all_features: state.projectGuestViewAllFeatures,
    }),
  }),
}));

vi.mock("@/hooks/store/use-member", () => {
  const directory: Record<string, { role: EUserProjectRoles; display_name: string }> = {
    "user-owner": { role: EUserProjectRoles.ADMIN, display_name: "Owner User" },
    "user-member-1": { role: EUserProjectRoles.MEMBER, display_name: "Member One" },
    "user-guest-1": { role: EUserProjectRoles.GUEST, display_name: "Guest User" },
  };
  return {
    useMember: () => ({
      project: {
        getProjectMemberIds: () => Object.keys(directory),
        getProjectMemberDetails: (userId: string) => {
          const info = directory[userId];
          if (!info) return null;
          return {
            id: `pm-${userId}`,
            role: info.role,
            member: { id: userId, display_name: info.display_name, email: `${userId}@example.com` },
          };
        },
        fetchProjectMembers: vi.fn(async () => []),
      },
      getUserDetails: (userId: string) => ({
        id: userId,
        display_name: directory[userId]?.display_name ?? userId,
      }),
    }),
  };
});

vi.mock("@/hooks/store/use-project-view", () => ({
  useProjectView: () => ({
    getViewById: (viewId: string) => state.views[viewId],
    getViewMembers: (viewId: string) => state.viewMembers[viewId] ?? [],
    getViewPublishStatus: (viewId: string) => state.publishStatus[viewId],
    updateView: state.updateView,
    fetchViewMembers: state.fetchViewMembers,
    updateViewMembers: state.updateViewMembers,
    fetchViewPublishStatus: state.fetchViewPublishStatus,
    publishView: state.publishView,
    unpublishView: state.unpublishView,
  }),
}));

vi.mock("./delete-view-modal", () => ({
  DeleteProjectViewModal: () => null,
}));

vi.mock("./modal", () => ({
  CreateUpdateProjectViewModal: () => null,
}));

beforeAll(() => {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

const makeView = (overrides: Partial<IProjectView> = {}): IProjectView => ({
  id: "view-1",
  access: EViewAccess.PUBLIC,
  created_at: new Date("2026-12-01T00:00:00Z"),
  updated_at: new Date("2026-12-01T00:00:00Z"),
  is_favorite: false,
  created_by: "user-owner",
  updated_by: "user-owner",
  name: "Sprint Triage",
  description: "",
  rich_filters: {} as any,
  display_filters: {} as any,
  display_properties: {} as any,
  query: {},
  query_data: {},
  project: "proj-1",
  workspace: "ws-1",
  logo_props: undefined,
  is_locked: false,
  anchor: null,
  owned_by: "user-owner",
  capabilities: {
    can_edit: true,
    can_manage_members: true,
    can_delete: true,
  },
  ...overrides,
});

afterEach(() => {
  vi.clearAllMocks();
  state.currentUserId = "user-owner";
  state.isAdmin = false;
  state.views = {};
  state.viewMembers = {};
  state.publishStatus = {};
  state.projectGuestViewAllFeatures = true;
});

describe("ProjectViewStore sharing & publish methods", () => {
  it("calls view members and publish APIs and syncs store state", async () => {
    const store = new ProjectViewStore({
      router: {},
      favorite: {},
    } as any);

    const view = makeView();
    store.viewMap[view.id] = view;

    const getViewMembers = vi.fn().mockResolvedValue({ members: [{ member_id: "user-member-1", role: "viewer" }] });
    const updateViewMembers = vi.fn().mockResolvedValue({ members: [] });
    const getViewPublishStatus = vi.fn().mockResolvedValue({ published: false, anchor: null, published_at: null });
    const publishView = vi
      .fn()
      .mockResolvedValue({ published: true, anchor: "anchor-xyz", published_at: "2026-12-01T12:00:00Z" });
    const unpublishView = vi.fn().mockResolvedValue(undefined);
    const patchView = vi.fn().mockResolvedValue({ ...view, access: EViewAccess.PRIVATE, anchor: null });

    store.viewService = {
      getViewMembers,
      updateViewMembers,
      getViewPublishStatus,
      publishView,
      unpublishView,
      patchView,
    } as any;

    const members = await store.fetchViewMembers("ws", "proj-1", "view-1");
    expect(getViewMembers).toHaveBeenCalledWith("ws", "proj-1", "view-1");
    expect(members).toEqual([{ member_id: "user-member-1", role: "viewer" }]);

    const replaced = await store.updateViewMembers("ws", "proj-1", "view-1", []);
    expect(updateViewMembers).toHaveBeenCalledWith("ws", "proj-1", "view-1", []);
    expect(replaced).toEqual([]);

    const pub = await store.publishView("ws", "proj-1", "view-1");
    expect(publishView).toHaveBeenCalledWith("ws", "proj-1", "view-1");
    expect(pub.anchor).toBe("anchor-xyz");
    expect(store.getViewById("view-1").anchor).toBe("anchor-xyz");

    await store.unpublishView("ws", "proj-1", "view-1");
    expect(unpublishView).toHaveBeenCalledWith("ws", "proj-1", "view-1");
    expect(store.getViewById("view-1").anchor).toBeNull();

    await store.updateView("ws", "proj-1", "view-1", { access: EViewAccess.PRIVATE });
    expect(patchView).toHaveBeenCalledWith("ws", "proj-1", "view-1", { access: EViewAccess.PRIVATE });
    expect(store.getViewById("view-1").access).toBe(EViewAccess.PRIVATE);
  });
});

describe("W15 ViewAccessSharingModal", () => {
  it("allows view owner to toggle access and add/remove read-only members", async () => {
    const publicView = makeView({ access: EViewAccess.PUBLIC });
    state.views[publicView.id] = publicView;

    const firstRender = render(
      <ViewAccessSharingModal isOpen onClose={vi.fn()} workspaceSlug="ws" projectId="proj-1" view={publicView} />
    );

    const privateRadio = screen.getByRole("radio", { name: /view\.access_sharing\.private_title/ });
    fireEvent.click(privateRadio);
    await waitFor(() => {
      expect(state.updateView).toHaveBeenCalledWith("ws", "proj-1", "view-1", { access: EViewAccess.PRIVATE });
    });
    firstRender.unmount();

    const privateView = makeView({ access: EViewAccess.PRIVATE });
    state.views[privateView.id] = privateView;
    state.viewMembers[privateView.id] = [];
    const secondRender = render(
      <ViewAccessSharingModal isOpen onClose={vi.fn()} workspaceSlug="ws" projectId="proj-1" view={privateView} />
    );

    await waitFor(() => {
      expect(state.fetchViewMembers).toHaveBeenCalledWith("ws", "proj-1", "view-1");
    });

    const select = screen.getByLabelText("view.access_sharing.add_member_placeholder");
    fireEvent.change(select, { target: { value: "user-member-1" } });
    fireEvent.click(screen.getByRole("button", { name: "add" }));

    await waitFor(() => {
      expect(state.updateViewMembers).toHaveBeenCalledWith("ws", "proj-1", "view-1", ["user-member-1"]);
    });
    secondRender.unmount();

    runInAction(() => {
      state.viewMembers[privateView.id] = [{ member_id: "user-member-1", role: "viewer" }];
    });
    render(
      <ViewAccessSharingModal isOpen onClose={vi.fn()} workspaceSlug="ws" projectId="proj-1" view={privateView} />
    );

    const row = await screen.findByTestId("authorized-member-user-member-1");
    expect(within(row).getByText("Member One")).toBeTruthy();
    expect(within(row).getByText("view.access_sharing.viewer_role")).toBeTruthy();
    fireEvent.click(within(row).getByRole("button", { name: "view.access_sharing.remove_member" }));

    await waitFor(() => {
      expect(state.updateViewMembers).toHaveBeenCalledWith("ws", "proj-1", "view-1", []);
    });
  });

  it("shows read-only access state without mutating controls when user lacks manage permission", () => {
    const view = makeView({
      access: EViewAccess.PRIVATE,
      owned_by: "someone-else",
      capabilities: { can_edit: false, can_manage_members: false, can_delete: false },
    });
    state.currentUserId = "user-member-1";
    state.views[view.id] = view;

    render(<ViewAccessSharingModal isOpen onClose={vi.fn()} workspaceSlug="ws" projectId="proj-1" view={view} />);

    expect(screen.getByTestId("view-access-readonly")).toBeTruthy();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.queryByTestId("view-authorized-members-section")).toBeNull();
    expect(state.fetchViewMembers).not.toHaveBeenCalled();
  });
});

describe("W16 ViewPublishModal & Admin gating", () => {
  it("hides publish option and blocks modal for non-Admin users", () => {
    state.isAdmin = false;
    const view = makeView();
    state.views[view.id] = view;

    function Host() {
      const ref = useRef<HTMLDivElement | null>(null);
      return (
        <div ref={ref}>
          <ViewQuickActions parentRef={ref} projectId="proj-1" workspaceSlug="ws" view={view} />
        </div>
      );
    }

    render(<Host />);
    fireEvent.click(screen.getByRole("button", { name: "aria_labels.common.more_actions" }));

    expect(screen.getByText("view.access_sharing.menu_label")).toBeTruthy();
    expect(screen.queryByText("view.publish.menu_label")).toBeNull();

    render(<ViewPublishModal isOpen onClose={vi.fn()} workspaceSlug="ws" projectId="proj-1" view={view} />);
    expect(screen.queryByText("view.publish.title")).toBeNull();
  });

  it("lets Project Admin publish, copy link, and unpublish with 404 confirmation", async () => {
    state.isAdmin = true;
    const view = makeView();
    state.views[view.id] = view;
    state.publishStatus[view.id] = { published: false, anchor: null, published_at: null };

    const { rerender } = render(
      <ViewPublishModal isOpen onClose={vi.fn()} workspaceSlug="ws" projectId="proj-1" view={view} />
    );

    await waitFor(() => {
      expect(state.fetchViewPublishStatus).toHaveBeenCalledWith("ws", "proj-1", "view-1");
    });

    fireEvent.click(screen.getByRole("button", { name: "view.publish.publish_action" }));
    await waitFor(() => {
      expect(state.publishView).toHaveBeenCalledWith("ws", "proj-1", "view-1");
    });

    state.publishStatus[view.id] = {
      published: true,
      anchor: "pub-anchor-1",
      published_at: "2026-12-01T12:00:00Z",
    };
    rerender(<ViewPublishModal isOpen onClose={vi.fn()} workspaceSlug="ws" projectId="proj-1" view={view} />);

    expect(screen.getByText("https://space.example.test/views/pub-anchor-1")).toBeTruthy();
    expect(screen.getByTestId("view-published-at")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "view.publish.copy_link" }));
    await waitFor(() => {
      expect(state.copyTextToClipboard).toHaveBeenCalledWith("https://space.example.test/views/pub-anchor-1");
    });

    fireEvent.click(screen.getByRole("button", { name: "view.publish.unpublish_action" }));
    const confirmBox = screen.getByTestId("view-unpublish-confirm-box");
    expect(within(confirmBox).getByText("view.publish.unpublish_confirm_description")).toBeTruthy();

    fireEvent.click(within(confirmBox).getByRole("button", { name: "view.publish.unpublish_confirm_action" }));
    await waitFor(() => {
      expect(state.unpublishView).toHaveBeenCalledWith("ws", "proj-1", "view-1");
    });
  });

  it("shows explicit error alert on 409 snapshot_too_large during publish", async () => {
    state.isAdmin = true;
    state.publishView.mockRejectedValueOnce({ code: "snapshot_too_large" });
    const view = makeView();
    state.views[view.id] = view;
    state.publishStatus[view.id] = { published: false, anchor: null, published_at: null };

    render(<ViewPublishModal isOpen onClose={vi.fn()} workspaceSlug="ws" projectId="proj-1" view={view} />);

    fireEvent.click(screen.getByRole("button", { name: "view.publish.publish_action" }));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("view.publish.snapshot_too_large_error");
    });
  });

  it("shows error toast instead of success toast when ViewPublishModal clipboard copy returns false", async () => {
    state.isAdmin = true;
    state.copyTextToClipboard.mockResolvedValueOnce(false);
    const view = makeView({ anchor: "pub-anchor-fail" });
    state.views[view.id] = view;
    state.publishStatus[view.id] = {
      published: true,
      anchor: "pub-anchor-fail",
      published_at: "2026-12-01T12:00:00Z",
    };

    render(<ViewPublishModal isOpen onClose={vi.fn()} workspaceSlug="ws" projectId="proj-1" view={view} />);

    fireEvent.click(screen.getByRole("button", { name: "view.publish.copy_link" }));
    await waitFor(() => {
      expect(state.toast).toHaveBeenCalledWith({
        type: "error",
        title: "common.clipboard_copy_failed",
      });
    });
    expect(state.toast).not.toHaveBeenCalledWith(expect.objectContaining({ type: "success" }));
  });
});
