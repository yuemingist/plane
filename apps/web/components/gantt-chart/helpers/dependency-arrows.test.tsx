/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ISSUE_DISPLAY_PROPERTIES } from "@plane/constants";
import type { TIssue } from "@plane/types";
import { BLOCK_HEIGHT } from "../constants";
import { buildRoundedOrthogonalPath, computeGanttDependencyArrows } from "./dependency-arrows";

vi.mock("react-router", () => ({
  useParams: () => ({ workspaceSlug: "demo-ws", projectId: "proj-1" }),
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => {
      if (key === "issue.dependencies_column.blocked_by_count") return `被阻塞 ${params?.count}`;
      if (key === "issue.dependencies_column.blocking_count") return `阻塞 ${params?.count}`;
      if (key === "issue.relation.blocked_by") return "被阻止于";
      if (key === "issue.relation.blocking") return "阻止";
      if (key === "issue.dependencies_column.empty") return "暂无阻塞或被阻塞关联项";
      return key;
    },
  }),
}));

vi.mock("@/hooks/store/use-issue-detail", () => ({
  useIssueDetail: () => ({
    relation: {
      getRelationByIssueIdRelationType: (issueId: string, relationType: string) => {
        if (issueId === "issue-2" && relationType === "blocked_by") return ["issue-1"];
        if (issueId === "issue-2" && relationType === "blocking") return ["issue-3"];
        return [];
      },
    },
  }),
}));

vi.mock("@/hooks/store/use-issues", () => ({
  useIssues: () => ({
    issueMap: {
      "issue-1": { id: "issue-1", project_id: "proj-1", sequence_id: 1, name: "前置任务" },
      "issue-3": { id: "issue-3", project_id: "proj-1", sequence_id: 3, name: "后续任务" },
    },
  }),
}));

vi.mock("@/hooks/store/use-project", () => ({
  useProject: () => ({
    getProjectIdentifierById: () => "WEB",
  }),
}));

vi.mock("@/hooks/use-platform-os", () => ({
  usePlatformOS: () => ({ isMobile: false }),
}));

import { IssueDependenciesBadge } from "@/components/issues/issue-dependencies-badge";

describe("M2-T1 甘特图依赖箭头坐标与依赖列渲染", () => {
  it("从被阻塞项起点指向阻塞项终点，并按行高计算锚点坐标", () => {
    const arrows = computeGanttDependencyArrows({
      blocks: [
        { id: "blocker-a", rowIndex: 0, marginLeft: 100, width: 80, hasDates: true },
        { id: "blocked-b", rowIndex: 1, marginLeft: 240, width: 100, hasDates: true },
      ],
      relations: [{ blockedIssueId: "blocked-b", blockerIssueId: "blocker-a" }],
      activeBlockId: "blocked-b",
    });

    expect(arrows).toHaveLength(1);
    expect(arrows[0]).toMatchObject({
      blockedIssueId: "blocked-b",
      blockerIssueId: "blocker-a",
      startX: 240,
      startY: BLOCK_HEIGHT + BLOCK_HEIGHT / 2,
      endX: 180,
      endY: BLOCK_HEIGHT / 2,
      isHighlighted: true,
    });
    expect(arrows[0].path).toMatch(/^M 240 /);
    expect(arrows[0].path).toContain("Q ");
  });

  it("日期交叠或共享多条依赖时错位分道、路径不完全重合", () => {
    const arrows = computeGanttDependencyArrows({
      blocks: [
        { id: "a", rowIndex: 0, marginLeft: 200, width: 120, hasDates: true },
        { id: "b", rowIndex: 1, marginLeft: 150, width: 100, hasDates: true },
        { id: "c", rowIndex: 2, marginLeft: 160, width: 90, hasDates: true },
      ],
      relations: [
        { blockedIssueId: "b", blockerIssueId: "a" },
        { blockedIssueId: "c", blockerIssueId: "a" },
      ],
    });

    expect(arrows).toHaveLength(2);
    expect(new Set(arrows.map((item) => item.path)).size).toBe(2);
    expect(arrows[0].endY).not.toBe(arrows[1].endY);
  });

  it("忽略无日期或重复的连线，并正确生成圆角正交折线", () => {
    const arrows = computeGanttDependencyArrows({
      blocks: [
        { id: "a", rowIndex: 0, marginLeft: 100, width: 80, hasDates: true },
        { id: "b", rowIndex: 1, marginLeft: 240, width: 100, hasDates: false },
      ],
      relations: [{ blockedIssueId: "b", blockerIssueId: "a" }],
    });
    expect(arrows).toHaveLength(0);

    const path = buildRoundedOrthogonalPath([
      { x: 0, y: 0 },
      { x: 40, y: 0 },
      { x: 40, y: 40 },
    ]);
    expect(path).toBe("M 0 0 L 36 0 Q 40 0 40 4 L 40 40");
  });

  it("显示属性配置包含 dependencies，且依赖列徽标展示计数并点击展开弹层", () => {
    expect(ISSUE_DISPLAY_PROPERTIES.some((item) => item.key === "dependencies")).toBe(true);

    const issue = { id: "issue-2", project_id: "proj-1", name: "当前工作项" } as TIssue;
    render(<IssueDependenciesBadge issue={issue} />);

    const trigger = screen.getByRole("button", { name: "issue.display.properties.dependencies" });
    expect(trigger.textContent).toContain("被阻塞 1");
    expect(trigger.textContent).toContain("阻塞 1");

    fireEvent.click(trigger);
    expect(screen.getByText("WEB-1")).toBeTruthy();
    expect(screen.getByText("前置任务")).toBeTruthy();
    expect(screen.getByText("WEB-3")).toBeTruthy();
    expect(screen.getByText("后续任务")).toBeTruthy();
  });
});
