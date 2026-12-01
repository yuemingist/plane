/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect } from "react";
import type { UseFormGetValues, UseFormReset } from "react-hook-form";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EditorRefApi } from "@plane/editor";
import { setToast } from "@plane/blocks/toast";
import type { IIssueTemplate, TIssue } from "@plane/types";
import { IssueTemplateSelect } from "@/components/issues/issue-modal/components/template-select";
import { IssueModalProvider } from "@/components/issues/issue-modal/provider";
import { QuickCapture } from "@/components/issues/quick-capture";
import { useIssueModal } from "@/hooks/context/use-issue-modal";
import { issueTemplateService } from "@/services/issue/issue-template.service";
import { IssueTemplatesSettings } from "./issue-templates-settings";
import { buildTemplateInput, htmlToPlainText, isTemplateStaleError, plainTextToHtml } from "./template-utils";

const mocks = vi.hoisted(() => ({
  draftValues: {} as Record<string, unknown>,
  clearDraftValues: vi.fn(),
  setDraftValue: vi.fn((k: string, v: unknown) => {
    mocks.draftValues[k] = v;
  }),
  createIssue: vi.fn(async () => ({ id: "created-1" })),
  projects: {
    proj1: { id: "proj1", name: "Core", is_issue_type_enabled: true },
  } as Record<string, { id: string; name: string; is_issue_type_enabled: boolean }>,
  states: [
    { id: "state-todo", name: "Todo", is_triage: false },
    { id: "state-triage", name: "Triage", is_triage: true },
  ],
  labels: [{ id: "label-bug", name: "Bug" }],
  members: ["user-1"],
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key}:${JSON.stringify(params)}` : key),
    currentLocale: "en",
  }),
}));

vi.mock("@plane/blocks/toast", () => ({
  setToast: vi.fn(),
}));

vi.mock("@/hooks/store/use-project-state", () => ({
  useProjectState: () => ({
    getProjectStates: () => mocks.states,
    fetchProjectStates: vi.fn(async () => mocks.states),
  }),
}));

vi.mock("@/hooks/store/use-label", () => ({
  useLabel: () => ({
    getProjectLabels: () => mocks.labels,
    fetchProjectLabels: vi.fn(async () => mocks.labels),
  }),
}));

vi.mock("@/hooks/store/use-member", () => ({
  useMember: () => ({
    getUserDetails: (id: string) => ({ id, display_name: "Alice" }),
    project: {
      getProjectMemberIds: () => mocks.members,
      fetchProjectMembers: vi.fn(async () => undefined),
    },
  }),
}));

vi.mock("@/hooks/store/use-issue-property", () => ({
  useIssueProperty: () => ({
    draftValues: mocks.draftValues,
    clearDraftValues: mocks.clearDraftValues,
    setDraftValue: mocks.setDraftValue,
    saveIssuePropertyValues: vi.fn(async () => undefined),
  }),
}));

vi.mock("@/hooks/store/use-issue-type", () => ({
  useIssueType: () => ({
    fetchProjectWorkItemTypes: vi.fn(async () => []),
    getActiveTypes: () => [
      { id: "type-task", name: "Task" },
      { id: "type-bug", name: "Bug" },
    ],
    getDefaultType: () => ({ id: "type-task" }),
  }),
}));

vi.mock("@/hooks/store/use-project", async () => {
  const { computedFn } = await import("mobx-utils");
  const getPartialProjectById = computedFn((id: string) => mocks.projects[id], true);
  return {
    useProject: () => ({
      workspaceProjectIds: Object.keys(mocks.projects),
      getPartialProjectById,
      fetchProjectDetails: vi.fn(async () => mocks.projects.proj1),
    }),
  };
});

vi.mock("@/hooks/store/use-issues", () => ({
  useIssues: () => ({ issues: { createIssue: mocks.createIssue } }),
}));

vi.mock("@/hooks/store/user", () => ({
  useUser: () => ({ data: { id: "user-1" }, projectsWithCreatePermissions: { proj1: 20 } }),
}));

const sampleTemplate: IIssueTemplate = {
  id: "tpl-1",
  name: "Bug Report",
  description: "Report reproducible bugs",
  is_default: true,
  prefill: {
    name: "[Bug] ",
    description_html: "<p>Steps to reproduce</p>",
    state_id: "state-todo",
    priority: "high",
    label_ids: ["label-bug"],
    assignee_ids: ["user-1"],
  },
};

function IssueModalTemplateHarness({
  resetSpy,
  editorSpy,
}: {
  resetSpy: ReturnType<typeof vi.fn>;
  editorSpy: ReturnType<typeof vi.fn>;
}) {
  const { workItemTemplateId, handleTemplateChange } = useIssueModal();

  useEffect(() => {
    if (!workItemTemplateId) return;
    void handleTemplateChange({
      workspaceSlug: "ws-1",
      projectId: "proj1",
      getValues: (() => ({ project_id: "proj1", priority: "none" })) as unknown as UseFormGetValues<TIssue>,
      reset: resetSpy as unknown as UseFormReset<TIssue>,
      editorRef: { current: { setEditorValue: editorSpy } as unknown as EditorRefApi },
    });
  }, [editorSpy, handleTemplateChange, resetSpy, workItemTemplateId]);

  return <IssueTemplateSelect workspaceSlug="ws-1" projectId="proj1" />;
}

describe("issue templates UI", () => {
  beforeEach(() => {
    if (!globalThis.PointerEvent) {
      vi.stubGlobal("PointerEvent", MouseEvent);
    }
    mocks.draftValues = {};
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("converts template text/html and omits empty prefill fields", () => {
    expect(plainTextToHtml("Line 1\nLine 2")).toBe("<p>Line 1</p><p>Line 2</p>");
    expect(htmlToPlainText("<p>Line 1</p><p>Line 2</p>")).toBe("Line 1\nLine 2");
    expect(isTemplateStaleError({ code: "template_stale" })).toBe(true);

    const payload = buildTemplateInput(
      {
        name: "  Bug  ",
        description: "  Details  ",
        is_default: false,
        prefill_name: "",
        prefill_description: "   ",
        prefill_state_id: "",
        prefill_priority: "",
        prefill_label_ids: [],
        prefill_assignee_ids: [],
      },
      { type_id: "type-bug" }
    );

    expect(payload).toEqual({
      name: "Bug",
      description: "Details",
      is_default: false,
      prefill: { type_id: "type-bug" },
    });
  });

  it("renders settings list, supports create/edit/default/delete", async () => {
    const secondTemplate: IIssueTemplate = {
      id: "tpl-2",
      name: "Feature",
      description: "",
      is_default: false,
      prefill: { priority: "medium" },
    };
    vi.spyOn(issueTemplateService, "list").mockResolvedValue([sampleTemplate, secondTemplate]);
    const createSpy = vi.spyOn(issueTemplateService, "create").mockResolvedValue(secondTemplate);
    const updateSpy = vi
      .spyOn(issueTemplateService, "update")
      .mockResolvedValue({ ...secondTemplate, is_default: true });
    const deleteSpy = vi.spyOn(issueTemplateService, "deleteTemplate").mockResolvedValue(undefined);

    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
        <IssueTemplatesSettings workspaceSlug="ws-1" projectId="proj1" />
      </SWRConfig>
    );

    expect(await screen.findByText("Bug Report")).toBeTruthy();
    expect(screen.getByText("project_settings.issue_templates.default_badge")).toBeTruthy();
    expect(screen.getByText("Feature")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "project_settings.issue_templates.set_default" }));
    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith("ws-1", "proj1", "tpl-2", { is_default: true });
    });

    fireEvent.click(screen.getByRole("button", { name: "project_settings.issue_templates.new_template" }));
    fireEvent.change(screen.getByLabelText("project_settings.issue_templates.name_label"), {
      target: { value: "Incident" },
    });
    fireEvent.change(screen.getByLabelText("project_settings.issue_templates.prefill_state_label"), {
      target: { value: "state-todo" },
    });
    fireEvent.change(screen.getByLabelText("project_settings.issue_templates.prefill_priority_label"), {
      target: { value: "urgent" },
    });
    fireEvent.click(screen.getByRole("button", { name: "common.save_changes" }));

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith("ws-1", "proj1", {
        name: "Incident",
        description: "",
        is_default: false,
        prefill: {
          state_id: "state-todo",
          priority: "urgent",
        },
      });
    });

    const deleteButtons = screen.getAllByRole("button", { name: "common.delete" });
    fireEvent.click(deleteButtons[0]);
    await waitFor(() => {
      expect(deleteSpy).toHaveBeenCalledWith("ws-1", "proj1", "tpl-1");
    });
  });

  it("applies template prefill into create modal and shows stale error on 409", async () => {
    vi.spyOn(issueTemplateService, "list").mockResolvedValue([sampleTemplate]);
    const applySpy = vi
      .spyOn(issueTemplateService, "apply")
      .mockResolvedValueOnce({ template_id: "tpl-1", prefill: sampleTemplate.prefill })
      .mockRejectedValueOnce({ code: "template_stale" });

    const resetSpy = vi.fn();
    const editorSpy = vi.fn();

    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
        <IssueModalProvider dataForPreload={{ project_id: "proj1" }}>
          <IssueModalTemplateHarness resetSpy={resetSpy} editorSpy={editorSpy} />
        </IssueModalProvider>
      </SWRConfig>
    );

    const select = (await screen.findByLabelText("issue_templates.from_template")) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "tpl-1" } });

    await waitFor(() => {
      expect(applySpy).toHaveBeenCalledWith("ws-1", "proj1", "tpl-1");
      expect(resetSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "[Bug] ",
          priority: "high",
          state_id: "state-todo",
          label_ids: ["label-bug"],
          assignee_ids: ["user-1"],
        })
      );
      expect(editorSpy).toHaveBeenCalledWith("<p>Steps to reproduce</p>");
    });

    fireEvent.change(select, { target: { value: "" } });
    fireEvent.change(select, { target: { value: "tpl-1" } });
    await waitFor(() => {
      expect(setToast).toHaveBeenCalledWith(
        expect.objectContaining({ type: "error", message: "issue_templates.stale_error" })
      );
    });
  });

  it("prefills QuickCapture from template and sends template_id on create", async () => {
    vi.spyOn(issueTemplateService, "list").mockResolvedValue([sampleTemplate]);
    vi.spyOn(issueTemplateService, "apply").mockResolvedValue({
      template_id: "tpl-1",
      prefill: { ...sampleTemplate.prefill, type_id: "type-bug" },
    });

    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
        <QuickCapture workspaceSlug="ws-1" onClose={vi.fn()} />
      </SWRConfig>
    );

    const templateSelect = await screen.findByLabelText("issue_templates.from_template");
    fireEvent.change(templateSelect, { target: { value: "tpl-1" } });

    await waitFor(() => {
      expect((screen.getByLabelText("issue.title.label") as HTMLInputElement).value).toBe("[Bug] ");
      expect((screen.getByLabelText("work_item_types.label_lowercase") as HTMLSelectElement).value).toBe("type-bug");
    });

    fireEvent.click(screen.getByRole("button", { name: "common.create" }));
    await waitFor(() => {
      expect(mocks.createIssue).toHaveBeenCalledWith("ws-1", "proj1", {
        project_id: "proj1",
        name: "[Bug]",
        type_id: "type-bug",
        template_id: "tpl-1",
      });
    });
  });
});
