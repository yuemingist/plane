/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useCreateIssueToastActions } from "../../create-issue-toast-action-items";
import { IssueLinkItem } from "./link-item";

const mocks = vi.hoisted(() => ({
  setToast: vi.fn(),
  getLinkById: vi.fn(),
  getIssueById: vi.fn(),
  getProjectIdentifierById: vi.fn(),
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@plane/blocks/toast", () => ({
  setToast: mocks.setToast,
}));

vi.mock("@makeplane/propel/components/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => <>{children}</>,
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

vi.mock("@/hooks/store/use-issue-detail", () => ({
  useIssueDetail: () => ({
    toggleIssueLinkModal: vi.fn(),
    setIssueLinkData: vi.fn(),
    link: { getLinkById: mocks.getLinkById },
    issue: { getIssueById: mocks.getIssueById },
  }),
}));

vi.mock("@/hooks/store/use-project", () => ({
  useProject: () => ({
    getProjectIdentifierById: mocks.getProjectIdentifierById,
  }),
}));

vi.mock("@/hooks/use-platform-os", () => ({
  usePlatformOS: () => ({ isMobile: false }),
}));

function ToastActionHarness() {
  const buildActions = useCreateIssueToastActions();
  const actions = buildActions({ workspaceSlug: "team", issueId: "issue-1" });
  return (
    <div>
      {actions.map((action) =>
        action.onClick ? (
          <button key={action.label} type="button" onClick={action.onClick}>
            {action.label}
          </button>
        ) : null
      )}
    </div>
  );
}

describe("Issue link & toast clipboard compatibility under HTTP non-secure context", () => {
  let unhandledRejections: unknown[] = [];
  const onUnhandledRejection = (reason: unknown) => {
    unhandledRejections.push(reason);
  };

  beforeEach(() => {
    unhandledRejections = [];
    process.on("unhandledRejection", onUnhandledRejection);
    mocks.setToast.mockClear();
    mocks.getLinkById.mockReturnValue({
      id: "link-1",
      url: "http://192.168.1.10/docs",
      title: "HTTP Docs",
      created_at: new Date().toISOString(),
      metadata: {},
    });
    mocks.getIssueById.mockReturnValue({
      id: "issue-1",
      project_id: "proj-1",
      sequence_id: 42,
    });
    mocks.getProjectIdentifierById.mockReturnValue("ENG");
  });

  afterEach(() => {
    process.off("unhandledRejection", onUnhandledRejection);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("shows error toast instead of false success when IssueLinkItem copy fails on both Clipboard API and execCommand", async () => {
    Object.defineProperty(document, "execCommand", { value: vi.fn(() => false), configurable: true });
    vi.stubGlobal("navigator", {
      clipboard: {
        writeText: vi.fn(async () => {
          throw new DOMException("NotAllowedError");
        }),
      },
    });

    render(
      <IssueLinkItem
        linkId="link-1"
        linkOperations={{ create: vi.fn(), update: vi.fn(), remove: vi.fn() }}
        isNotAllowed={false}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "common.actions.copy_link" }));

    await waitFor(() => {
      expect(mocks.setToast).toHaveBeenCalledWith({
        type: "error",
        title: "common.clipboard_copy_failed",
      });
    });
    expect(mocks.setToast).not.toHaveBeenCalledWith(expect.objectContaining({ type: "success" }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(unhandledRejections).toEqual([]);
  });

  it("shows success toast when IssueLinkItem falls back to execCommand('copy') in non-secure context", async () => {
    const execCommand = vi.fn(() => true);
    Object.defineProperty(document, "execCommand", { value: execCommand, configurable: true });
    vi.stubGlobal("navigator", {});

    render(
      <IssueLinkItem
        linkId="link-1"
        linkOperations={{ create: vi.fn(), update: vi.fn(), remove: vi.fn() }}
        isNotAllowed={false}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "common.actions.copy_link" }));

    await waitFor(() => {
      expect(mocks.setToast).toHaveBeenCalledWith({
        type: "success",
        title: "common.link_copied",
        message: "common.link_copied_to_clipboard",
      });
    });
    expect(execCommand).toHaveBeenCalledWith("copy");
  });

  it("triggers zero unhandled rejections in create-issue toast actions under double clipboard failure", async () => {
    Object.defineProperty(document, "execCommand", { value: vi.fn(() => false), configurable: true });
    vi.stubGlobal("navigator", {
      clipboard: {
        writeText: vi.fn(async () => {
          throw new DOMException("NotAllowedError");
        }),
      },
    });

    render(<ToastActionHarness />);

    fireEvent.click(screen.getByRole("button", { name: "common.actions.copy_link" }));
    fireEvent.click(screen.getByRole("button", { name: "ENG-42" }));

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(unhandledRejections).toEqual([]);
  });
});
