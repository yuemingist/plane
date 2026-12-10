/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import enCommon from "../../../../../packages/i18n/src/locales/en/common.json";
import type { TProject } from "@plane/types";
import { SidebarProjectsList } from "@/components/workspace/sidebar/projects-list";

const mocks = vi.hoisted(() => ({
  joinedProjectIds: [] as string[],
  projectsById: {} as Record<string, TProject>,
  showLimitedProjects: true,
  limitedProjectsCount: 2,
  toggleExtendedProjectSidebar: vi.fn(),
  toggleCreateProjectModal: vi.fn(),
  updateProjectView: vi.fn(),
}));

function lookupCommon(key: string): string {
  const parts = key.split(".");
  let cur: unknown = enCommon;
  for (const part of parts) {
    if (cur && typeof cur === "object" && part in cur) {
      cur = (cur as Record<string, unknown>)[part];
    } else {
      return key;
    }
  }
  return typeof cur === "string" ? cur : key;
}

vi.mock("next/navigation", () => ({
  useParams: () => ({ workspaceSlug: "team" }),
  usePathname: () => "/team/projects",
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => lookupCommon(key) }),
}));

vi.mock("@plane/blocks/toast", () => ({
  setToast: vi.fn(),
}));

vi.mock("@atlaskit/pragmatic-drag-and-drop/combine", () => ({
  combine: () => () => {},
}));

vi.mock("@atlaskit/pragmatic-drag-and-drop-auto-scroll/element", () => ({
  autoScrollForElements: () => () => {},
}));

vi.mock("@/components/project/create-project-modal", () => ({
  CreateProjectModal: () => null,
}));

vi.mock("@/hooks/store/use-command-palette", () => ({
  useCommandPalette: () => ({
    toggleCreateProjectModal: mocks.toggleCreateProjectModal,
  }),
}));

vi.mock("@/hooks/store/user", () => ({
  useUserPermissions: () => ({
    allowPermissions: () => true,
  }),
}));

vi.mock("@/hooks/use-navigation-preferences", () => ({
  useProjectNavigationPreferences: () => ({
    preferences: {
      showLimitedProjects: mocks.showLimitedProjects,
      limitedProjectsCount: mocks.limitedProjectsCount,
    },
  }),
}));

vi.mock("@/hooks/store/use-app-theme", () => ({
  useAppTheme: () => ({
    isExtendedProjectSidebarOpened: false,
    toggleExtendedProjectSidebar: mocks.toggleExtendedProjectSidebar,
  }),
}));

vi.mock("@/hooks/store/use-project", () => ({
  useProject: () => ({
    loader: "loaded",
    joinedProjectIds: mocks.joinedProjectIds,
    getPartialProjectById: (id: string) => mocks.projectsById[id],
    updateProjectView: mocks.updateProjectView,
  }),
}));

vi.mock("@/components/workspace/sidebar/projects-list-item", () => ({
  SidebarProjectsListItem: (props: { projectId: string; disableDrag?: boolean; disableDrop?: boolean }) => {
    const project = mocks.projectsById[props.projectId];
    return (
      <div
        data-testid={`project-row-${props.projectId}`}
        data-disable-drag={String(Boolean(props.disableDrag))}
        data-disable-drop={String(Boolean(props.disableDrop))}
      >
        {project?.name} ({project?.identifier})
      </div>
    );
  },
}));

describe("SidebarProjectsList quick filter", () => {
  beforeEach(() => {
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, String(value)),
      removeItem: (key: string) => storage.delete(key),
      clear: () => storage.clear(),
    });
    mocks.showLimitedProjects = true;
    mocks.limitedProjectsCount = 2;
    mocks.projectsById = {
      "p-1": { id: "p-1", name: "Core Engineering", identifier: "CORE" } as TProject,
      "p-2": { id: "p-2", name: "Design System", identifier: "DSGN" } as TProject,
      "p-3": { id: "p-3", name: "有数研发平台", identifier: "HSDEV" } as TProject,
      "p-4": { id: "p-4", name: "Platform Gateway", identifier: "PLAT" } as TProject,
    };
    mocks.joinedProjectIds = ["p-1", "p-2", "p-3", "p-4"];
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("hides filter toggle when there are 0 joined projects", () => {
    mocks.joinedProjectIds = [];
    render(<SidebarProjectsList />);
    expect(screen.queryByRole("button", { name: "Filter projects" })).toBeNull();
  });

  it("expands filter input, filters all joined projects including folded Chinese & identifier matches, disables drag/drop, shows empty state, and collapses on Esc/clear", () => {
    render(<SidebarProjectsList />);

    // Initially limited to 2 projects and drag/drop enabled
    expect(screen.getByTestId("project-row-p-1").getAttribute("data-disable-drag")).toBe("false");
    expect(screen.getByTestId("project-row-p-2")).toBeTruthy();
    expect(screen.queryByTestId("project-row-p-3")).toBeNull();
    expect(screen.queryByTestId("project-row-p-4")).toBeNull();
    expect(document.getElementById("extended-project-sidebar-toggle")).not.toBeNull();

    // Click magnifying glass button -> opens compact filter input
    const filterBtn = screen.getByRole("button", { name: "Filter projects" });
    fireEvent.click(filterBtn);
    const input = screen.getByPlaceholderText("Filter projects...");
    expect(document.activeElement).toBe(input);

    // Filter by Chinese substring matching folded project p-3
    fireEvent.change(input, { target: { value: "研发" } });
    expect(screen.getByTestId("project-row-p-3")).toBeTruthy();
    expect(screen.getByTestId("project-row-p-3").getAttribute("data-disable-drag")).toBe("true");
    expect(screen.getByTestId("project-row-p-3").getAttribute("data-disable-drop")).toBe("true");
    expect(screen.queryByTestId("project-row-p-1")).toBeNull();
    expect(document.getElementById("extended-project-sidebar-toggle")).toBeNull();

    // Filter by case-insensitive identifier matching folded project p-4
    fireEvent.change(input, { target: { value: "plat" } });
    expect(screen.getByTestId("project-row-p-4")).toBeTruthy();
    expect(screen.getByTestId("project-row-p-4").getAttribute("data-disable-drag")).toBe("true");

    // Non-matching query displays compact empty state
    fireEvent.change(input, { target: { value: "nonexistent-xyz" } });
    expect(screen.getByRole("status").textContent).toContain("No matching projects");

    // Esc collapses filter and restores limited list + drag enabled
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByPlaceholderText("Filter projects...")).toBeNull();
    expect(screen.getByTestId("project-row-p-1").getAttribute("data-disable-drag")).toBe("false");
    expect(screen.queryByTestId("project-row-p-3")).toBeNull();

    // Re-open, filter, and click clear icon button -> collapses & clears
    fireEvent.click(screen.getByRole("button", { name: "Filter projects" }));
    const reopenedInput = screen.getByPlaceholderText("Filter projects...");
    fireEvent.change(reopenedInput, { target: { value: "core" } });
    expect(screen.getByTestId("project-row-p-1")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Clear project filter" }));
    expect(screen.queryByPlaceholderText("Filter projects...")).toBeNull();
    expect(screen.getByTestId("project-row-p-1").getAttribute("data-disable-drag")).toBe("false");
  });
});
