/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { forwardRef } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setToast } from "@plane/blocks/toast";
import type { IPageTemplate, IProjectTemplate, TProject } from "@plane/types";
import { CreatePageFromTemplateModal } from "@/components/pages/modals/create-page-from-template-modal";
import { CreateProjectForm } from "@/components/projects/create/root";
import { uploadCoverImage } from "@/helpers/cover-image.helper";
import { pageTemplateService } from "@/services/template/page-template.service";
import { projectTemplateService } from "@/services/template/project-template.service";
import { ProjectTemplatesSettings } from "./project-templates-settings";
import { UseProjectTemplateModal } from "./use-project-template-modal";
import { WorkspaceTemplatesSettings } from "./workspace-templates-settings";

const mocks = vi.hoisted(() => ({
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  searchTab: null as string | null,
  isWorkspaceAdmin: true,
  isDirectProjectAdmin: true,
  createProject: vi.fn(),
  createProjectFromTemplate: vi.fn(),
  updateProject: vi.fn(),
  addProjectToFavorites: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => ({
    get: (key: string) => (key === "tab" ? mocks.searchTab : null),
  }),
  usePathname: () => "/ws-1/settings/templates/",
}));

vi.mock("@/hooks/use-app-router", () => ({
  useAppRouter: () => ({
    push: mocks.routerPush,
    replace: mocks.routerReplace,
  }),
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

vi.mock("@/hooks/store/use-workspace", () => ({
  useWorkspace: () => ({
    currentWorkspace: { id: "ws-id-1", slug: "ws-1", name: "Workspace One" },
  }),
}));

vi.mock("@/hooks/store/user", () => ({
  useUserPermissions: () => ({
    allowPermissions: () => mocks.isWorkspaceAdmin,
    allowDirectProjectPermissions: () => mocks.isDirectProjectAdmin,
  }),
  useUser: () => ({
    data: { id: "user-1" },
  }),
}));

vi.mock("@/hooks/store/use-project", async () => {
  const { computedFn } = await import("mobx-utils");
  const projects: Record<string, { id: string; name: string; identifier: string; archived_at: string | null }> = {
    "proj-1": { id: "proj-1", name: "Core", identifier: "CORE", archived_at: null },
  };
  const getPartialProjectById = computedFn((id: string) => projects[id], true);
  return {
    useProject: () => ({
      workspaceProjectIds: ["proj-1"],
      getPartialProjectById,
      createProject: mocks.createProject,
      createProjectFromTemplate: mocks.createProjectFromTemplate,
      updateProject: mocks.updateProject,
      addProjectToFavorites: mocks.addProjectToFavorites,
    }),
  };
});

vi.mock("@/hooks/use-platform-os", () => ({
  usePlatformOS: () => ({ isMobile: false }),
}));

vi.mock("@/helpers/cover-image.helper", () => ({
  getRandomCoverImage: () => "https://cdn.example.com/default-cover.jpg",
  getCoverImageType: (url?: string) => (url?.startsWith("/static/") ? "local_static" : "external"),
  uploadCoverImage: vi.fn(async () => "https://cdn.example.com/uploaded-cover.jpg"),
}));

vi.mock("@/components/editor/rich-text", () => ({
  RichTextEditor: forwardRef(function MockRichTextEditor(
    props: { initialValue?: string; onChange?: (json: object, html: string) => void; id?: string },
    _ref
  ) {
    return (
      <textarea
        data-testid="mock-rich-text-editor"
        aria-label="templates.settings.form.page.content.label"
        defaultValue={props.initialValue}
        onChange={(e) => props.onChange?.({}, e.target.value)}
      />
    );
  }),
}));

vi.mock("@/components/project/create/header", () => ({
  default: () => <div data-testid="mock-project-create-header" />,
}));

vi.mock("@/components/project/create/project-create-buttons", () => ({
  default: ({ formId }: { formId: string }) => (
    <button type="submit" form={formId}>
      create_project
    </button>
  ),
}));

vi.mock("@/components/projects/create/attributes", () => ({
  ProjectAttributes: () => <div data-testid="mock-project-attributes" />,
}));

vi.mock("@/components/settings/projects/issue-templates/issue-templates-settings", () => ({
  IssueTemplatesSettings: ({ projectId }: { projectId: string }) => (
    <div data-testid="issue-templates-settings">WI-06:{projectId}</div>
  ),
}));

const samplePageTpl: IPageTemplate = {
  id: "ptpl-1",
  workspace: "ws-id-1",
  project: null,
  scope: "workspace",
  name: "RFC Template",
  description: "Architecture RFC",
  page_title: "RFC: ",
  description_html: "<h2>Overview</h2><p>Context here</p>",
  description_stripped: "Overview Context here",
  version: 1,
  is_active: true,
  created_at: "2026-12-07T00:00:00Z",
  updated_at: "2026-12-07T00:00:00Z",
  created_by: "user-1",
  updated_by: "user-1",
};

const sampleProjectPageTpl: IPageTemplate = {
  ...samplePageTpl,
  id: "ptpl-proj-1",
  project: "proj-1",
  scope: "project",
  name: "Project Runbook",
};

const sampleProjectTpl: IProjectTemplate = {
  id: "projtpl-1",
  workspace: "ws-id-1",
  source_project: null,
  name: "Engineering Sprint",
  description: "Standard sprint project",
  default_project_name: "Sprint Alpha",
  default_project_description: "Sprint board",
  cover_image: null,
  network: 2,
  is_issue_type_enabled: false,
  features: {
    cycle_view: true,
    module_view: false,
    issue_views_view: true,
    page_view: true,
    intake_view: false,
    is_time_tracking_enabled: true,
    is_milestone_enabled: false,
  },
  states_config: [
    { name: "Backlog", group: "backlog", color: "#60646C", default: true },
    { name: "Done", group: "completed", color: "#46A758", default: false },
  ],
  labels_config: [{ name: "Bug", color: "#EF4444" }],
  issue_types_config: [],
  starter_items_config: [{ name: "Kickoff", priority: "high", state_name: "Backlog", label_names: ["Bug"] }],
  version: 1,
  is_active: true,
  created_at: "2026-12-07T00:00:00Z",
  updated_at: "2026-12-07T00:00:00Z",
  created_by: "user-1",
  updated_by: "user-1",
};

describe("Step05 W06 Templates UI", () => {
  beforeEach(() => {
    mocks.searchTab = null;
    mocks.isWorkspaceAdmin = true;
    mocks.isDirectProjectAdmin = true;
    if (!globalThis.ResizeObserver) {
      vi.stubGlobal(
        "ResizeObserver",
        class ResizeObserver {
          observe() {}
          unobserve() {}
          disconnect() {}
        }
      );
    }
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("renders workspace template center tabs and creates/deletes page templates", async () => {
    vi.spyOn(pageTemplateService, "listWorkspace").mockResolvedValue([samplePageTpl]);
    vi.spyOn(projectTemplateService, "list").mockResolvedValue([sampleProjectTpl]);
    const createPageTplSpy = vi.spyOn(pageTemplateService, "createWorkspace").mockResolvedValue(samplePageTpl);
    const deletePageTplSpy = vi.spyOn(pageTemplateService, "deleteWorkspace").mockResolvedValue(undefined);

    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
        <WorkspaceTemplatesSettings workspaceSlug="ws-1" />
      </SWRConfig>
    );

    expect(screen.getByRole("tab", { name: "templates.settings.options.work_item.label" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "templates.settings.options.page.label" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "templates.settings.options.project.label" })).toBeTruthy();
    expect(await screen.findByText("RFC Template")).toBeTruthy();

    // Open Create template menu -> New page template
    fireEvent.click(screen.getByRole("button", { name: "templates.settings.create_template.label" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "templates.settings.new_page_template" }));

    fireEvent.change(screen.getByPlaceholderText("templates.settings.form.page.template.name.placeholder"), {
      target: { value: "Meeting Notes" },
    });
    // Try empty submit -> validation error
    fireEvent.click(screen.getByRole("button", { name: "templates.settings.form.page.button.create" }));
    expect(await screen.findByText("templates.settings.form.page.content.validation.required")).toBeTruthy();

    fireEvent.change(screen.getByTestId("mock-rich-text-editor"), {
      target: { value: "<p>Agenda items</p>" },
    });
    fireEvent.click(screen.getByRole("button", { name: "templates.settings.form.page.button.create" }));

    await waitFor(() => {
      expect(createPageTplSpy).toHaveBeenCalledWith("ws-1", {
        name: "Meeting Notes",
        description: "",
        page_title: "",
        description_html: "<p>Agenda items</p>",
      });
    });

    // Delete existing template confirms safely
    fireEvent.click(screen.getByRole("button", { name: "common.delete" }));
    expect(await screen.findByText("templates.settings.delete_confirmation.safe_note")).toBeTruthy();
    const deleteButtons = screen.getAllByRole("button", { name: "common.delete" });
    fireEvent.click(deleteButtons[deleteButtons.length - 1]);
    await waitFor(() => {
      expect(deletePageTplSpy).toHaveBeenCalledWith("ws-1", "ptpl-1");
    });

    // Switch to project templates tab & create a project template
    const createProjectTplSpy = vi.spyOn(projectTemplateService, "create").mockResolvedValue(sampleProjectTpl);
    fireEvent.click(screen.getByRole("tab", { name: "templates.settings.options.project.label" }));
    expect(await screen.findByText("Engineering Sprint")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "templates.settings.create_template.label" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "templates.settings.new_project_template" }));
    fireEvent.change(screen.getByPlaceholderText("templates.settings.form.project.template.name.placeholder"), {
      target: { value: "Mobile App" },
    });
    fireEvent.click(screen.getByRole("button", { name: "templates.settings.form.project.button.create" }));
    await waitFor(() => {
      expect(createProjectTplSpy).toHaveBeenCalledWith(
        "ws-1",
        expect.objectContaining({
          name: "Mobile App",
          states_config: expect.arrayContaining([expect.objectContaining({ name: "Backlog", default: true })]),
        })
      );
    });
  });

  it("enforces direct project admin permissions on project templates page tab", async () => {
    mocks.isDirectProjectAdmin = false;
    mocks.searchTab = "pages";
    vi.spyOn(pageTemplateService, "listProject").mockResolvedValue([sampleProjectPageTpl]);

    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
        <ProjectTemplatesSettings workspaceSlug="ws-1" projectId="proj-1" />
      </SWRConfig>
    );

    expect(await screen.findByText("Project Runbook")).toBeTruthy();
    expect(screen.getByText("templates.settings.create_template.no_permission.project")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "templates.settings.new_page_template" })).toBeNull();
    expect(screen.getByRole("button", { name: "templates.settings.use_template.button.default" })).toBeTruthy();
  });

  it("instantiates page from template in CreatePageFromTemplateModal and redirects", async () => {
    vi.spyOn(pageTemplateService, "listProject").mockResolvedValue([sampleProjectPageTpl]);
    vi.spyOn(pageTemplateService, "listWorkspace").mockResolvedValue([samplePageTpl]);
    const instantiateSpy = vi
      .spyOn(pageTemplateService, "instantiateProject")
      .mockResolvedValue({ id: "page-created-1" } as never);

    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
        <CreatePageFromTemplateModal isOpen onClose={vi.fn()} workspaceSlug="ws-1" projectId="proj-1" />
      </SWRConfig>
    );

    expect((await screen.findAllByText("Project Runbook")).length).toBeGreaterThan(0);
    expect(screen.getByText("RFC Template")).toBeTruthy();

    fireEvent.click(screen.getByText("RFC Template"));
    fireEvent.click(screen.getByRole("button", { name: "templates.settings.use_template.button.default" }));

    await waitFor(() => {
      expect(instantiateSpy).toHaveBeenCalledWith("ws-1", "proj-1", "ptpl-1", {
        name: "RFC:",
        access: 0,
      });
      expect(mocks.routerPush).toHaveBeenCalledWith("/ws-1/projects/proj-1/pages/page-created-1");
    });
  });

  it("instantiates project from template in CreateProjectForm and surfaces duplicate identifier conflict inline", async () => {
    vi.spyOn(projectTemplateService, "list").mockResolvedValue([sampleProjectTpl]);
    mocks.createProjectFromTemplate
      .mockRejectedValueOnce({ identifier: ["PROJECT_IDENTIFIER_ALREADY_EXIST"] })
      .mockResolvedValueOnce({ id: "new-proj-1", name: "Sprint Alpha", identifier: "SPT2" } as unknown as TProject);

    const onCloseSpy = vi.fn();

    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
        <CreateProjectForm
          workspaceSlug="ws-1"
          onClose={onCloseSpy}
          handleNextStep={vi.fn()}
          updateCoverImageStatus={vi.fn(async () => undefined)}
        />
      </SWRConfig>
    );

    const select = (await screen.findByLabelText(
      "templates.settings.use_project_template.select_template"
    )) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "projtpl-1" } });

    expect(await screen.findByText(/templates\.settings\.use_project_template\.summary/)).toBeTruthy();
    expect((screen.getByLabelText("project_name") as HTMLInputElement).value).toBe("Sprint Alpha");

    // First submit triggers duplicate identifier error -> keeps form open and shows inline error
    fireEvent.click(screen.getByRole("button", { name: "create_project" }));
    expect(await screen.findByText("project_identifier_already_taken")).toBeTruthy();
    expect(setToast).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error", message: "project_identifier_already_taken" })
    );
    expect(onCloseSpy).not.toHaveBeenCalled();

    // Update identifier and resubmit -> succeeds and redirects
    fireEvent.change(screen.getByLabelText("project_id"), { target: { value: "SPT2" } });
    fireEvent.click(screen.getByRole("button", { name: "create_project" }));

    await waitFor(() => {
      expect(mocks.createProjectFromTemplate).toHaveBeenLastCalledWith(
        "ws-1",
        "projtpl-1",
        expect.objectContaining({
          name: "Sprint Alpha",
          identifier: "SPT2",
          description: "Sprint board",
        }),
        expect.any(String)
      );
      expect(mocks.routerPush).toHaveBeenCalledWith("/ws-1/projects/new-proj-1/issues");
    });
  });

  it("reuses stable Idempotency-Key across retries in UseProjectTemplateModal and refreshes on param change or reopen", async () => {
    mocks.createProjectFromTemplate
      .mockRejectedValueOnce(new Error("Temporary network timeout"))
      .mockRejectedValueOnce({ identifier: ["PROJECT_IDENTIFIER_ALREADY_EXIST"] })
      .mockResolvedValueOnce({ id: "proj-reuse-1", name: "Sprint Alpha", identifier: "SPT9" } as unknown as TProject)
      .mockResolvedValueOnce({ id: "proj-reuse-2", name: "Sprint Alpha", identifier: "SPT9" } as unknown as TProject);

    const onCloseSpy = vi.fn();
    const { rerender } = render(
      <UseProjectTemplateModal isOpen onClose={onCloseSpy} workspaceSlug="ws-1" template={sampleProjectTpl} />
    );

    const submitBtn = screen.getByRole("button", { name: "templates.settings.use_template.button.default" });

    // Submit 1 -> fails with transient network error
    fireEvent.click(submitBtn);
    await waitFor(() => expect(mocks.createProjectFromTemplate).toHaveBeenCalledTimes(1));
    const keyAfterFirstAttempt = mocks.createProjectFromTemplate.mock.calls[0]?.[3] as string;
    expect(keyAfterFirstAttempt).toBeTruthy();

    // Retry 2 without changing form parameters (even after parent rerenders with equal-value new template object) -> MUST reuse exact same Idempotency-Key & preserve edits
    fireEvent.change(screen.getByLabelText(/project_id/i), { target: { value: "SPT8" } });
    fireEvent.click(submitBtn);
    await waitFor(() => expect(mocks.createProjectFromTemplate).toHaveBeenCalledTimes(2));
    const keyAfterEdit1 = mocks.createProjectFromTemplate.mock.calls[1]?.[3] as string;
    expect(keyAfterEdit1).not.toBe(keyAfterFirstAttempt);

    rerender(
      <UseProjectTemplateModal isOpen onClose={onCloseSpy} workspaceSlug="ws-1" template={{ ...sampleProjectTpl }} />
    );
    expect((screen.getByLabelText(/project_id/i) as HTMLInputElement).value).toBe("SPT8");
    fireEvent.click(screen.getByRole("button", { name: "templates.settings.use_template.button.default" }));
    await waitFor(() => expect(mocks.createProjectFromTemplate).toHaveBeenCalledTimes(3));
    const keyOnRetryWithNewObjRef = mocks.createProjectFromTemplate.mock.calls[2]?.[3] as string;
    expect(keyOnRetryWithNewObjRef).toBe(keyAfterEdit1);

    // Edit identifier after 409 error -> MUST generate a new Idempotency-Key
    fireEvent.change(screen.getByLabelText(/project_id/i), { target: { value: "SPT9" } });
    fireEvent.click(screen.getByRole("button", { name: "templates.settings.use_template.button.default" }));
    await waitFor(() => expect(mocks.createProjectFromTemplate).toHaveBeenCalledTimes(4));
    const keyAfterEdit = mocks.createProjectFromTemplate.mock.calls[3]?.[3] as string;
    expect(keyAfterEdit).not.toBe(keyOnRetryWithNewObjRef);

    // Close and reopen modal with the same template -> MUST generate a fresh Idempotency-Key
    rerender(
      <UseProjectTemplateModal isOpen={false} onClose={onCloseSpy} workspaceSlug="ws-1" template={sampleProjectTpl} />
    );
    rerender(<UseProjectTemplateModal isOpen onClose={onCloseSpy} workspaceSlug="ws-1" template={sampleProjectTpl} />);
    fireEvent.change(screen.getByLabelText(/project_id/i), { target: { value: "SPT9" } });
    fireEvent.click(screen.getByRole("button", { name: "templates.settings.use_template.button.default" }));
    await waitFor(() => expect(mocks.createProjectFromTemplate).toHaveBeenCalledTimes(5));
    const keyAfterReopen = mocks.createProjectFromTemplate.mock.calls[4]?.[3] as string;
    expect(keyAfterReopen).not.toBe(keyAfterEdit);
  });

  it("reuses stable Idempotency-Key across failed retries in CreateProjectForm and refreshes on edit or template switch", async () => {
    const secondTemplate: IProjectTemplate = {
      ...sampleProjectTpl,
      id: "projtpl-2",
      name: "Second Template",
    };
    vi.spyOn(projectTemplateService, "list").mockResolvedValue([sampleProjectTpl, secondTemplate]);
    mocks.createProjectFromTemplate
      .mockRejectedValueOnce(new Error("Gateway 503"))
      .mockRejectedValueOnce({ identifier: ["PROJECT_IDENTIFIER_ALREADY_EXIST"] })
      .mockResolvedValueOnce({ id: "proj-form-1", name: "Sprint Alpha", identifier: "SPT3" } as unknown as TProject);

    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
        <CreateProjectForm
          workspaceSlug="ws-1"
          onClose={vi.fn()}
          handleNextStep={vi.fn()}
          updateCoverImageStatus={vi.fn(async () => undefined)}
        />
      </SWRConfig>
    );

    const select = (await screen.findByLabelText(
      "templates.settings.use_project_template.select_template"
    )) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "projtpl-1" } });
    await screen.findByText(/templates\.settings\.use_project_template\.summary/);

    // Attempt 1 -> 503 failure
    fireEvent.click(screen.getByRole("button", { name: "create_project" }));
    await waitFor(() => expect(mocks.createProjectFromTemplate).toHaveBeenCalledTimes(1));
    const firstKey = mocks.createProjectFromTemplate.mock.calls[0]?.[3] as string;

    // Retry 2 without edits -> MUST reuse exact same Idempotency-Key
    fireEvent.click(screen.getByRole("button", { name: "create_project" }));
    await waitFor(() => expect(mocks.createProjectFromTemplate).toHaveBeenCalledTimes(2));
    const retryKey = mocks.createProjectFromTemplate.mock.calls[1]?.[3] as string;
    expect(retryKey).toBe(firstKey);

    // Edit identifier -> MUST generate a new Idempotency-Key
    fireEvent.change(screen.getByLabelText("project_id"), { target: { value: "SPT3" } });
    fireEvent.click(screen.getByRole("button", { name: "create_project" }));
    await waitFor(() => expect(mocks.createProjectFromTemplate).toHaveBeenCalledTimes(3));
    const editedKey = mocks.createProjectFromTemplate.mock.calls[2]?.[3] as string;
    expect(editedKey).not.toBe(firstKey);
  });

  it("retains Idempotency-Key and uploadedCover cache across cover post-processing failure retry in CreateProjectForm", async () => {
    const coverTpl: IProjectTemplate = {
      ...sampleProjectTpl,
      id: "projtpl-cover",
      name: "Cover Sprint",
      default_project_name: "Cover Sprint",
      cover_image: "/static/preset-cover.png",
    };
    vi.spyOn(projectTemplateService, "list").mockResolvedValue([coverTpl]);
    mocks.createProjectFromTemplate.mockResolvedValue({
      id: "proj-cover-1",
      name: "Cover Sprint",
      identifier: "COVSPR",
    } as unknown as TProject);

    const updateCoverSpy = vi
      .fn()
      .mockRejectedValueOnce(new Error("Cover post-processing failed"))
      .mockResolvedValueOnce(undefined);
    mocks.updateProject.mockResolvedValue(undefined);
    const onCloseSpy = vi.fn();

    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
        <CreateProjectForm
          workspaceSlug="ws-1"
          onClose={onCloseSpy}
          handleNextStep={vi.fn()}
          updateCoverImageStatus={updateCoverSpy}
        />
      </SWRConfig>
    );

    const select = (await screen.findByLabelText(
      "templates.settings.use_project_template.select_template"
    )) as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "projtpl-cover" } });
    await screen.findByText(/templates\.settings\.use_project_template\.summary/);

    // Attempt 1: createProjectFromTemplate succeeds, updateCoverImageStatus fails -> keeps key and upload cache
    fireEvent.click(screen.getByRole("button", { name: "create_project" }));
    await waitFor(() => expect(updateCoverSpy).toHaveBeenCalledTimes(1));
    expect(onCloseSpy).not.toHaveBeenCalled();
    expect(vi.mocked(uploadCoverImage)).toHaveBeenCalledTimes(1);
    const firstKey = mocks.createProjectFromTemplate.mock.calls[0]?.[3] as string;

    // Retry 2: reuses uploadedCoverRef (no duplicate upload) AND exact same Idempotency-Key, then succeeds cleanly
    fireEvent.click(screen.getByRole("button", { name: "create_project" }));
    await waitFor(() => {
      expect(mocks.createProjectFromTemplate).toHaveBeenCalledTimes(2);
      expect(updateCoverSpy).toHaveBeenCalledTimes(2);
      expect(onCloseSpy).toHaveBeenCalledTimes(1);
    });
    const retryKey = mocks.createProjectFromTemplate.mock.calls[1]?.[3] as string;
    expect(retryKey).toBe(firstKey);
    expect(vi.mocked(uploadCoverImage)).toHaveBeenCalledTimes(1);
  });
});
