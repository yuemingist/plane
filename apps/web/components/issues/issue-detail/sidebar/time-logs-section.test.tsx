/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { AxiosHeaders } from "axios";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { format } from "date-fns";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { issueTimeLogService } from "@/services/issue/issue-time-log.service";
import type { TIssueTimeLog } from "@/services/issue/issue-time-log.service";
import { TimeLogsSection } from "./time-logs-section";

const context = vi.hoisted(() => ({ enabled: true, admin: false }));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key, currentLocale: "en" }),
}));

vi.mock("@/hooks/store/use-project", () => ({
  useProject: () => ({ getProjectById: () => ({ is_time_tracking_enabled: context.enabled }) }),
}));

vi.mock("@/hooks/store/use-member", () => ({
  useMember: () => ({ getUserDetails: (id: string) => ({ display_name: id === "me" ? "Ada" : "Lin" }) }),
}));

vi.mock("@/hooks/store/user", () => ({
  useUser: () => ({ data: { id: "me" } }),
  useUserPermissions: () => ({ allowPermissions: () => context.admin }),
}));

const path = "/api/workspaces/team/projects/proj/work-items/item/issue-time-logs/";
const mine: TIssueTimeLog = {
  id: "mine",
  duration_minutes: 30,
  date: "2026-05-01",
  description: "Review",
  created_by: "me",
  created_at: "",
};
const other: TIssueTimeLog = { ...mine, id: "other", created_by: "another", description: "Planning" };

function mount() {
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
      <TimeLogsSection workspaceSlug="team" projectId="proj" issueId="item" disabled={false} />
    </SWRConfig>
  );
}

function mockGet(entries: TIssueTimeLog[], total = 0) {
  return vi.spyOn(issueTimeLogService, "get").mockImplementation(
    async (url) =>
      ({
        data: url === path ? entries : { total_minutes: total, by_day: [], by_member: [] },
      }) as Awaited<ReturnType<typeof issueTimeLogService.get>>
  );
}

beforeEach(() => {
  context.enabled = true;
  context.admin = false;
});

afterEach(() => vi.restoreAllMocks());

describe("TimeLogsSection", () => {
  it("does not fetch or render when time tracking is disabled", () => {
    context.enabled = false;
    const get = mockGet([]);
    mount();
    expect(screen.queryByText("issue.time_logs.title")).toBeNull();
    expect(get).not.toHaveBeenCalled();
  });

  it("shows an empty state and reads both frozen endpoints", async () => {
    const get = mockGet([]);
    mount();
    expect(await screen.findByText("issue.time_logs.empty")).toBeTruthy();
    expect(get.mock.calls.map(([url]) => url)).toEqual([path, `${path}summary/`]);
    expect(screen.getByText("0m")).toBeTruthy();
  });

  it("renders entry metadata and the server subtotal, and only lets a member delete their own entry", async () => {
    mockGet([mine, other], 200);
    const remove = vi.spyOn(issueTimeLogService, "delete").mockResolvedValue({
      data: null,
      status: 204,
      statusText: "No Content",
      headers: {},
      config: { headers: new AxiosHeaders() },
    });
    mount();
    expect(await screen.findByText("Review")).toBeTruthy();
    expect(screen.getByText("Ada")).toBeTruthy();
    expect(screen.getByText("Lin")).toBeTruthy();
    expect(screen.getByText("3h 20m")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "common.delete" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith(`${path}mine/`));
    await waitFor(() =>
      expect(screen.getByRole<HTMLButtonElement>("button", { name: "common.delete" }).disabled).toBe(false)
    );
  });

  it("lets administrators delete another member's entry", async () => {
    context.admin = true;
    mockGet([other], 30);
    mount();
    expect(await screen.findByRole("button", { name: "common.delete" })).toBeTruthy();
  });

  it("posts the agreed payload with a date defaulting to today and refreshes the subtotal", async () => {
    const get = mockGet([]);
    const post = vi.spyOn(issueTimeLogService, "post").mockResolvedValue({
      data: null,
      status: 204,
      statusText: "No Content",
      headers: {},
      config: { headers: new AxiosHeaders() },
    });
    mount();
    await screen.findByText("issue.time_logs.empty");
    const form = screen.getByLabelText("issue.time_logs.minutes").closest("form");
    expect(form).not.toBeNull();
    const today = format(new Date(), "yyyy-MM-dd");
    expect(screen.getByLabelText<HTMLInputElement>("date").value).toBe(today);
    fireEvent.change(screen.getByLabelText("issue.time_logs.minutes"), { target: { value: "45" } });
    fireEvent.change(screen.getByLabelText("common.description"), { target: { value: "  Follow-up  " } });
    fireEvent.submit(form!);
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(path, { duration_minutes: 45, date: today, description: "Follow-up" })
    );
    await waitFor(() =>
      expect(get.mock.calls.map(([url]) => url)).toEqual([path, `${path}summary/`, path, `${path}summary/`])
    );
  });

  it("edits an entry inline via PATCH and refreshes entries and summary", async () => {
    const get = mockGet([mine], 30);
    const patch = vi.spyOn(issueTimeLogService, "patch").mockResolvedValue({
      data: { ...mine, duration_minutes: 75, description: "Updated review" },
      status: 200,
      statusText: "OK",
      headers: {},
      config: { headers: new AxiosHeaders() },
    });
    mount();
    expect(await screen.findByText("Review")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "edit" }));
    const editMinutesInputs = screen.getAllByLabelText("issue.time_logs.minutes");
    fireEvent.change(editMinutesInputs[0], { target: { value: "75" } });
    const editDescInputs = screen.getAllByLabelText("common.description");
    fireEvent.change(editDescInputs[0], { target: { value: "  Updated review  " } });
    fireEvent.click(screen.getByRole("button", { name: "save" }));

    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith(`${path}mine/`, {
        duration_minutes: 75,
        date: "2026-05-01",
        description: "Updated review",
      })
    );
    await waitFor(() =>
      expect(get.mock.calls.map(([url]) => url)).toEqual([path, `${path}summary/`, path, `${path}summary/`])
    );
  });
});
