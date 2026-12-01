/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { computeShiftSelectionRange, type TSelectionHelper } from "@/hooks/use-multiple-select";
import { buildBulkEditPayload, formatBulkEditFailureDetails } from "./bulk-edit.utils";

const bulkEditIssuesMock = vi.fn();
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
    getProjectIdentifierById: () => "WEB",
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
});
