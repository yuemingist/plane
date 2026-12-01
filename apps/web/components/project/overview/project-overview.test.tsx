/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { IProjectOverviewResponse } from "@plane/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProjectOverviewView } from "./project-overview-view";

const state = vi.hoisted(() => ({
  canEdit: true,
  overviewPayload: {
    project: {
      id: "proj-1",
      name: "Core Platform",
      identifier: "CORE",
      description: "Core infrastructure and delivery tracking.",
      description_html: "<p>Core infrastructure</p>",
      cover_image: null,
      cover_image_url: "https://cdn.example.test/cover.png",
    },
    progress: {
      total_issues: 10,
      completed_issues: 5,
      started_issues: 2,
      unstarted_issues: 2,
      backlog_issues: 1,
      cancelled_issues: 0,
    },
    recent_updates: [
      {
        id: "act-1",
        issue_id: "issue-1",
        issue_name: "Ship milestones UI",
        sequence_id: 42,
        actor: {
          id: "u1",
          display_name: "Alice",
          avatar_url: null,
        },
        field: "state",
        verb: "updated",
        created_at: new Date().toISOString(),
      },
    ],
    upcoming_issues: [
      {
        id: "issue-2",
        name: "Finalize release notes",
        sequence_id: 43,
        state_id: "st-1",
        priority: "high",
        target_date: "2026-12-10",
        state_group: "started",
      },
    ],
  } as IProjectOverviewResponse,
  getProjectOverview: vi.fn(),
  updateProject: vi.fn(async () => ({})),
  toast: vi.fn(),
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key, currentLocale: "en" }),
}));

vi.mock("@plane/blocks/toast", () => ({
  setToast: state.toast,
}));

vi.mock("react-router", async () => {
  const actual = await vi.importActual<typeof import("react-router")>("react-router");
  return {
    ...actual,
    Link: ({ to, children, ...rest }: any) => (
      <a href={to} {...rest}>
        {children}
      </a>
    ),
  };
});

vi.mock("@/components/common/cover-image", () => ({
  CoverImage: ({ src, alt }: { src?: string | null; alt?: string }) => (
    <img data-testid="project-overview-cover" src={src ?? ""} alt={alt ?? ""} />
  ),
}));

vi.mock("@/hooks/store/user", () => ({
  useUserPermissions: () => ({
    allowPermissions: () => state.canEdit,
  }),
}));

vi.mock("@/hooks/store/use-project", () => ({
  useProject: () => ({
    updateProject: state.updateProject,
  }),
}));

vi.mock("@/services/project/project.service", () => ({
  ProjectService: class {
    getProjectOverview = state.getProjectOverview;
  },
}));

afterEach(() => {
  vi.clearAllMocks();
  state.canEdit = true;
});

describe("ProjectOverviewView", () => {
  it("renders aggregated cover, description, progress, recent updates, and upcoming items", async () => {
    state.getProjectOverview.mockResolvedValueOnce(state.overviewPayload);

    render(<ProjectOverviewView workspaceSlug="demo-ws" projectId="proj-1" />);

    expect(screen.getByTestId("project-overview-skeleton")).toBeTruthy();

    await waitFor(() => {
      expect(screen.getByText("Core Platform")).toBeTruthy();
    });

    expect(state.getProjectOverview).toHaveBeenCalledWith("demo-ws", "proj-1", 10);
    expect(screen.getByTestId("project-overview-cover").getAttribute("src")).toBe("https://cdn.example.test/cover.png");
    expect(screen.getByText("CORE")).toBeTruthy();
    expect(screen.getByText("Core infrastructure and delivery tracking.")).toBeTruthy();

    const progress = screen.getByTestId("project-overview-progress");
    expect(within(progress).getByText("5/10 (50%)")).toBeTruthy();

    const recent = screen.getByTestId("project-overview-recent-updates");
    expect(within(recent).getByText("CORE-42 Ship milestones UI")).toBeTruthy();
    expect(within(recent).getByText(/Alice/)).toBeTruthy();

    const upcoming = screen.getByTestId("project-overview-upcoming");
    expect(within(upcoming).getByText("CORE-43 Finalize release notes")).toBeTruthy();
  });

  it("lets Project Admin edit description inline via updateProject and hides edit button for non-Admin", async () => {
    state.getProjectOverview.mockResolvedValueOnce(state.overviewPayload);
    const { unmount } = render(<ProjectOverviewView workspaceSlug="demo-ws" projectId="proj-1" />);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "project_overview.edit_description" })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "project_overview.edit_description" }));
    fireEvent.change(screen.getByLabelText("project_overview.description_label"), {
      target: { value: "Updated roadmap description" },
    });
    fireEvent.click(screen.getByRole("button", { name: "common.save" }));

    await waitFor(() => {
      expect(state.updateProject).toHaveBeenCalledWith("demo-ws", "proj-1", {
        description: "Updated roadmap description",
      });
    });
    expect(screen.getByTestId("project-overview-description").textContent).toBe("Updated roadmap description");
    unmount();

    state.canEdit = false;
    state.getProjectOverview.mockResolvedValueOnce({
      ...state.overviewPayload,
      project: { ...state.overviewPayload.project, description: "" },
      recent_updates: [],
      upcoming_issues: [],
    });

    render(<ProjectOverviewView workspaceSlug="demo-ws" projectId="proj-1" />);
    await waitFor(() => {
      expect(screen.getByText("project_overview.no_description")).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: "project_overview.edit_description" })).toBeNull();
    expect(screen.getByText("project_overview.recent_updates_empty")).toBeTruthy();
    expect(screen.getByText("project_overview.upcoming_empty")).toBeTruthy();
  });

  it("renders error + retry state when overview API fails", async () => {
    state.getProjectOverview.mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce(state.overviewPayload);

    render(<ProjectOverviewView workspaceSlug="demo-ws" projectId="proj-1" />);

    await waitFor(() => {
      expect(screen.getByText("common.error.message")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "common.retry" }));
    await waitFor(() => {
      expect(screen.getByText("Core Platform")).toBeTruthy();
    });
  });
});
