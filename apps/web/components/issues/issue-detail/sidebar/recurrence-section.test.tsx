/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IIssueRecurrence } from "@plane/types";
import { issueRecurrenceService } from "@/services/issue/issue-recurrence.service";
import { RecurrenceSection } from "./recurrence-section";
import { buildRecurrencePayload, buildTogglePauseRecurrencePayload } from "./recurrence-section.utils";

const pushMock = vi.fn();
const setToastMock = vi.fn();

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => {
      if (key === "issue.recurrence.view_generated") return `查看已生成 (${params?.count})`;
      if (key === "issue.recurrence.next_run") return `下次生成：${params?.date}`;
      return key;
    },
  }),
}));

vi.mock("@plane/blocks/toast", () => ({
  setToast: (...args: unknown[]) => setToastMock(...args),
}));

vi.mock("@/hooks/store/use-project", () => ({
  useProject: () => ({
    getProjectIdentifierById: () => "WEB",
  }),
}));

vi.mock("@/hooks/use-app-router", () => ({
  useAppRouter: () => ({
    push: pushMock,
  }),
}));

const activeRule: IIssueRecurrence = {
  id: "rec-1",
  enabled: true,
  paused: false,
  frequency: "weekly",
  interval: 2,
  weekly_by_days: [0, 4],
  monthly_by_date: null,
  end_date: "2026-12-31",
  next_run_date: "2026-12-07",
  generated_count: 3,
};

function mountSection(disabled = false) {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
      <RecurrenceSection workspaceSlug="demo-ws" projectId="proj-1" issueId="issue-1" disabled={disabled} />
    </SWRConfig>
  );
}

describe("M2-T3 重复工作项侧栏 UI 与契约 A Payload", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    pushMock.mockReset();
    setToastMock.mockReset();
  });

  it("按频率正确构造契约 A PUT 请求体（weekly 排序去重 / monthly / daily）", () => {
    expect(
      buildRecurrencePayload({
        frequency: "weekly",
        interval: 2,
        weekly_by_days: [4, 0, 4],
        monthly_by_date: 15,
        end_date: "2026-12-31",
      })
    ).toEqual({
      enabled: true,
      paused: false,
      frequency: "weekly",
      interval: 2,
      weekly_by_days: [0, 4],
      monthly_by_date: null,
      end_date: "2026-12-31",
    });

    expect(
      buildRecurrencePayload({
        frequency: "monthly",
        interval: 1,
        weekly_by_days: [1],
        monthly_by_date: 18,
        end_date: "",
      })
    ).toEqual({
      enabled: true,
      paused: false,
      frequency: "monthly",
      interval: 1,
      weekly_by_days: [],
      monthly_by_date: 18,
      end_date: null,
    });

    expect(buildTogglePauseRecurrencePayload(activeRule, true).paused).toBe(true);
  });

  it("404 未配置态显示「设置重复」，创建后切换为规则摘要与操作按钮", async () => {
    vi.spyOn(issueRecurrenceService, "load").mockResolvedValue(null);
    const upsertSpy = vi.spyOn(issueRecurrenceService, "upsert").mockResolvedValue(activeRule);

    mountSection();

    await waitFor(() => {
      expect(screen.getByText("issue.recurrence.empty")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "issue.recurrence.setup" }));
    fireEvent.click(screen.getByRole("button", { name: "issue.recurrence.frequency.daily" }));
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));

    await waitFor(() => {
      expect(upsertSpy).toHaveBeenCalledWith(
        "/api/workspaces/demo-ws/projects/proj-1/issues/issue-1/recurrence/",
        expect.objectContaining({
          enabled: true,
          paused: false,
          frequency: "daily",
          interval: 1,
        })
      );
    });

    await waitFor(() => {
      expect(screen.getByText("issue.recurrence.status_active")).toBeTruthy();
      expect(screen.getByText("下次生成：2026-12-07")).toBeTruthy();
    });
  });

  it("支持暂停/恢复状态切换、取消重复 DELETE 与查看已生成副本跳转", async () => {
    vi.spyOn(issueRecurrenceService, "load").mockResolvedValue(activeRule);
    const upsertSpy = vi.spyOn(issueRecurrenceService, "upsert").mockResolvedValue({ ...activeRule, paused: true });
    const cancelSpy = vi.spyOn(issueRecurrenceService, "cancel").mockResolvedValue();
    const listGeneratedSpy = vi.spyOn(issueRecurrenceService, "listGenerated").mockResolvedValue([
      {
        issue_id: "copy-1",
        name: "周报副本",
        sequence_id: 42,
        scheduled_date: "2026-12-01",
      },
    ]);

    mountSection();

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "issue.recurrence.pause" })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "issue.recurrence.pause" }));
    await waitFor(() => {
      expect(upsertSpy).toHaveBeenCalledWith(
        "/api/workspaces/demo-ws/projects/proj-1/issues/issue-1/recurrence/",
        expect.objectContaining({ enabled: true, paused: true })
      );
    });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "issue.recurrence.resume" })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "查看已生成 (3)" }));
    await waitFor(() => {
      expect(listGeneratedSpy).toHaveBeenCalled();
      expect(screen.getByText("WEB-42")).toBeTruthy();
      expect(screen.getByText("周报副本")).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: /周报副本/ }));
    expect(pushMock).toHaveBeenCalledWith("/demo-ws/browse/WEB-42/");

    fireEvent.click(screen.getByRole("button", { name: "issue.recurrence.cancel" }));
    await waitFor(() => {
      expect(cancelSpy).toHaveBeenCalledWith("/api/workspaces/demo-ws/projects/proj-1/issues/issue-1/recurrence/");
      expect(screen.getByText("issue.recurrence.empty")).toBeTruthy();
    });
  });
});
