/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { AxiosHeaders } from "axios";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { WORK_ITEM_EXPORT_FILTERS } from "@plane/constants";
import type { IExportData, TWorkItemFilterExpression } from "@plane/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExportDownloadError } from "@/helpers/export-download.helper";
import { ProjectExportService } from "@/services/project/project-export.service";
import { ExportForm } from "./export-form";
import { PrevExports } from "./prev-exports";
import { SingleExport } from "./single-export";

const toastSpy = vi.hoisted(() => vi.fn());
const fetchStatesSpy = vi.hoisted(() => vi.fn(async () => []));
const fetchCyclesSpy = vi.hoisted(() => vi.fn(async () => []));
const fetchModulesSpy = vi.hoisted(() => vi.fn(async () => []));
const fetchLabelsSpy = vi.hoisted(() => vi.fn(async () => []));
const filterHocSpy = vi.hoisted(() => vi.fn());

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params?.code ? `${key}:${params.code}` : key),
    currentLocale: "en",
  }),
}));

vi.mock("@plane/blocks/toast", () => ({
  setToast: toastSpy,
}));

vi.mock("@/hooks/store/user", () => ({
  useUserPermissions: () => ({ allowPermissions: () => true }),
  useUser: () => ({
    data: { id: "u1" },
    canPerformAnyCreateAction: true,
    projectsWithCreatePermissions: { "p-member": 15 },
  }),
}));

vi.mock("@/hooks/store/use-project", () => ({
  useProject: () => ({
    workspaceProjectIds: ["p-member", "p-guest"],
    joinedProjectIds: ["p-member", "p-guest"],
    getProjectById: (id: string) => ({
      id,
      name: id,
      identifier: id.toUpperCase(),
      cycle_view: true,
      module_view: true,
    }),
  }),
}));

vi.mock("@/hooks/store/use-project-state", () => ({
  useProjectState: () => ({
    fetchWorkspaceStates: fetchStatesSpy,
    getProjectStateIds: (id: string) => [`state-${id}`],
  }),
}));

vi.mock("@/hooks/store/use-cycle", () => ({
  useCycle: () => ({
    fetchWorkspaceCycles: fetchCyclesSpy,
    getProjectCycleIds: (id: string) => [`cycle-${id}`],
  }),
}));

vi.mock("@/hooks/store/use-module", () => ({
  useModule: () => ({
    fetchWorkspaceModules: fetchModulesSpy,
    getProjectModuleIds: (id: string) => [`module-${id}`],
  }),
}));

vi.mock("@/hooks/store/use-label", () => ({
  useLabel: () => ({
    fetchWorkspaceLabels: fetchLabelsSpy,
  }),
}));

vi.mock("@/components/dropdowns/project/project-select", () => ({
  ProjectSelect: ({
    value,
    onChange,
    filterOption,
  }: {
    value: string[];
    onChange: (ids: string[]) => void;
    filterOption?: (id: string) => boolean;
  }) => (
    <select
      aria-label="workspace_settings.settings.exports.exporting_projects"
      value={value[0] ?? ""}
      onChange={(event) => onChange(event.target.value ? [event.target.value] : [])}
    >
      <option value="">All projects</option>
      {["p-member", "p-guest", "p-outside"]
        .filter((id) => (filterOption ? filterOption(id) : true))
        .map((id) => (
          <option key={id} value={id}>
            {id}
          </option>
        ))}
    </select>
  ),
}));

vi.mock("@/components/work-item-filters/filters-hoc/workspace-level", () => ({
  WorkspaceLevelWorkItemFiltersHOC: (props: {
    entityId?: string;
    filtersToShowByLayout: string[];
    projectIds?: string[];
    stateIds?: string[];
    cycleIds?: string[];
    moduleIds?: string[];
    updateFilters: (expr: TWorkItemFilterExpression) => void;
    children: (arg: { filter: { id: string } }) => React.ReactNode;
  }) => {
    filterHocSpy(props);
    return (
      <div data-testid="export-filters-hoc" data-entity-id={props.entityId}>
        <button
          type="button"
          onClick={() =>
            props.updateFilters({
              and: [{ state_group__in: ["started"] }, { created_at__range: ["2026-11-01", "2026-11-30"] }],
            } as TWorkItemFilterExpression)
          }
        >
          Apply sample rich filter
        </button>
        {props.children({ filter: { id: props.entityId ?? "temp" } })}
      </div>
    );
  },
}));

vi.mock("@/components/work-item-filters/filters-row", () => ({
  WorkItemFiltersRow: ({ variant }: { variant?: string }) => (
    <div data-testid="work-item-filters-row" data-variant={variant} />
  ),
}));

vi.mock("@/services/integrations", () => ({
  IntegrationService: class {
    async getExportsServicesList() {
      return {
        count: 1,
        total_pages: 1,
        next_cursor: "",
        prev_cursor: "",
        next_page_results: false,
        prev_page_results: false,
        extra_stats: null,
        results: [
          {
            id: "exp-1",
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            project: ["p-member"],
            provider: "xlsx",
            status: "queued",
            url: null,
            token: "",
            created_by: "u1",
            updated_by: "u1",
            initiated_by_detail: { id: "u1", display_name: "Ada", avatar_url: null } as never,
          },
        ],
      };
    }
  },
}));

afterEach(() => {
  vi.restoreAllMocks();
  toastSpy.mockReset();
  filterHocSpy.mockReset();
  fetchStatesSpy.mockClear();
  fetchCyclesSpy.mockClear();
  fetchModulesSpy.mockClear();
  fetchLabelsSpy.mockClear();
});

describe("R05 ExportForm rich_filters integration", () => {
  it("mounts WorkspaceLevelWorkItemFiltersHOC with whitelisted filters, scopes candidate metadata, resets session, and submits rich_filters", async () => {
    const postSpy = vi.spyOn(ProjectExportService.prototype, "post").mockResolvedValue({
      data: { message: "Queued", export_id: "exp-new", status: "queued" },
      status: 200,
      statusText: "OK",
      headers: {},
      config: { headers: new AxiosHeaders() },
    });
    const mutateServices = vi.fn();
    const onClose = vi.fn();

    const { rerender } = render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
        <ExportForm isOpen onClose={onClose} workspaceSlug="team" provider="xlsx" mutateServices={mutateServices} />
      </SWRConfig>
    );

    expect(screen.getByTestId("work-item-filters-row").getAttribute("data-variant")).toBe("modal");
    const initialCall = filterHocSpy.mock.calls.at(-1)?.[0];
    expect(initialCall.filtersToShowByLayout).toEqual(WORK_ITEM_EXPORT_FILTERS);
    expect(initialCall.filtersToShowByLayout).not.toContain("project_id");
    expect(initialCall.projectIds).toEqual(["p-member", "p-guest"]);
    expect(initialCall.stateIds).toEqual(["state-p-member", "state-p-guest"]);
    expect(initialCall.cycleIds).toEqual(["cycle-p-member", "cycle-p-guest"]);
    expect(initialCall.moduleIds).toEqual(["module-p-member", "module-p-guest"]);

    // Selecting a project narrows state/cycle/module candidate ids
    fireEvent.change(screen.getByLabelText("workspace_settings.settings.exports.exporting_projects"), {
      target: { value: "p-member" },
    });
    await waitFor(() => {
      const narrowedCall = filterHocSpy.mock.calls.at(-1)?.[0];
      expect(narrowedCall.projectIds).toEqual(["p-member"]);
      expect(narrowedCall.stateIds).toEqual(["state-p-member"]);
    });

    fireEvent.click(screen.getByRole("button", { name: "Apply sample rich filter" }));
    fireEvent.submit(screen.getByRole("button", { name: "export" }).closest("form")!);

    await waitFor(() =>
      expect(postSpy).toHaveBeenCalledWith("/api/workspaces/team/export-issues/", {
        provider: "xlsx",
        project: ["p-member"],
        multiple: false,
        rich_filters: {
          and: [{ state_group__in: ["started"] }, { created_at__range: ["2026-11-01", "2026-11-30"] }],
        },
      })
    );
    expect(mutateServices).toHaveBeenCalledTimes(1);

    // Closing unmounts filters HOC; reopening increments session id so MobX temporary filter store starts fresh
    rerender(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
        <ExportForm
          isOpen={false}
          onClose={onClose}
          workspaceSlug="team"
          provider={null}
          mutateServices={mutateServices}
        />
      </SWRConfig>
    );
    expect(screen.queryByTestId("export-filters-hoc")).toBeNull();

    rerender(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
        <ExportForm isOpen onClose={onClose} workspaceSlug="team" provider={null} mutateServices={mutateServices} />
      </SWRConfig>
    );
    const reopenedEntityId = screen.getByTestId("export-filters-hoc").getAttribute("data-entity-id");
    expect(reopenedEntityId).not.toBe(initialCall.entityId);
  });
});

describe("R05 SingleExport and PrevExports error/url handling", () => {
  const baseRow: IExportData = {
    id: "exp-1",
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    project: ["p-member"],
    provider: "csv",
    status: "completed",
    url: "/api/workspaces/team/export-issues/exp-1/download/",
    token: "",
    created_by: "u1",
    updated_by: "u1",
    initiated_by_detail: { id: "u1", display_name: "Ada", avatar_url: null } as never,
  };

  it("shows error_code on failed rows and disables download when url is null", () => {
    const { rerender } = render(
      <SingleExport
        service={{ ...baseRow, status: "failed", url: null, error_code: "result_too_large" }}
        refreshing={false}
      />
    );
    expect(screen.getByText("workspace_settings.settings.exports.errors.result_too_large")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "workspace_settings.settings.exports.download" })).toBeNull();

    rerender(<SingleExport service={{ ...baseRow, status: "completed", url: null }} refreshing={false} />);
    expect(screen.getByText("workspace_settings.settings.exports.reexport_required")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "workspace_settings.settings.exports.download" })).toBeNull();
  });

  it("handles authenticated download 410/404 errors with toast and refresh", async () => {
    const downloadSpy = vi
      .spyOn(ProjectExportService.prototype, "downloadExport")
      .mockRejectedValueOnce(new ExportDownloadError("Expired", 410))
      .mockRejectedValueOnce(new ExportDownloadError("Missing", 404));
    const onRefresh = vi.fn();

    render(<SingleExport service={baseRow} refreshing={false} onRefresh={onRefresh} />);

    fireEvent.click(screen.getByRole("button", { name: "workspace_settings.settings.exports.download" }));
    await waitFor(() =>
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({ message: "workspace_settings.settings.exports.download_errors.expired" })
      )
    );
    expect(onRefresh).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "workspace_settings.settings.exports.download" }));
    await waitFor(() =>
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({ message: "workspace_settings.settings.exports.download_errors.unavailable" })
      )
    );
    expect(downloadSpy).toHaveBeenCalledTimes(2);
  });

  it("renders queued export rows without download link in PrevExports", async () => {
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
        <PrevExports workspaceSlug="team" cursor="10:0:0" per_page={10} setCursor={vi.fn()} />
      </SWRConfig>
    );
    expect(await screen.findByText("queued")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "workspace_settings.settings.exports.download" })).toBeNull();
  });
});
