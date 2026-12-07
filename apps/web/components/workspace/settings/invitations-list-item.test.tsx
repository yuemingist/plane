/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceInvitationsListItem } from "./invitations-list-item";

const mocks = vi.hoisted(() => ({
  setToast: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ workspaceSlug: "team" }),
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@plane/blocks/toast", () => ({
  setToast: mocks.setToast,
}));

vi.mock("@plane/blocks/select", () => ({
  SelectDropdownPlacementContext: {
    Provider: ({ children }: { children?: ReactNode }) => <>{children}</>,
  },
  Select: Object.assign(({ children }: { children?: ReactNode }) => <div>{children}</div>, {
    Trigger: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  }),
}));

vi.mock("@makeplane/propel/components/menu", () => ({
  Menu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  MenuTrigger: ({ render: trigger }: { render: ReactNode }) => <>{trigger}</>,
  MenuContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  MenuItem: ({ label, onClick }: { label: string; onClick?: () => void }) => (
    <button type="button" onClick={onClick}>
      {label}
    </button>
  ),
}));

vi.mock("@/components/workspace/confirm-workspace-member-remove", () => ({
  ConfirmWorkspaceMemberRemove: () => null,
}));

vi.mock("@/hooks/store/use-member", () => ({
  useMember: () => ({
    workspace: {
      updateMemberInvitation: vi.fn(),
      deleteMemberInvitation: vi.fn(),
      getWorkspaceInvitationDetails: () => ({
        id: "inv-1",
        email: "invitee@example.com",
        role: 15,
        invite_link: "/invitations/token-123",
      }),
    },
  }),
}));

vi.mock("@/hooks/store/user", () => ({
  useUserPermissions: () => ({
    allowPermissions: () => true,
    workspaceInfoBySlug: () => ({ role: 20 }),
  }),
}));

describe("WorkspaceInvitationsListItem clipboard handling under HTTP non-secure context", () => {
  beforeEach(() => {
    mocks.setToast.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("emits error toast instead of success toast when copying invite link fails on both Clipboard API and execCommand", async () => {
    Object.defineProperty(document, "execCommand", { value: vi.fn(() => false), configurable: true });
    vi.stubGlobal("navigator", {
      clipboard: {
        writeText: vi.fn(async () => {
          throw new DOMException("NotAllowedError");
        }),
      },
    });

    render(<WorkspaceInvitationsListItem invitationId="inv-1" />);

    fireEvent.click(screen.getByRole("button", { name: "common.actions.copy_link" }));

    await waitFor(() => {
      expect(mocks.setToast).toHaveBeenCalledWith({
        type: "error",
        title: "common.clipboard_copy_failed",
      });
    });
    expect(mocks.setToast).not.toHaveBeenCalledWith(expect.objectContaining({ type: "success" }));
  });
});
