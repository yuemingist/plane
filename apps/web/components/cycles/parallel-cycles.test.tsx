/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useRef } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ICycle, IProject } from "@plane/types";
import { setToast } from "@plane/blocks/toast";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ParallelCyclesControlItem } from "@/components/project/settings/parallel-cycles-control";
import { CompleteCycleModal } from "./complete-cycle-modal";
import {
  canCompleteCycle,
  canRolloverCompletedCycle,
  canStartCycle,
  extractAPIErrorCode,
  getRolloverTargets,
} from "./cycle-lifecycle-utils";
import { CycleListItemAction } from "./list/cycle-list-item-action";

const state = vi.hoisted(() => ({
  isEditingAllowed: true,
  project: {
    id: "proj-1",
    name: "Alpha",
    is_parallel_cycles_enabled: false,
  } as Partial<IProject>,
  projectCycles: [] as ICycle[],
  fetchedMap: { "proj-1": true } as Record<string, boolean>,
  updateProject: vi.fn(),
  startCycle: vi.fn(),
  completeCycle: vi.fn(),
  fetchAllCycles: vi.fn(async () => undefined),
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key}:${JSON.stringify(params)}` : key),
    currentLocale: "en",
  }),
}));

vi.mock("@plane/blocks/toast", () => ({
  setToast: vi.fn(),
  setPromiseToast: vi.fn(),
}));

vi.mock("@plane/hooks", async () => {
  const actual = await vi.importActual<typeof import("@plane/hooks")>("@plane/hooks");
  return {
    ...actual,
    useLocalStorage: () => ({ storedValue: false, setValue: vi.fn() }),
  };
});

vi.mock("next/navigation", () => ({
  useParams: () => ({ workspaceSlug: "ws-1", projectId: "proj-1" }),
  usePathname: () => "/ws-1/projects/proj-1/cycles/",
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/hooks/use-app-router", () => ({
  useAppRouter: () => ({ push: vi.fn() }),
}));

vi.mock("@/hooks/use-platform-os", () => ({
  usePlatformOS: () => ({ isMobile: false }),
}));

vi.mock("@/hooks/use-timezone-converter", () => ({
  useTimeZoneConverter: () => ({
    isProjectTimeZoneDifferent: () => false,
    getProjectUTCOffset: () => null,
    renderFormattedDateInUserTimezone: (date: string) => date,
  }),
}));

vi.mock("@/hooks/store/use-project", () => ({
  useProject: () => ({
    getProjectById: () => state.project,
    updateProject: state.updateProject,
  }),
}));

vi.mock("@/hooks/store/use-cycle", () => ({
  useCycle: () => ({
    fetchedMap: state.fetchedMap,
    fetchAllCycles: state.fetchAllCycles,
    getProjectCycleDetails: () => state.projectCycles,
    addCycleToFavorites: vi.fn(async () => undefined),
    removeCycleFromFavorites: vi.fn(async () => undefined),
    startCycle: state.startCycle,
    completeCycle: state.completeCycle,
  }),
}));

vi.mock("@/hooks/store/use-member", () => ({
  useMember: () => ({ getUserDetails: () => null }),
}));

vi.mock("@/hooks/store/user", () => ({
  useUserProfile: () => ({ data: { start_of_the_week: 1 } }),
  useUserPermissions: () => ({ allowPermissions: () => state.isEditingAllowed }),
}));

vi.mock("./quick-actions", () => ({
  CycleQuickActions: () => null,
}));

vi.mock("./transfer-issues-modal", () => ({
  TransferIssuesModal: () => null,
}));

function makeCycle(overrides: Partial<ICycle> = {}): ICycle {
  return {
    id: "cycle-1",
    name: "Sprint 1",
    description: "",
    project_id: "proj-1",
    workspace_id: "ws-1",
    owned_by_id: "user-1",
    start_date: "2026-12-01T00:00:00Z",
    end_date: "2026-12-10T23:59:00Z",
    status: "upcoming",
    manual_started_at: null,
    manual_completed_at: null,
    rollover: null,
    archived_at: null,
    sort_order: 1,
    view_props: { filters: {} },
    project_detail: { id: "proj-1", name: "Alpha" },
    progress: [],
    progress_snapshot: undefined,
    version: 2,
    total_issues: 4,
    completed_issues: 1,
    cancelled_issues: 0,
    started_issues: 1,
    unstarted_issues: 1,
    backlog_issues: 1,
    backlog_estimate_points: 0,
    started_estimate_points: 0,
    unstarted_estimate_points: 0,
    cancelled_estimate_points: 0,
    ...overrides,
  };
}

function CycleActionWrapper({ cycle }: { cycle: ICycle }) {
  const parentRef = useRef<HTMLDivElement | null>(null);
  return (
    <div ref={parentRef}>
      <CycleListItemAction
        workspaceSlug="ws-1"
        projectId="proj-1"
        cycleId={cycle.id}
        cycleDetails={cycle}
        parentRef={parentRef}
      />
    </div>
  );
}

describe("parallel cycles & lifecycle", () => {
  beforeEach(() => {
    state.isEditingAllowed = true;
    state.project = { id: "proj-1", name: "Alpha", is_parallel_cycles_enabled: false };
    state.projectCycles = [];
    state.fetchedMap = { "proj-1": true };
    state.updateProject = vi.fn(async (_ws, _proj, payload) => {
      state.project = { ...state.project, ...payload };
      return state.project;
    });
    state.startCycle = vi.fn(async () => ({
      id: "cycle-1",
      status: "CURRENT",
      manual_started_at: "2026-12-01T08:00:00Z",
      manual_completed_at: null,
      rollover: null,
    }));
    state.completeCycle = vi.fn(async () => ({
      id: "cycle-1",
      status: "COMPLETED",
      manual_started_at: null,
      manual_completed_at: "2026-12-01T09:00:00Z",
      rollover: { target_cycle_id: "cycle-next", moved_count: 3 },
    }));
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it("checks lifecycle eligibility strictly from backend status and planned dates", () => {
    const datedUpcoming = makeCycle({ status: "upcoming", start_date: "2020-01-01", end_date: "2020-01-05" });
    const undateUpcoming = makeCycle({ status: "upcoming", start_date: null, end_date: null });
    const current = makeCycle({ status: "current" });
    const completedUnrolled = makeCycle({ status: "completed", rollover: null });
    const completedRolled = makeCycle({
      status: "completed",
      rollover: { target_cycle_id: "c-2", moved_count: 2 },
    });

    expect(canStartCycle(datedUpcoming, true)).toBe(true);
    expect(canStartCycle(undateUpcoming, true)).toBe(false);
    expect(canStartCycle(datedUpcoming, false)).toBe(false);

    expect(canCompleteCycle(current, true)).toBe(true);
    expect(canCompleteCycle(datedUpcoming, true)).toBe(false);

    expect(canRolloverCompletedCycle(completedUnrolled, true)).toBe(true);
    expect(canRolloverCompletedCycle(completedRolled, true)).toBe(false);
    expect(canRolloverCompletedCycle(current, true)).toBe(false);
    expect(extractAPIErrorCode({ code: "cycle_date_overlap" })).toBe("cycle_date_overlap");
  });

  it("filters rollover targets by parallel setting and sorts earliest first", () => {
    const source = makeCycle({ id: "src", status: "current" });
    const currentOther = makeCycle({
      id: "cur-other",
      name: "Current Parallel",
      status: "current",
      start_date: "2026-11-25T00:00:00Z",
    });
    const upcomingLate = makeCycle({
      id: "up-2",
      name: "Upcoming Late",
      status: "upcoming",
      start_date: "2026-12-20T00:00:00Z",
    });
    const upcomingEarly = makeCycle({
      id: "up-1",
      name: "Upcoming Early",
      status: "upcoming",
      start_date: "2026-12-12T00:00:00Z",
    });
    const draft = makeCycle({ id: "draft", status: "draft", start_date: null, end_date: null });
    const all = [source, currentOther, upcomingLate, upcomingEarly, draft];

    const nonParallel = getRolloverTargets(all, "src", false);
    expect(nonParallel.explicitTargets.map((c) => c.id)).toEqual(["up-1", "up-2"]);
    expect(nonParallel.autoDefaultTarget?.id).toBe("up-1");

    const parallel = getRolloverTargets(all, "src", true);
    expect(parallel.explicitTargets.map((c) => c.id)).toEqual(["cur-other", "up-1", "up-2"]);
    expect(parallel.autoDefaultTarget?.id).toBe("up-1");
  });

  it("toggles parallel cycles in settings and warns with toast on 409 cycle_date_overlap", async () => {
    if (!globalThis.PointerEvent) {
      vi.stubGlobal("PointerEvent", MouseEvent);
    }

    const { rerender } = render(<ParallelCyclesControlItem workspaceSlug="ws-1" projectId="proj-1" />);
    const toggle = screen.getByRole("switch", {
      name: "project_settings.features.cycles.parallel_toggle_title",
    });

    fireEvent.click(toggle);
    await waitFor(() => {
      expect(state.updateProject).toHaveBeenCalledWith("ws-1", "proj-1", {
        is_parallel_cycles_enabled: true,
      });
    });

    state.project = { ...state.project, is_parallel_cycles_enabled: true };
    state.updateProject.mockRejectedValueOnce({ code: "cycle_date_overlap" });
    rerender(<ParallelCyclesControlItem workspaceSlug="ws-1" projectId="proj-1" />);

    fireEvent.click(toggle);
    await waitFor(() => {
      expect(setToast).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "error",
          message: "project_settings.features.cycles.parallel_overlap_error",
        })
      );
    });

    rerender(<ParallelCyclesControlItem workspaceSlug="ws-1" projectId="proj-1" disabled />);
    expect(toggle.getAttribute("aria-disabled")).toBe("true");
  });

  it("renders lifecycle action buttons strictly by backend status and calls start endpoint", async () => {
    const upcomingCycle = makeCycle({ id: "c-up", status: "upcoming" });
    const { rerender } = render(<CycleActionWrapper cycle={upcomingCycle} />);

    const startBtn = screen.getByRole("button", { name: "project_cycles.lifecycle.start" });
    fireEvent.click(startBtn);
    await waitFor(() => {
      expect(state.startCycle).toHaveBeenCalledWith("ws-1", "proj-1", "c-up");
    });

    rerender(<CycleActionWrapper cycle={makeCycle({ id: "c-cur", status: "current" })} />);
    expect(screen.getByRole("button", { name: "project_cycles.lifecycle.complete" })).toBeTruthy();

    rerender(<CycleActionWrapper cycle={makeCycle({ id: "c-done", status: "completed", rollover: null })} />);
    expect(screen.getByRole("button", { name: "project_cycles.lifecycle.rollover_action" })).toBeTruthy();

    rerender(
      <CycleActionWrapper
        cycle={makeCycle({
          id: "c-rolled",
          status: "completed",
          rollover: { target_cycle_id: "c-up", moved_count: 1 },
        })}
      />
    );
    expect(screen.queryByRole("button", { name: "project_cycles.lifecycle.rollover_action" })).toBeNull();

    state.isEditingAllowed = false;
    rerender(<CycleActionWrapper cycle={upcomingCycle} />);
    expect(screen.queryByRole("button", { name: "project_cycles.lifecycle.start" })).toBeNull();
  });

  it("completes cycle with auto/explicit rollover targets and handles unavailable target 409", async () => {
    if (!globalThis.PointerEvent) {
      vi.stubGlobal("PointerEvent", MouseEvent);
    }

    const source = makeCycle({ id: "c-cur", name: "Current Sprint", status: "current" });
    const nextCycle = makeCycle({ id: "c-next", name: "Next Sprint", status: "upcoming" });
    state.projectCycles = [source, nextCycle];

    const handleClose = vi.fn();
    render(
      <CompleteCycleModal
        isOpen
        handleClose={handleClose}
        workspaceSlug="ws-1"
        projectId="proj-1"
        cycle={source}
        mode="complete"
      />
    );

    const rolloverCheckbox = screen.getByRole("checkbox", {
      name: "project_cycles.lifecycle.rollover_checkbox",
    });
    fireEvent.click(rolloverCheckbox);

    const select = screen.getByLabelText("project_cycles.lifecycle.target_cycle_label") as HTMLSelectElement;
    expect(select.value).toBe("");
    fireEvent.change(select, { target: { value: "c-next" } });

    fireEvent.click(screen.getByRole("button", { name: "project_cycles.lifecycle.complete" }));
    await waitFor(() => {
      expect(state.completeCycle).toHaveBeenCalledWith("ws-1", "proj-1", "c-cur", {
        rollover: true,
        target_cycle_id: "c-next",
      });
      expect(setToast).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "success",
          message: 'project_cycles.lifecycle.complete_rollover_success:{"count":3}',
        })
      );
      expect(handleClose).toHaveBeenCalled();
    });
  });

  it("disables rollover when no eligible target exists and shows 409 rollover error", async () => {
    const completed = makeCycle({ id: "c-done", name: "Done Sprint", status: "completed", rollover: null });
    state.projectCycles = [completed];

    const { rerender } = render(
      <CompleteCycleModal
        isOpen
        handleClose={vi.fn()}
        workspaceSlug="ws-1"
        projectId="proj-1"
        cycle={completed}
        mode="complete"
      />
    );

    const checkbox = screen.getByRole("checkbox", {
      name: "project_cycles.lifecycle.rollover_checkbox",
    });
    expect(checkbox.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("project_cycles.lifecycle.no_rollover_target")).toBeTruthy();

    const nextCycle = makeCycle({ id: "c-next", name: "Next Sprint", status: "upcoming" });
    state.projectCycles = [completed, nextCycle];
    state.completeCycle.mockRejectedValueOnce({ code: "cycle_rollover_target_unavailable" });

    rerender(
      <CompleteCycleModal
        isOpen
        handleClose={vi.fn()}
        workspaceSlug="ws-1"
        projectId="proj-1"
        cycle={completed}
        mode="rollover"
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "project_cycles.lifecycle.rollover_action" }));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain(
        "project_cycles.lifecycle.error_rollover_target_unavailable"
      );
    });
  });
});
