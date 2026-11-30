/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QuickCapture } from "./quick-capture";

const mocks = vi.hoisted(() => ({
  createIssue: vi.fn(),
  setToast: vi.fn(),
  fetchTypes: vi.fn(async () => []),
  projects: {
    plain: { id: "plain", name: "Plain", is_issue_type_enabled: false },
    typed: { id: "typed", name: "Typed", is_issue_type_enabled: true },
    forbidden: { id: "forbidden", name: "Forbidden", is_issue_type_enabled: true },
  },
}));

vi.mock("@plane/i18n", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@plane/blocks/toast", () => ({ setToast: mocks.setToast }));
vi.mock("@/hooks/store/user", () => ({
  useUser: () => ({ data: { id: "user" }, projectsWithCreatePermissions: { plain: 15, typed: 20 } }),
}));
vi.mock("@/hooks/store/use-project", async () => {
  const { computedFn } = await import("mobx-utils");
  const getPartialProjectById = computedFn((id: keyof typeof mocks.projects) => mocks.projects[id], true);
  getPartialProjectById("plain");
  return {
    useProject: () => ({
      workspaceProjectIds: Object.keys(mocks.projects),
      getPartialProjectById,
    }),
  };
});
vi.mock("@/hooks/store/use-issues", () => ({ useIssues: () => ({ issues: { createIssue: mocks.createIssue } }) }));
vi.mock("@/hooks/store/use-issue-type", () => ({
  useIssueType: () => ({
    fetchProjectWorkItemTypes: mocks.fetchTypes,
    getActiveTypes: () => [
      { id: "task", name: "Task" },
      { id: "bug", name: "Bug" },
    ],
    getDefaultType: () => ({ id: "task" }),
  }),
}));

const key = "plane:quick-capture:user:team";

function mount(onClose = vi.fn()) {
  return render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      <QuickCapture workspaceSlug="team" onClose={onClose} />
    </SWRConfig>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (id: string) => values.get(id) ?? null,
    setItem: (id: string, value: string) => values.set(id, value),
  });
  mocks.createIssue.mockResolvedValue({ id: "created" });
});

afterEach(() => vi.unstubAllGlobals());

describe("QuickCapture", () => {
  it("uses the creation store, retains selection and clears the title for the next entry", async () => {
    window.localStorage.setItem(`${key}:project`, "typed");
    window.localStorage.setItem(`${key}:type:typed`, "bug");
    mount();
    const project = screen.getByLabelText<HTMLSelectElement>("common.project");
    const issueType = screen.getByLabelText<HTMLSelectElement>("work_item_types.label_lowercase");
    const title = screen.getByLabelText<HTMLInputElement>("issue.title.label");
    expect(project.value).toBe("typed");
    expect(issueType.value).toBe("bug");
    expect(screen.queryByRole("option", { name: "Forbidden" })).toBeNull();

    fireEvent.change(title, { target: { value: "  Reproduce issue  " } });
    await waitFor(() =>
      expect(screen.getByRole<HTMLButtonElement>("button", { name: "common.create" }).disabled).toBe(false)
    );
    fireEvent.submit(title.form!);
    await waitFor(() =>
      expect(mocks.createIssue).toHaveBeenCalledWith("team", "typed", {
        project_id: "typed",
        type_id: "bug",
        name: "Reproduce issue",
      })
    );
    await waitFor(() => expect(title.value).toBe(""));
    expect(mocks.setToast).toHaveBeenCalledWith(expect.objectContaining({ type: "success" }));
    expect(document.activeElement).toBe(title);
    expect(issueType.value).toBe("bug");
  });

  it("ignores an unavailable recent project and omits type for projects without work item types", async () => {
    window.localStorage.setItem(`${key}:project`, "forbidden");
    mount();
    expect(screen.queryByText("work_item_types.label_lowercase")).toBeNull();
    const title = screen.getByLabelText<HTMLInputElement>("issue.title.label");
    fireEvent.change(title, { target: { value: "Next task" } });
    fireEvent.submit(title.form!);
    await waitFor(() => expect(window.localStorage.getItem(`${key}:project`)).toBe("plain"));
    expect(mocks.createIssue).toHaveBeenCalledWith("team", "plain", { project_id: "plain", name: "Next task" });
    expect(mocks.fetchTypes).not.toHaveBeenCalled();
  });

  it("requests closing the dialog on Escape", async () => {
    const close = vi.fn();
    mount(close);
    fireEvent.keyDown(screen.getByLabelText("issue.title.label"), { key: "Escape" });
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  });
});
