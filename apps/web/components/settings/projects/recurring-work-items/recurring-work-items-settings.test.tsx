/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EUserProjectRoles,
  EUserWorkspaceRoles,
  type IIssueRecurrence,
  type IIssueRecurrenceListResponse,
} from "@plane/types";
import { issueRecurrencePath, issueRecurrenceService } from "@/services/issue/issue-recurrence.service";
import { ProjectService } from "@/services/project";
import { BaseUserPermissionStore } from "@/store/user/base-permissions.store";
import { RecurringWorkItemsSettings } from "./recurring-work-items-settings";

const pushMock = vi.fn();
const setToastMock = vi.fn();

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => {
      if (key === "issue.recurrence.view_generated") return `View generated (${params?.count})`;
      if (key === "issue.recurrence.next_run") return `Next run: ${params?.date}`;
      if (key === "issue.recurrence.end_date_label") return `Ends on: ${params?.date}`;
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

const sampleItem: IIssueRecurrence = {
  id: "rec-1",
  enabled: true,
  paused: false,
  frequency: "weekly",
  interval: 1,
  weekly_by_days: [0],
  monthly_by_date: null,
  end_date: null,
  next_run_date: "2026-12-07",
  generated_count: 2,
};

function mountSettings(cache = new Map()) {
  return {
    cache,
    ...render(
      <SWRConfig value={{ provider: () => cache, dedupingInterval: 0, shouldRetryOnError: false }}>
        <RecurringWorkItemsSettings workspaceSlug="team" projectId="proj-1" />
      </SWRConfig>
    ),
  };
}

describe("F04 project recurring work items settings", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    pushMock.mockReset();
    setToastMock.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders list items, links to work item detail, opens generated modal, and loads more pages", async () => {
    const page1: IIssueRecurrenceListResponse = {
      results: [
        {
          ...sampleItem,
          template_issue: { id: "issue-1", name: "Weekly sync", sequence_id: 8 },
        },
      ],
      next_offset: 50,
    };
    const page2: IIssueRecurrenceListResponse = {
      results: [
        {
          ...sampleItem,
          id: "rec-2",
          paused: true,
          next_run_date: null,
          generated_count: 0,
          template_issue: { id: "issue-2", name: "Monthly audit", sequence_id: 15 },
        },
      ],
      next_offset: null,
    };

    const listSpy = vi
      .spyOn(issueRecurrenceService, "listProjectRecurrences")
      .mockResolvedValueOnce(page1)
      .mockResolvedValueOnce(page2);
    vi.spyOn(issueRecurrenceService, "listGenerated").mockResolvedValue([
      { issue_id: "copy-1", name: "Weekly sync", sequence_id: 21, scheduled_date: "2026-12-01" },
    ]);

    mountSettings();

    expect(await screen.findByText("Weekly sync")).toBeTruthy();
    expect(screen.getByText("WEB-8")).toBeTruthy();
    expect(screen.getByText("issue.recurrence.status_active")).toBeTruthy();
    expect(screen.getByText("Next run: 2026-12-07")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Weekly sync/ }));
    expect(pushMock).toHaveBeenCalledWith("/team/browse/WEB-8/");

    fireEvent.click(screen.getByRole("button", { name: "View generated (2)" }));
    expect(await screen.findByText("WEB-21")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "close" }));

    const loadMoreButton = screen.getByRole("button", { name: "project_settings.recurring_work_items.load_more" });
    fireEvent.click(loadMoreButton);

    await waitFor(() => {
      expect(listSpy).toHaveBeenNthCalledWith(2, "team", "proj-1", { limit: 50, offset: 50 });
      expect(screen.getByText("Monthly audit")).toBeTruthy();
      expect(screen.getByText("issue.recurrence.status_paused")).toBeTruthy();
      expect(screen.getByText("project_settings.recurring_work_items.next_run_none")).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: "project_settings.recurring_work_items.load_more" })).toBeNull();
  });

  it("supports picking a project work item, loading existing rule vs 404, and rejects 403 as error", async () => {
    vi.spyOn(issueRecurrenceService, "listProjectRecurrences").mockResolvedValue({ results: [], next_offset: null });
    const searchSpy = vi.spyOn(ProjectService.prototype, "projectIssuesSearch").mockResolvedValue([
      {
        id: "issue-10",
        name: "Daily standup",
        project_id: "proj-1",
        project__identifier: "WEB",
        project__name: "Web",
        sequence_id: 10,
        start_date: null,
        state__color: "#000000",
        state__group: "unstarted",
        state__name: "Todo",
        workspace__slug: "team",
        type_id: "task",
      },
    ]);
    const loadSpy = vi
      .spyOn(issueRecurrenceService, "load")
      .mockRejectedValueOnce({ detail: "Forbidden" })
      .mockResolvedValueOnce(null);
    const upsertSpy = vi.spyOn(issueRecurrenceService, "upsert").mockResolvedValue(sampleItem);

    const cache = new Map();
    mountSettings(cache);

    expect(await screen.findByText("project_settings.recurring_work_items.empty")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "project_settings.recurring_work_items.configure" })[0]);

    await waitFor(() => {
      expect(searchSpy).toHaveBeenCalledWith("team", "proj-1", { search: "", workspace_search: false });
      expect(screen.getByText("Daily standup")).toBeTruthy();
    });

    // 403 / non-404 error must NOT be treated as empty rule
    fireEvent.click(screen.getByRole("button", { name: /Daily standup/ }));
    await waitFor(() => {
      expect(loadSpy).toHaveBeenCalledWith(issueRecurrencePath("team", "proj-1", "issue-10"));
      expect(setToastMock).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
    });
    expect(screen.queryByText("issue.recurrence.modal_title")).toBeNull();

    // 404 returns null -> opens create modal and saves via PUT + updates single-item cache
    fireEvent.click(screen.getByRole("button", { name: /Daily standup/ }));
    expect(await screen.findByText("issue.recurrence.modal_title")).toBeTruthy();
    expect(screen.getByText("WEB-10 · Daily standup")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "issue.recurrence.frequency.daily" }));
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));

    const expectedPath = issueRecurrencePath("team", "proj-1", "issue-10");
    await waitFor(() => {
      expect(upsertSpy).toHaveBeenCalledWith(
        expectedPath,
        expect.objectContaining({ enabled: true, paused: false, frequency: "daily", interval: 1 })
      );
    });
    expect(cache.get(expectedPath)?.data).toEqual(sampleItem);
  });

  it("supports pause/resume, prefilled edit, and cancel with single-item cache invalidation", async () => {
    const cache = new Map();
    const itemPath = issueRecurrencePath("team", "proj-1", "issue-1");
    vi.spyOn(issueRecurrenceService, "listProjectRecurrences").mockResolvedValue({
      results: [{ ...sampleItem, template_issue: { id: "issue-1", name: "Weekly sync", sequence_id: 8 } }],
      next_offset: null,
    });
    const upsertSpy = vi
      .spyOn(issueRecurrenceService, "upsert")
      .mockResolvedValueOnce({ ...sampleItem, paused: true })
      .mockResolvedValueOnce({ ...sampleItem, interval: 3 });
    const cancelSpy = vi.spyOn(issueRecurrenceService, "cancel").mockResolvedValue();

    mountSettings(cache);
    await screen.findByText("Weekly sync");

    fireEvent.click(screen.getByRole("button", { name: "issue.recurrence.pause" }));
    await waitFor(() => {
      expect(upsertSpy).toHaveBeenCalledWith(
        itemPath,
        expect.objectContaining({ paused: true, frequency: "weekly", interval: 1 })
      );
      expect(cache.get(itemPath)?.data).toEqual({ ...sampleItem, paused: true });
    });

    fireEvent.click(screen.getByRole("button", { name: "issue.recurrence.edit" }));
    const dialog = within(await screen.findByRole("dialog"));
    const intervalInput = dialog.getByLabelText(/issue\.recurrence\.interval_label/) as HTMLInputElement;
    fireEvent.change(intervalInput, { target: { value: "3" } });
    fireEvent.click(dialog.getByRole("button", { name: "common.save" }));
    await waitFor(() => {
      expect(upsertSpy).toHaveBeenNthCalledWith(2, itemPath, expect.objectContaining({ interval: 3 }));
    });

    fireEvent.click(screen.getByRole("button", { name: "issue.recurrence.cancel" }));
    await waitFor(() => {
      expect(cancelSpy).toHaveBeenCalledWith(itemPath);
      expect(cache.get(itemPath)?.data).toBeNull();
    });
  });

  it("enforces direct project ADMIN/MEMBER permission without workspace-admin guest elevation", () => {
    const store = new BaseUserPermissionStore({ router: { workspaceSlug: "team", projectId: "proj-1" } } as any);
    store.workspaceUserInfo = { team: { role: EUserWorkspaceRoles.ADMIN } as any };
    store.workspaceProjectsPermissions = {
      team: {
        "proj-guest": EUserProjectRoles.GUEST,
        "proj-member": EUserProjectRoles.MEMBER,
        "proj-admin": EUserProjectRoles.ADMIN,
      } as any,
    };

    // Workspace admin who is a Project Guest: elevated in allowPermissions, blocked in allowDirectProjectPermissions
    expect(
      store.allowDirectProjectPermissions([EUserProjectRoles.ADMIN, EUserProjectRoles.MEMBER], "team", "proj-guest")
    ).toBe(false);
    expect(
      store.allowDirectProjectPermissions([EUserProjectRoles.ADMIN, EUserProjectRoles.MEMBER], "team", "proj-member")
    ).toBe(true);
    expect(
      store.allowDirectProjectPermissions([EUserProjectRoles.ADMIN, EUserProjectRoles.MEMBER], "team", "proj-admin")
    ).toBe(true);
  });
});
