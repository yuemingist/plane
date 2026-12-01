/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TIssue } from "@plane/types";
import { computeShiftSelectionRange, type TSelectionHelper } from "@/hooks/use-multiple-select";
import { useProjectIssueMenuItems } from "../issue-layouts/quick-action-dropdowns/helper";
import {
  buildBulkCopyPayload,
  buildBulkEditPayload,
  buildTransferIssuesPayload,
  formatBulkEditFailureDetails,
} from "./bulk-edit.utils";

const bulkEditIssuesMock = vi.fn();
const bulkCopyIssuesMock = vi.fn();
const transferIssuesMock = vi.fn();
const setToastMock = vi.fn();
const clearSelectionMock = vi.fn();
const selectAllCurrentPageMock = vi.fn();
let mockAllowPermissions = true;

vi.mock("react-router", () => ({
  useParams: () => ({ workspaceSlug: "demo-ws", projectId: "proj-1" }),
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => {
      if (key === "bulk_operations.toolbar.selected_count") return `已选 ${params?.count} 项`;
      if (key === "bulk_operations.toolbar.select_all_page") return `全选当前页 (${params?.count})`;
      if (key === "bulk_operations.toolbar.success") return `成功更新 ${params?.count} 项`;
      if (key === "bulk_operations.toolbar.partial_failure")
        return `成功 ${params?.updated} 项，失败 ${params?.failed} 项：${params?.details}`;
      if (key === "bulk_operations.toolbar.all_failed") return `更新失败 ${params?.failed} 项：${params?.details}`;
      if (key === "bulk_operations.toolbar.reasons.forbidden") return "无权修改该工作项";
      if (key === "bulk_operations.toolbar.reasons.not_found") return "工作项不存在或已删除";
      return key;
    },
  }),
}));

vi.mock("@plane/blocks/toast", () => ({
  setToast: (...args: unknown[]) => setToastMock(...args),
}));

vi.mock("@/hooks/store/use-multiple-select-store", () => ({
  useMultipleSelectStore: () => ({
    isSelectionActive: true,
    selectedEntityIds: ["issue-1", "issue-2"],
  }),
}));

vi.mock("@/hooks/use-issue-layout-store", () => ({
  useIssueStoreType: () => "PROJECT",
}));

vi.mock("@/hooks/store/use-issues", () => ({
  useIssues: () => ({
    issues: {
      bulkEditIssues: bulkEditIssuesMock,
      bulkCopyIssues: bulkCopyIssuesMock,
      transferIssues: transferIssuesMock,
    },
    issueMap: {
      "issue-1": { id: "issue-1", name: "任务一", sequence_id: 1, project_id: "proj-1" },
      "issue-2": { id: "issue-2", name: "任务二", sequence_id: 2, project_id: "proj-1" },
    },
  }),
}));

vi.mock("@/hooks/store/use-project-state", () => ({
  useProjectState: () => ({
    getProjectStates: () => [{ id: "state-done", name: "Done", group: "completed", color: "#22c55e" }],
  }),
}));

vi.mock("@/hooks/store/use-member", () => ({
  useMember: () => ({
    project: { getProjectMemberIds: () => ["user-1"] },
    getUserDetails: () => ({ id: "user-1", display_name: "Alice" }),
  }),
}));

vi.mock("@/hooks/store/use-label", () => ({
  useLabel: () => ({
    getProjectLabels: () => [{ id: "label-1", name: "Bug", color: "#ef4444" }],
  }),
}));

vi.mock("@/hooks/store/use-project", () => ({
  useProject: () => ({
    workspaceProjectIds: ["proj-1", "proj-2"],
    getProjectIdentifierById: () => "WEB",
    getPartialProjectById: (id: string) =>
      id === "proj-1"
        ? { id: "proj-1", name: "Web App", identifier: "WEB", member_role: 20 }
        : id === "proj-2"
          ? { id: "proj-2", name: "Mobile App", identifier: "MOB", member_role: 15 }
          : undefined,
  }),
}));

vi.mock("@/hooks/store/user", () => ({
  useUserPermissions: () => ({
    allowPermissions: () => mockAllowPermissions,
  }),
}));

import { IssueBulkOperationsRoot } from "./root";

const createSelectionHelpers = (disabled = false): TSelectionHelper => ({
  handleClearSelection: clearSelectionMock,
  handleSelectAllCurrentPage: selectAllCurrentPageMock,
  handleEntityClick: vi.fn(),
  getIsEntitySelected: () => true,
  getIsEntityActive: () => false,
  handleGroupClick: vi.fn(),
  isGroupSelected: () => "partial",
  isSelectionDisabled: disabled,
  totalEntitiesCount: 5,
});

describe("M2-T2 批量整理选择、契约 B Payload 与失败提示", () => {
  beforeEach(() => {
    bulkEditIssuesMock.mockReset();
    bulkCopyIssuesMock.mockReset();
    transferIssuesMock.mockReset();
    setToastMock.mockReset();
    clearSelectionMock.mockReset();
    selectAllCurrentPageMock.mockReset();
    mockAllowPermissions = true;
  });

  it("Shift 区间选计算闭区间且仅作用于当前实体列表，不跨页", () => {
    const pageEntities = [
      { entityID: "a", groupID: "g1" },
      { entityID: "b", groupID: "g1" },
      { entityID: "c", groupID: "g2" },
      { entityID: "d", groupID: "g2" },
    ];
    expect(computeShiftSelectionRange(pageEntities, "a", "c").map((e) => e.entityID)).toEqual(["a", "b", "c"]);
    expect(computeShiftSelectionRange(pageEntities, "d", "b").map((e) => e.entityID)).toEqual(["b", "c", "d"]);
    expect(computeShiftSelectionRange(pageEntities, "a", "missing")).toEqual([]);
  });

  it("构造契约 B 请求体保留显式空数组清空语义，并正确格式化失败项详情", () => {
    expect(buildBulkEditPayload(["i1", "i1", "i2"], { state_id: "s1", assignee_ids: [] })).toEqual({
      issue_ids: ["i1", "i2"],
      fields: { state_id: "s1", assignee_ids: [] },
    });

    const formatted = formatBulkEditFailureDetails(
      [
        { issue_id: "issue-2", reason: "forbidden" },
        { issue_id: "issue-9", reason: "not_found" },
      ],
      (id) => (id === "issue-2" ? "WEB-2 任务二" : id),
      (key) => (key.endsWith("forbidden") ? "无权修改该工作项" : "工作项不存在或已删除")
    );
    expect(formatted).toContain("WEB-2 任务二: 无权修改该工作项");
    expect(formatted).toContain("issue-9: 工作项不存在或已删除");
  });

  it("GUEST 只读用户隐藏批量操作栏，有权限用户提交后按部分失败反馈 Toast 原因", async () => {
    mockAllowPermissions = false;
    const { rerender } = render(<IssueBulkOperationsRoot selectionHelpers={createSelectionHelpers(false)} />);
    expect(screen.queryByRole("region")).toBeNull();

    mockAllowPermissions = true;
    bulkEditIssuesMock.mockResolvedValue({
      updated: 1,
      failed: [{ issue_id: "issue-2", reason: "forbidden" }],
    });

    rerender(<IssueBulkOperationsRoot selectionHelpers={createSelectionHelpers(false)} />);
    expect(screen.getByText("已选 2 项")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "bulk_operations.toolbar.actions.state" }));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));

    await waitFor(() => {
      expect(bulkEditIssuesMock).toHaveBeenCalledWith("demo-ws", "proj-1", {
        issue_ids: ["issue-1", "issue-2"],
        fields: { state_id: "state-done" },
      });
    });

    expect(setToastMock).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "warning",
        message: expect.stringContaining("WEB-2 任务二: 无权修改该工作项"),
      })
    );
    expect(clearSelectionMock).not.toHaveBeenCalled();
  });

  it("支持批量改日期（设置与清空 null），并正确构造复制与转移 Payload", async () => {
    expect(buildBulkEditPayload(["i1"], { start_date: null, target_date: null })).toEqual({
      issue_ids: ["i1"],
      fields: { start_date: null, target_date: null },
    });
    expect(buildBulkCopyPayload(["i1", "i1", "i2"], "proj-2")).toEqual({
      issue_ids: ["i1", "i2"],
      target_project_id: "proj-2",
    });
    expect(buildTransferIssuesPayload(["i1", "i2"], "proj-2")).toEqual({
      issue_ids: ["i1", "i2"],
      target_project_id: "proj-2",
    });

    bulkEditIssuesMock.mockResolvedValue({ updated: 2, failed: [] });
    render(<IssueBulkOperationsRoot selectionHelpers={createSelectionHelpers(false)} />);

    fireEvent.click(screen.getByRole("button", { name: "bulk_operations.toolbar.actions.dates" }));
    fireEvent.change(screen.getByLabelText("common.start_date"), { target: { value: "2026-12-01" } });
    fireEvent.change(screen.getByLabelText("common.due_date"), { target: { value: "2026-12-15" } });
    fireEvent.click(screen.getByRole("button", { name: "bulk_operations.toolbar.apply" }));

    await waitFor(() =>
      expect(bulkEditIssuesMock).toHaveBeenCalledWith("demo-ws", "proj-1", {
        issue_ids: ["issue-1", "issue-2"],
        fields: { start_date: "2026-12-01", target_date: "2026-12-15" },
      })
    );

    fireEvent.click(screen.getByRole("button", { name: "bulk_operations.toolbar.actions.dates" }));
    fireEvent.click(screen.getByRole("button", { name: "bulk_operations.toolbar.clear_values" }));

    await waitFor(() =>
      expect(bulkEditIssuesMock).toHaveBeenLastCalledWith("demo-ws", "proj-1", {
        issue_ids: ["issue-1", "issue-2"],
        fields: { start_date: null, target_date: null },
      })
    );
  });

  it("复制到项目与转移到项目弹窗展示说明文案、提交契约 Payload、展示逐项失败并按角色控制菜单可见性", async () => {
    bulkCopyIssuesMock.mockResolvedValue({
      created: [{ source_id: "issue-1", new_issue_id: "copy-1", sequence_id: 101 }],
      failed: [],
    });
    transferIssuesMock.mockResolvedValue({
      transferred: 0,
      failed: [{ issue_id: "issue-2", reason: "forbidden" }],
    });

    render(<IssueBulkOperationsRoot selectionHelpers={createSelectionHelpers(false)} />);

    // Copy to project modal
    fireEvent.click(screen.getByRole("button", { name: "bulk_operations.toolbar.actions.copy_to_project" }));
    const copyDialog = within(screen.getByRole("dialog"));
    expect(copyDialog.getByText("bulk_operations.toolbar.copy_modal.description")).toBeTruthy();
    fireEvent.change(copyDialog.getByLabelText("bulk_operations.toolbar.target_project"), {
      target: { value: "proj-2" },
    });
    fireEvent.click(copyDialog.getByRole("button", { name: "bulk_operations.toolbar.copy_modal.submit" }));

    await waitFor(() =>
      expect(bulkCopyIssuesMock).toHaveBeenCalledWith("demo-ws", "proj-1", {
        issue_ids: ["issue-1", "issue-2"],
        target_project_id: "proj-2",
      })
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    // Transfer to project modal -> excludes current project proj-1 and displays failed items
    fireEvent.click(screen.getByRole("button", { name: "bulk_operations.toolbar.actions.transfer_to_project" }));
    const transferDialog = within(screen.getByRole("dialog"));
    expect(transferDialog.getByText("bulk_operations.toolbar.transfer_modal.description")).toBeTruthy();
    const targetSelect = transferDialog.getByLabelText("bulk_operations.toolbar.target_project") as HTMLSelectElement;
    expect(Array.from(targetSelect.options).map((o) => o.value)).toEqual(["proj-2"]);

    fireEvent.click(transferDialog.getByRole("button", { name: "bulk_operations.toolbar.transfer_modal.submit" }));
    await waitFor(() =>
      expect(transferIssuesMock).toHaveBeenCalledWith("demo-ws", "proj-1", {
        issue_ids: ["issue-1", "issue-2"],
        target_project_id: "proj-2",
      })
    );

    expect(await transferDialog.findByText(/WEB-2 任务二: forbidden/)).toBeTruthy();

    // Row-level menu visibility respects ADMIN/MEMBER vs GUEST
    const baseMenuProps = {
      issue: { id: "issue-1", project_id: "proj-1", name: "Task", state_id: "s1" } as TIssue,
      workspaceSlug: "demo-ws",
      isEditingAllowed: false,
      isDeletingAllowed: false,
      setIssueToEdit: vi.fn(),
      setCreateUpdateIssueModal: vi.fn(),
      setDeleteIssueModal: vi.fn(),
      setCopyToProjectModal: vi.fn(),
      setTransferToProjectModal: vi.fn(),
    };
    const guestMenu = renderHook(() => useProjectIssueMenuItems(baseMenuProps));
    expect(guestMenu.result.current.find((i) => i.key === "copy-to-project")?.shouldRender).toBe(false);
    expect(guestMenu.result.current.find((i) => i.key === "transfer-to-project")?.shouldRender).toBe(false);

    const memberMenu = renderHook(() => useProjectIssueMenuItems({ ...baseMenuProps, isEditingAllowed: true }));
    expect(memberMenu.result.current.find((i) => i.key === "copy-to-project")?.shouldRender).toBe(true);
    expect(memberMenu.result.current.find((i) => i.key === "transfer-to-project")?.shouldRender).toBe(true);
  });
});
