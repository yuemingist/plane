/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { forwardRef, useImperativeHandle } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TDescriptionVersion } from "@plane/types";
import { EPageStoreType } from "@/hooks/store";
import type { TPageInstance } from "@/store/pages/base-page";
import { DescriptionVersionsModal } from "@/components/core/description-versions/modal";
import { PageOptionsDropdown } from "./options-dropdown";

const mocks = vi.hoisted(() => ({
  setToast: vi.fn(),
  copyMarkdownToClipboard: vi.fn(() => true),
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@plane/blocks/toast", () => ({
  setToast: mocks.setToast,
}));

vi.mock("@plane/blocks/skeleton", () => ({
  Loader: Object.assign(({ children }: { children?: ReactNode }) => <div>{children}</div>, {
    Item: () => <div />,
  }),
}));

vi.mock("@makeplane/propel/components/dialog", () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) => (open ? <div>{children}</div> : null),
  DialogContent: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DialogToolbar: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DialogMain: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DialogBody: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children?: ReactNode }) => <h2>{children}</h2>,
  DialogActions: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  DialogInfo: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

vi.mock("@makeplane/propel/components/tooltip", () => ({
  Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
}));

vi.mock("@/hooks/use-app-router", () => ({
  useAppRouter: () => ({ push: vi.fn() }),
}));

vi.mock("@/hooks/use-page-filters", () => ({
  usePageFilters: () => ({
    isFullWidth: false,
    handleFullWidth: vi.fn(),
    isStickyToolbarEnabled: false,
    handleStickyToolbar: vi.fn(),
  }),
}));

vi.mock("@/hooks/use-query-params", () => ({
  useQueryParams: () => ({ updateQueryParams: vi.fn(() => "/page") }),
}));

vi.mock("@/hooks/store/use-member", () => ({
  useMember: () => ({ getUserDetails: () => ({ display_name: "Alice", avatar_url: "" }) }),
}));

vi.mock("@/hooks/store/use-workspace", () => ({
  useWorkspace: () => ({ getWorkspaceBySlug: () => ({ id: "ws-1" }) }),
}));

vi.mock("@/components/editor/rich-text", () => ({
  RichTextEditor: forwardRef(function MockRichTextEditor(_props, ref) {
    useImperativeHandle(ref, () => ({
      copyMarkdownToClipboard: mocks.copyMarkdownToClipboard,
    }));
    return <div data-testid="mock-rich-text-editor" />;
  }),
}));

vi.mock("../../dropdowns", () => ({
  PageActions: ({ extraOptions }: { extraOptions?: Array<{ key: string; title?: string; action: () => void }> }) => (
    <div>
      {extraOptions?.map((opt) => (
        <button key={opt.key} type="button" onClick={opt.action}>
          {opt.title ?? opt.key}
        </button>
      ))}
    </div>
  ),
}));

vi.mock("../../modals/export-page-modal", () => ({
  ExportPageModal: () => null,
}));

describe("Markdown copy clipboard feedback", () => {
  beforeEach(() => {
    mocks.setToast.mockClear();
    mocks.copyMarkdownToClipboard.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("PageOptionsDropdown emits error toast instead of success toast when copyMarkdownToClipboard returns false", () => {
    mocks.copyMarkdownToClipboard.mockReturnValueOnce(false).mockReturnValueOnce(true);
    const page = {
      id: "page-1",
      name: "Test Page",
      isContentEditable: true,
      capabilities: { can_export: true },
      editor: {
        editorRef: { copyMarkdownToClipboard: mocks.copyMarkdownToClipboard },
      },
    } as unknown as TPageInstance;

    render(<PageOptionsDropdown page={page} storeType={EPageStoreType.PROJECT} />);

    fireEvent.click(screen.getByRole("button", { name: "Copy markdown" }));
    expect(mocks.setToast).toHaveBeenCalledWith({
      type: "error",
      title: "common.clipboard_copy_failed",
    });
    expect(mocks.setToast).not.toHaveBeenCalledWith(expect.objectContaining({ type: "success" }));

    mocks.setToast.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Copy markdown" }));
    expect(mocks.setToast).toHaveBeenCalledWith({
      type: "success",
      title: "Success!",
      message: "Markdown copied to clipboard.",
    });
    expect(mocks.setToast).not.toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
  });

  it("DescriptionVersionsModal emits error toast instead of success toast when copyMarkdownToClipboard returns false", () => {
    mocks.copyMarkdownToClipboard.mockReturnValueOnce(false).mockReturnValueOnce(true);
    render(
      <DescriptionVersionsModal
        activeVersionDescription="<p>v1</p>"
        activeVersionDetails={{ id: "ver-1", last_saved_at: new Date().toISOString() } as TDescriptionVersion}
        handleClose={vi.fn()}
        handleNavigation={vi.fn()}
        handleRestore={vi.fn()}
        isNextDisabled
        isOpen
        isPrevDisabled
        isRestoreDisabled={false}
        projectId="proj-1"
        workspaceSlug="team"
      />
    );

    const copyBtn = screen.getByRole("button", { name: "common.actions.copy_markdown" });
    fireEvent.click(copyBtn);
    expect(mocks.setToast).toHaveBeenCalledWith({
      type: "error",
      title: "common.clipboard_copy_failed",
    });
    expect(mocks.setToast).not.toHaveBeenCalledWith(expect.objectContaining({ type: "success" }));

    mocks.setToast.mockClear();
    fireEvent.click(copyBtn);
    expect(mocks.setToast).toHaveBeenCalledWith({
      type: "success",
      title: "toast.success",
      message: "Markdown copied to clipboard.",
    });
    expect(mocks.setToast).not.toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
  });
});
