/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { renderHook, act } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TIssue } from "@plane/types";
import { BRANCH_NAME_MAX_LENGTH, buildWorkItemBranchName } from "./branch-name.utils";
import { useWorkItemDetailMenuItems } from "./helper";

const mocks = vi.hoisted(() => ({
  copyTextToClipboard: vi.fn(async () => true),
  setToast: vi.fn(),
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key, currentLocale: "en" }),
}));

vi.mock("@plane/blocks/toast", () => ({
  setToast: (args: unknown) => mocks.setToast(args),
}));

vi.mock("@plane/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@plane/utils")>()),
  copyTextToClipboard: mocks.copyTextToClipboard,
}));

afterEach(() => {
  mocks.copyTextToClipboard.mockClear();
  mocks.setToast.mockClear();
});

describe("buildWorkItemBranchName", () => {
  it("normalizes case, spaces, and special characters cleanly", () => {
    expect(buildWorkItemBranchName(42, "Fix Login Redirect")).toBe("42-fix-login-redirect");
    expect(buildWorkItemBranchName(42, "feat/API: v2 @user #123!")).toBe("42-feat-api-v2-user-123");
    expect(buildWorkItemBranchName(7, "  Multi   Space   Title  ")).toBe("7-multi-space-title");
  });

  it("handles Chinese-only and mixed Chinese/ASCII titles safely", () => {
    expect(buildWorkItemBranchName(42, "修复登录状态异常")).toBe("42");
    expect(buildWorkItemBranchName(42, "修复 OAuth2 登录态！")).toBe("42-oauth2");
  });

  it("truncates to at most 60 characters without trailing hyphens", () => {
    const branch = buildWorkItemBranchName(
      108,
      "implement super long branch slug name exceeding sixty characters boundary easily"
    );
    expect(branch.length).toBeLessThanOrEqual(BRANCH_NAME_MAX_LENGTH);
    expect(branch.startsWith("108-implement-")).toBe(true);
    expect(branch.endsWith("-")).toBe(false);
  });
});

describe("useWorkItemDetailMenuItems copy branch name action", () => {
  it("exposes copy-branch-name menu item, writes clipboard, and emits success toast", async () => {
    const issue = {
      id: "issue-1",
      project_id: "proj-1",
      sequence_id: 42,
      name: "Fix OAuth callback #9",
    } as TIssue;

    const { result } = renderHook(() =>
      useWorkItemDetailMenuItems({
        issue,
        workspaceSlug: "team",
        projectIdentifier: "ENG",
        isEditingAllowed: false,
        isDeletingAllowed: false,
        setIssueToEdit: vi.fn(),
        setCreateUpdateIssueModal: vi.fn(),
        setDeleteIssueModal: vi.fn(),
      })
    );

    const copyBranchItem = result.current.find((item) => item.key === "copy-branch-name");
    expect(copyBranchItem).toBeTruthy();
    expect(copyBranchItem?.title).toBe("common.actions.copy_branch_name");
    expect(copyBranchItem?.shouldRender).toBe(true);

    await act(async () => {
      await copyBranchItem?.action();
    });

    expect(mocks.copyTextToClipboard).toHaveBeenCalledWith("42-fix-oauth-callback-9");
    expect(mocks.setToast).toHaveBeenCalledWith({
      type: "success",
      title: "common.copied",
      message: "common.branch_name_copied_to_clipboard",
    });
  });

  it("emits error toast instead of success toast when copyTextToClipboard returns false", async () => {
    mocks.copyTextToClipboard.mockResolvedValueOnce(false);
    const issue = {
      id: "issue-2",
      project_id: "proj-1",
      sequence_id: 43,
      name: "Fallback fail check",
    } as TIssue;

    const { result } = renderHook(() =>
      useWorkItemDetailMenuItems({
        issue,
        workspaceSlug: "team",
        projectIdentifier: "ENG",
        isEditingAllowed: false,
        isDeletingAllowed: false,
        setIssueToEdit: vi.fn(),
        setCreateUpdateIssueModal: vi.fn(),
        setDeleteIssueModal: vi.fn(),
      })
    );

    const copyBranchItem = result.current.find((item) => item.key === "copy-branch-name");
    await act(async () => {
      await copyBranchItem?.action();
    });

    expect(mocks.setToast).toHaveBeenCalledWith({
      type: "error",
      title: "error",
      message: "common.clipboard_copy_failed",
    });
    expect(mocks.setToast).not.toHaveBeenCalledWith(expect.objectContaining({ type: "success" }));
  });
});
