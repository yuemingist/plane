/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IIssueSLA } from "@plane/types";
import { deriveOverallSLAStatus } from "@/components/settings/projects/sla/sla-utils";
import { slaService } from "@/services/sla.service";
import { IssueSLASection } from "./sla-section";

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key, currentLocale: "en" }),
}));

function mountSection(slaStatus?: "pending" | "met" | "breached" | "cancelled" | null) {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
      <IssueSLASection workspaceSlug="team" projectId="proj" issueId="issue-1" slaStatus={slaStatus} />
    </SWRConfig>
  );
}

const breachedSLA: IIssueSLA = {
  started_at: "2026-11-30T10:00:00Z",
  priority: "high",
  policy_revision: 2,
  first_response: {
    due_at: "2026-11-30T14:00:00Z",
    finished_at: null,
    status: "breached",
    breached_at: "2026-11-30T14:01:00Z",
  },
  resolution: {
    due_at: "2026-12-01T10:00:00Z",
    finished_at: null,
    status: "pending",
    breached_at: null,
  },
};

const metSLA: IIssueSLA = {
  started_at: "2026-11-30T10:00:00Z",
  priority: "medium",
  policy_revision: 1,
  first_response: {
    due_at: "2026-11-30T14:00:00Z",
    finished_at: "2026-11-30T12:00:00Z",
    status: "met",
    breached_at: null,
  },
  resolution: {
    due_at: null,
    finished_at: null,
    status: "not_applicable",
    breached_at: null,
  },
};

describe("IssueSLASection", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("derives overall SLA status matching backend precedence", () => {
    expect(deriveOverallSLAStatus(breachedSLA)).toBe("breached");
    expect(deriveOverallSLAStatus(metSLA)).toBe("met");
    expect(
      deriveOverallSLAStatus({
        ...metSLA,
        first_response: { ...metSLA.first_response, status: "cancelled" },
      })
    ).toBe("cancelled");
  });

  it("renders nothing when SLA is null", async () => {
    const getSpy = vi.spyOn(slaService, "getIssueSLA").mockResolvedValue({ sla: null });
    const { container } = mountSection();

    await waitFor(() => expect(getSpy).toHaveBeenCalledTimes(1));
    expect(container.firstChild).toBeNull();
  });

  it("renders overall status badge and clock rows including due_at and breached_at", async () => {
    vi.spyOn(slaService, "getIssueSLA").mockResolvedValue({ sla: breachedSLA });
    mountSection();

    expect(await screen.findByRole("button", { name: "issue_sla.title" })).toBeTruthy();
    expect(screen.getAllByText("issue_sla.statuses.breached")).toHaveLength(2);
    expect(screen.getByText("issue_sla.statuses.pending")).toBeTruthy();
    expect(screen.getByText("issue_sla.first_response")).toBeTruthy();
    expect(screen.getByText("issue_sla.resolution")).toBeTruthy();
    expect(screen.getAllByText("issue_sla.due_at")).toHaveLength(2);
    expect(screen.getByText("issue_sla.breached_at")).toBeTruthy();
  });

  it("renders cancelled and met statuses cleanly", async () => {
    vi.spyOn(slaService, "getIssueSLA").mockResolvedValue({
      sla: {
        ...metSLA,
        resolution: { due_at: null, finished_at: null, status: "cancelled", breached_at: null },
      },
    });
    mountSection("cancelled");

    expect(await screen.findAllByText("issue_sla.statuses.cancelled")).toHaveLength(2);
    expect(screen.getByText("issue_sla.statuses.met")).toBeTruthy();
    expect(screen.queryByText("issue_sla.breached_at")).toBeNull();
  });
});
