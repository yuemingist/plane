/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IProjectSLAPolicy } from "@plane/types";
import { setToast } from "@plane/blocks/toast";
import { slaService } from "@/services/sla.service";
import { ProjectSLASettingsCard } from "./project-sla-card";
import { createDraftsFromPolicy, parseSLAHourInput, validateAndBuildSLAPolicyPayload } from "./sla-utils";

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params ? `${key}:${JSON.stringify(params)}` : key),
    currentLocale: "en",
  }),
}));

vi.mock("@plane/blocks/toast", () => ({
  setToast: vi.fn(),
}));

const samplePolicy: IProjectSLAPolicy = {
  enabled: true,
  revision: 3,
  targets: {
    urgent: { response_hours: 1, resolution_hours: 4 },
    high: { response_hours: 4, resolution_hours: null },
  },
};

function mountCard(isAdmin = true) {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
      <ProjectSLASettingsCard workspaceSlug="team" projectId="proj" isAdmin={isAdmin} />
    </SWRConfig>
  );
}

describe("SLA settings utils & card", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("parses valid integers (1..8760), allows blanks as null, and rejects invalid inputs", () => {
    expect(parseSLAHourInput("")).toEqual({ valid: true, value: null });
    expect(parseSLAHourInput("   ")).toEqual({ valid: true, value: null });
    expect(parseSLAHourInput("1")).toEqual({ valid: true, value: 1 });
    expect(parseSLAHourInput("8760")).toEqual({ valid: true, value: 8760 });
    expect(parseSLAHourInput("0")).toEqual({ valid: false, value: null });
    expect(parseSLAHourInput("-2")).toEqual({ valid: false, value: null });
    expect(parseSLAHourInput("1.5")).toEqual({ valid: false, value: null });
    expect(parseSLAHourInput("8761")).toEqual({ valid: false, value: null });
    expect(parseSLAHourInput("abc")).toEqual({ valid: false, value: null });

    const drafts = createDraftsFromPolicy(samplePolicy);
    expect(drafts.urgent).toEqual({ response_hours: "1", resolution_hours: "4" });
    expect(drafts.medium).toEqual({ response_hours: "", resolution_hours: "" });

    const validResult = validateAndBuildSLAPolicyPayload(true, drafts);
    expect(validResult.ok).toBe(true);
    if (validResult.ok) {
      expect(validResult.payload.targets.urgent).toEqual({ response_hours: 1, resolution_hours: 4 });
      expect(validResult.payload.targets.high).toEqual({ response_hours: 4, resolution_hours: null });
      expect(validResult.payload.targets.medium).toEqual({ response_hours: null, resolution_hours: null });
    }
  });

  it("prefills policy from GET and submits validated PUT payload with nulls for blanks", async () => {
    if (!globalThis.PointerEvent) {
      vi.stubGlobal("PointerEvent", MouseEvent);
    }
    vi.spyOn(slaService, "getProjectSLA").mockResolvedValue(samplePolicy);
    const updateSpy = vi.spyOn(slaService, "updateProjectSLA").mockResolvedValue({
      enabled: false,
      revision: 4,
      targets: {
        urgent: { response_hours: 2, resolution_hours: 4 },
        high: { response_hours: 4, resolution_hours: null },
        medium: { response_hours: null, resolution_hours: 24 },
        low: { response_hours: null, resolution_hours: null },
        none: { response_hours: null, resolution_hours: null },
      },
    });

    mountCard(true);

    const toggle = await screen.findByRole("switch", { name: "project_settings.sla.enable_label" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText('project_settings.sla.revision_badge:{"revision":3}')).toBeTruthy();

    const urgentResponse = screen.getByLabelText(
      "project_settings.sla.priorities.urgent - project_settings.sla.response_hours_column"
    ) as HTMLInputElement;
    expect(urgentResponse.value).toBe("1");

    const mediumResolution = screen.getByLabelText(
      "project_settings.sla.priorities.medium - project_settings.sla.resolution_hours_column"
    );

    fireEvent.click(toggle);
    fireEvent.change(urgentResponse, { target: { value: "2" } });
    fireEvent.change(mediumResolution, { target: { value: "24" } });
    fireEvent.click(screen.getByRole("button", { name: "common.save_changes" }));

    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledWith("team", "proj", {
        enabled: false,
        targets: {
          urgent: { response_hours: 2, resolution_hours: 4 },
          high: { response_hours: 4, resolution_hours: null },
          medium: { response_hours: null, resolution_hours: 24 },
          low: { response_hours: null, resolution_hours: null },
          none: { response_hours: null, resolution_hours: null },
        },
      });
    });

    await waitFor(() => {
      expect(screen.getByText('project_settings.sla.revision_badge:{"revision":4}')).toBeTruthy();
      expect(setToast).toHaveBeenCalledWith(
        expect.objectContaining({ type: "success", message: "project_settings.sla.save_success" })
      );
    });
  });

  it("blocks PUT and displays validation error when an hour value is invalid", async () => {
    vi.spyOn(slaService, "getProjectSLA").mockResolvedValue(samplePolicy);
    const updateSpy = vi.spyOn(slaService, "updateProjectSLA");

    mountCard(true);

    const lowResponse = await screen.findByLabelText(
      "project_settings.sla.priorities.low - project_settings.sla.response_hours_column"
    );
    fireEvent.change(lowResponse, { target: { value: "1.5" } });
    fireEvent.click(screen.getByRole("button", { name: "common.save_changes" }));

    expect(screen.getByRole("alert").textContent).toContain("project_settings.sla.hours_validation_error");
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it("renders read-only disabled controls and hides save for non-admin users", async () => {
    vi.spyOn(slaService, "getProjectSLA").mockResolvedValue(samplePolicy);

    mountCard(false);

    const toggle = await screen.findByRole("switch", {
      name: "project_settings.sla.enable_label",
    });
    expect(toggle.getAttribute("aria-disabled")).toBe("true");
    const urgentInput = screen.getByLabelText(
      "project_settings.sla.priorities.urgent - project_settings.sla.response_hours_column"
    ) as HTMLInputElement;
    expect(urgentInput.disabled).toBe(true);
    expect(screen.getByText("project_settings.sla.admin_only_hint")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "common.save_changes" })).toBeNull();
  });
});
