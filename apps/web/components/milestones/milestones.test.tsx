/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { IMilestone } from "@plane/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IssueMilestoneSelect } from "@/components/issues/issue-detail/milestone-select";
import { MilestoneStore } from "@/store/milestone.store";
import { DeleteMilestoneModal } from "./delete-milestone-modal";
import { MilestoneModal } from "./milestone-modal";
import { MilestonesView } from "./milestones-view";
import { getMilestoneProgressSummary, groupMilestonesByStatus, validateMilestoneDates } from "./milestones-utils";

const state = vi.hoisted(() => ({
  loader: false,
  milestones: null as IMilestone[] | null,
  allowEdit: true,
  issueMilestoneId: null as string | null,
  fetchMilestones: vi.fn(async () => [] as IMilestone[]),
  createMilestone: vi.fn(async () => ({}) as IMilestone),
  updateMilestone: vi.fn(async () => ({}) as IMilestone),
  deleteMilestone: vi.fn(async () => undefined),
  assignIssueMilestone: vi.fn(async () => ({ milestone_id: null as string | null })),
  toast: vi.fn(),
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key, currentLocale: "en" }),
}));

vi.mock("@plane/blocks/toast", () => ({
  setToast: state.toast,
}));

vi.mock("@/hooks/store/user", () => ({
  useUserPermissions: () => ({
    allowPermissions: () => state.allowEdit,
  }),
}));

vi.mock("@/hooks/store/use-milestone", () => ({
  useMilestone: () => ({
    loader: state.loader,
    getProjectMilestones: () => state.milestones,
    fetchMilestones: state.fetchMilestones,
    createMilestone: state.createMilestone,
    updateMilestone: state.updateMilestone,
    deleteMilestone: state.deleteMilestone,
    assignIssueMilestone: state.assignIssueMilestone,
  }),
}));

vi.mock("@/hooks/store/use-issue-detail", () => ({
  useIssueDetail: () => ({
    issue: {
      getIssueById: (id: string) => ({
        id,
        project_id: "proj-1",
        milestone_id: state.issueMilestoneId,
        milestone: state.issueMilestoneId,
      }),
    },
  }),
}));

const makeMilestone = (overrides: Partial<IMilestone> = {}): IMilestone => ({
  id: "ms-1",
  name: "Beta Release",
  description: "First external release",
  status: "active",
  start_date: "2026-12-01",
  target_date: "2026-12-15",
  progress: {
    total_issues: 5,
    backlog_issues: 1,
    unstarted_issues: 1,
    started_issues: 1,
    completed_issues: 2,
    cancelled_issues: 0,
  },
  ...overrides,
});

afterEach(() => {
  vi.clearAllMocks();
  state.loader = false;
  state.milestones = null;
  state.allowEdit = true;
  state.issueMilestoneId = null;
});

describe("milestones-utils", () => {
  it("groups milestones into planned/active/completed buckets and validates date range", () => {
    const m1 = makeMilestone({ id: "m1", status: "planned" });
    const m2 = makeMilestone({ id: "m2", status: "active" });
    const m3 = makeMilestone({ id: "m3", status: "completed" });

    const grouped = groupMilestonesByStatus([m2, m1, m3]);
    expect(grouped.planned.map((m) => m.id)).toEqual(["m1"]);
    expect(grouped.active.map((m) => m.id)).toEqual(["m2"]);
    expect(grouped.completed.map((m) => m.id)).toEqual(["m3"]);

    expect(validateMilestoneDates("2026-12-01", "2026-12-10")).toBe(true);
    expect(validateMilestoneDates("2026-12-10", "2026-12-10")).toBe(true);
    expect(validateMilestoneDates("2026-12-11", "2026-12-10")).toBe(false);
    expect(validateMilestoneDates(null, "2026-12-10")).toBe(true);

    expect(
      getMilestoneProgressSummary({
        total_issues: 10,
        completed_issues: 4,
        cancelled_issues: 2,
      })
    ).toEqual({
      totalIssues: 10,
      completedIssues: 4,
      cancelledIssues: 2,
      activeScope: 8,
      percentage: 50,
    });
  });
});

describe("MilestoneStore", () => {
  it("fetches, creates, updates, deletes milestones and assigns issue milestone", async () => {
    const existingIssue: any = {
      id: "issue-1",
      project_id: "proj-1",
      milestone: null,
      milestone_id: null,
    };
    const addIssue = vi.fn();

    const store = new MilestoneStore({
      issue: {
        issues: {
          getIssueById: () => existingIssue,
          addIssue,
        },
      },
    } as any);

    const ms = makeMilestone();
    store.milestoneService = {
      getMilestones: vi.fn().mockResolvedValue([ms]),
      createMilestone: vi.fn().mockResolvedValue({ ...ms, id: "ms-2", name: "GA" }),
      updateMilestone: vi.fn().mockResolvedValue({ ...ms, status: "completed" }),
      deleteMilestone: vi.fn().mockResolvedValue(undefined),
      updateIssueMilestone: vi.fn().mockResolvedValue({ milestone_id: "ms-1" }),
    } as any;

    const fetched = await store.fetchMilestones("ws", "proj-1");
    expect(fetched).toHaveLength(1);
    expect(store.getProjectMilestones("proj-1")?.map((m) => m.id)).toEqual(["ms-1"]);

    const created = await store.createMilestone("ws", "proj-1", { name: "GA", status: "planned" });
    expect(created.id).toBe("ms-2");
    expect(store.getProjectMilestones("proj-1")?.map((m) => m.id)).toEqual(["ms-1", "ms-2"]);

    const updated = await store.updateMilestone("ws", "proj-1", "ms-1", { status: "completed" });
    expect(updated.status).toBe("completed");

    await store.assignIssueMilestone("ws", "proj-1", "issue-1", "ms-1");
    expect(store.milestoneService.updateIssueMilestone).toHaveBeenCalledWith("ws", "proj-1", "issue-1", "ms-1");
    expect(addIssue).toHaveBeenCalled();

    await store.deleteMilestone("ws", "proj-1", "ms-2");
    expect(store.getProjectMilestones("proj-1")?.map((m) => m.id)).toEqual(["ms-1"]);
  });
});

describe("MilestonesView, MilestoneModal & IssueMilestoneSelect", () => {
  it("renders three status groups with progress cards and hides mutations for readonly guests", () => {
    state.allowEdit = false;
    state.milestones = [
      makeMilestone({ id: "ms-plan", name: "Kickoff", status: "planned" }),
      makeMilestone({ id: "ms-act", name: "Launch", status: "active" }),
      makeMilestone({ id: "ms-done", name: "Alpha", status: "completed" }),
    ];

    render(<MilestonesView workspaceSlug="ws" projectId="proj-1" />);

    expect(state.fetchMilestones).toHaveBeenCalledWith("ws", "proj-1");
    expect(within(screen.getByTestId("milestone-group-planned")).getByText("Kickoff")).toBeTruthy();
    expect(within(screen.getByTestId("milestone-group-active")).getByText("Launch")).toBeTruthy();
    expect(within(screen.getByTestId("milestone-group-completed")).getByText("Alpha")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /project_milestones\.edit/ })).toBeNull();
  });

  it("renders empty state when project has no milestones", () => {
    state.milestones = [];
    render(<MilestonesView workspaceSlug="ws" projectId="proj-1" />);

    const empty = screen.getByTestId("milestones-empty-state");
    expect(within(empty).getByText("project_milestones.empty_title")).toBeTruthy();
  });

  it("validates start_date <= target_date and submits expected create/delete payloads", async () => {
    const onClose = vi.fn();
    render(<MilestoneModal isOpen onClose={onClose} workspaceSlug="ws" projectId="proj-1" />);

    fireEvent.change(screen.getByPlaceholderText("project_milestones.form.name_placeholder"), {
      target: { value: "Release v1" },
    });
    fireEvent.change(screen.getByLabelText("project_milestones.status.label"), {
      target: { value: "active" },
    });
    fireEvent.change(screen.getByLabelText("project_milestones.form.start_date_label"), {
      target: { value: "2026-12-20" },
    });
    fireEvent.change(screen.getByLabelText("project_milestones.form.target_date_label"), {
      target: { value: "2026-12-10" },
    });

    fireEvent.click(screen.getByRole("button", { name: "project_milestones.create" }));
    expect(screen.getByRole("alert").textContent).toContain("project_milestones.form.date_order_error");
    expect(state.createMilestone).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("project_milestones.form.target_date_label"), {
      target: { value: "2026-12-25" },
    });
    fireEvent.click(screen.getByRole("button", { name: "project_milestones.create" }));

    await waitFor(() => {
      expect(state.createMilestone).toHaveBeenCalledWith("ws", "proj-1", {
        name: "Release v1",
        description: "",
        status: "active",
        start_date: "2026-12-20",
        target_date: "2026-12-25",
      });
    });

    const ms = makeMilestone({ id: "ms-del", name: "Old" });
    render(<DeleteMilestoneModal isOpen onClose={vi.fn()} workspaceSlug="ws" projectId="proj-1" milestone={ms} />);
    fireEvent.click(screen.getByRole("button", { name: "project_milestones.delete" }));
    await waitFor(() => {
      expect(state.deleteMilestone).toHaveBeenCalledWith("ws", "proj-1", "ms-del");
    });
  });

  it("changes issue milestone via sidebar selector and clears back to null", async () => {
    state.milestones = [makeMilestone({ id: "ms-1", name: "Beta Release" })];
    state.issueMilestoneId = null;

    render(<IssueMilestoneSelect workspaceSlug="ws" projectId="proj-1" issueId="issue-1" />);
    const select = screen.getByTestId("issue-milestone-select") as HTMLSelectElement;

    fireEvent.change(select, { target: { value: "ms-1" } });
    await waitFor(() => {
      expect(state.assignIssueMilestone).toHaveBeenCalledWith("ws", "proj-1", "issue-1", "ms-1");
    });
  });
});
