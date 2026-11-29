/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi } from "vitest";
import { EIssueFilterType } from "@plane/constants";
import { EIssueLayoutTypes } from "@plane/types";
import type { IIssueRootStore } from "../root.store";
import { ProjectIssuesFilter } from "./filter.store";

describe("ProjectIssuesFilter targetIssuesStoreKey", () => {
  it("projectEpics 筛选更新时应刷新 projectEpics 而非 projectIssues", async () => {
    const projectIssuesFetch = vi.fn();
    const projectIssuesClear = vi.fn();
    const projectEpicsFetch = vi.fn();
    const projectEpicsClear = vi.fn();

    const mockRootStore = {
      projectIssues: {
        fetchIssuesWithExistingPagination: projectIssuesFetch,
        clear: projectIssuesClear,
      },
      projectEpics: {
        fetchIssuesWithExistingPagination: projectEpicsFetch,
        clear: projectEpicsClear,
      },
    } as unknown as IIssueRootStore;

    const epicsFilter = new ProjectIssuesFilter(mockRootStore, "projectEpics");
    epicsFilter.projectService.updateProjectUserProperties = vi.fn().mockResolvedValue({});
    epicsFilter.filters["proj-1"] = {
      richFilters: {} as never,
      displayFilters: { layout: "list", group_by: "state" } as never,
      displayProperties: {} as never,
      kanbanFilters: { group_by: [], sub_group_by: [] },
    };

    await epicsFilter.updateFilterExpression("ws-1", "proj-1", {
      type: "condition",
      property: "state",
      operator: "in",
      value: ["state-1"],
    } as never);
    expect(projectEpicsFetch).toHaveBeenCalledTimes(1);
    expect(projectIssuesFetch).not.toHaveBeenCalled();

    await epicsFilter.updateFilters("ws-1", "proj-1", EIssueFilterType.DISPLAY_FILTERS, {
      layout: EIssueLayoutTypes.GANTT,
      order_by: "-updated_at",
    });
    expect(projectEpicsClear).toHaveBeenCalledWith(true);
    expect(projectEpicsFetch).toHaveBeenCalledTimes(2);
    expect(projectIssuesClear).not.toHaveBeenCalled();
    expect(projectIssuesFetch).not.toHaveBeenCalled();
  });
});
