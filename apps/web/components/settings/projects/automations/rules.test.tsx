/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { AxiosHeaders } from "axios";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scenarioAutomationService } from "@/services/project/scenario-automation.service";
import type { TAutomationRule } from "@/services/project/scenario-automation.service";
import { ProjectAutomationRules } from "./rules";

vi.mock("@plane/i18n", () => ({ useTranslation: () => ({ t: (key: string) => key, currentLocale: "en" }) }));
vi.mock("@/hooks/store/use-project-state", () => ({
  useProjectState: () => ({ fetchProjectStates: async () => [{ id: "done", name: "Done" }] }),
}));
vi.mock("@/hooks/store/use-label", () => ({
  useLabel: () => ({ fetchProjectLabels: async () => [{ id: "review", name: "Reviewed" }] }),
}));
vi.mock("@/hooks/store/use-issue-type", () => ({
  useIssueType: () => ({ fetchProjectWorkItemTypes: async () => [{ id: "bug", name: "Bug", is_active: true }] }),
}));
vi.mock("@/hooks/store/use-issue-property", () => ({
  useIssueProperty: () => ({
    fetchProjectProperties: async () => [
      {
        id: "impact",
        name: "Impact",
        property_type: "option",
        is_active: true,
        settings: { options: [{ id: "high", name: "High" }] },
      },
    ],
  }),
}));

const path = "/api/workspaces/team/projects/project/automations/";
const rule: TAutomationRule = {
  id: "rule-1",
  name: "Review done",
  enabled: true,
  trigger: { state_id: "done" },
  condition: { issue_type_id: null },
  actions: [{ type: "add_label", label_id: "review" }],
  created_at: "2026-05-01T00:00:00Z",
};

const response = (data: unknown) => ({
  data,
  status: 200,
  statusText: "OK",
  headers: {},
  config: { headers: new AxiosHeaders() },
});

function mount() {
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
      <ProjectAutomationRules workspaceSlug="team" projectId="project" isIssueTypeEnabled />
    </SWRConfig>
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("project automations", () => {
  it("renders names, trigger, actions and enable state, then fetches a rule's run history", async () => {
    const get = vi.spyOn(scenarioAutomationService, "get").mockImplementation(async (url) =>
      response(
        url === path
          ? [rule]
          : [
              {
                id: "run-1",
                issue_id: "issue-1",
                issue_name: "Fix query",
                status: "failed",
                actions_applied: ["add_label"],
                created_at: "2026-05-03T00:00:00Z",
              },
            ]
      )
    );
    mount();
    expect(await screen.findByText("Review done")).toBeTruthy();
    expect(await screen.findByText("automations.project_rules.trigger_state: Done")).toBeTruthy();
    expect(screen.getByText("automations.project_rules.add_label: Reviewed")).toBeTruthy();
    expect(screen.getByRole("switch", { name: "common.enabled: Review done" }).getAttribute("aria-checked")).toBe(
      "true"
    );
    fireEvent.click(screen.getByRole("button", { name: "automations.project_rules.run_history" }));
    expect(await screen.findByText("Fix query")).toBeTruthy();
    expect(screen.getByText("automations.project_rules.run_failed")).toBeTruthy();
    expect(get).toHaveBeenCalledWith(`${path}rule-1/runs/`);
  });

  it("creates a rule using the frozen trigger, condition and action structure", async () => {
    vi.spyOn(scenarioAutomationService, "get").mockResolvedValue(response([]));
    const post = vi.spyOn(scenarioAutomationService, "post").mockResolvedValue(response(rule));
    mount();
    const create = screen.getByRole<HTMLButtonElement>("button", { name: "automations.settings.create_automation" });
    await waitFor(() => expect(create.disabled).toBe(false));
    fireEvent.click(create);
    const form = screen.getByRole("dialog");
    const scope = within(form);
    fireEvent.change(scope.getByLabelText("common.name"), { target: { value: "  Mark ready  " } });
    fireEvent.change(scope.getByLabelText("automations.project_rules.trigger_state"), { target: { value: "done" } });
    fireEvent.change(scope.getByLabelText("work_item_types.label_lowercase"), { target: { value: "bug" } });
    fireEvent.change(scope.getByLabelText("automations.action.label"), { target: { value: "set_property" } });
    fireEvent.change(scope.getByLabelText("common.property"), { target: { value: "impact" } });
    fireEvent.change(scope.getByLabelText("automations.project_rules.option"), { target: { value: "high" } });
    const add = scope.getByRole("button", { name: "automations.action.add_action" });
    fireEvent.click(add);
    fireEvent.change(scope.getAllByLabelText("automations.action.label")[1], { target: { value: "add_label" } });
    fireEvent.change(scope.getByLabelText("common.labels"), { target: { value: "review" } });
    fireEvent.click(add);
    fireEvent.click(scope.getByRole("button", { name: "common.save" }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(path, {
        name: "Mark ready",
        enabled: true,
        trigger: { type: "state_changed", state_id: "done" },
        condition: { issue_type_id: "bug", priority: null },
        actions: [
          { type: "set_property", property_id: "impact", option_id: "high" },
          { type: "add_label", label_id: "review" },
          { type: "notify_assignees" },
        ],
      })
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("supports issue_created and assignee_changed triggers with AND conditions, and renders v2 rule summaries", async () => {
    const createdRule: TAutomationRule = {
      id: "rule-2",
      name: "Triage urgent bugs",
      enabled: true,
      trigger: { type: "issue_created" },
      condition: { issue_type_id: "bug", priority: "urgent" },
      actions: [{ type: "add_label", label_id: "review" }],
      created_at: "2026-05-02T00:00:00Z",
    };
    const assigneeRule: TAutomationRule = {
      id: "rule-3",
      name: "Ping owner",
      enabled: true,
      trigger: { type: "assignee_changed" },
      condition: { issue_type_id: null, priority: "high" },
      actions: [{ type: "notify_assignees" }],
      created_at: "2026-05-03T00:00:00Z",
    };

    vi.spyOn(scenarioAutomationService, "get").mockResolvedValue(response([createdRule, assigneeRule]));
    const post = vi.spyOn(scenarioAutomationService, "post").mockResolvedValue(response(createdRule));
    mount();

    expect(
      await screen.findByText(
        "automations.project_rules.trigger_type: automations.project_rules.trigger_types.issue_created"
      )
    ).toBeTruthy();
    expect(screen.getByText("work_item_types.label_lowercase: Bug · priority: urgent")).toBeTruthy();
    expect(
      screen.getByText(
        "automations.project_rules.trigger_type: automations.project_rules.trigger_types.assignee_changed"
      )
    ).toBeTruthy();
    expect(screen.getByText("priority: high")).toBeTruthy();

    const create = screen.getByRole<HTMLButtonElement>("button", { name: "automations.settings.create_automation" });
    await waitFor(() => expect(create.disabled).toBe(false));
    fireEvent.click(create);

    const scope = within(screen.getByRole("dialog"));
    fireEvent.change(scope.getByLabelText("common.name"), { target: { value: "Escalation" } });
    fireEvent.change(scope.getByLabelText("automations.project_rules.trigger_type"), {
      target: { value: "issue_created" },
    });
    expect(scope.queryByLabelText("automations.project_rules.trigger_state")).toBeNull();
    fireEvent.change(scope.getByLabelText("work_item_types.label_lowercase"), { target: { value: "bug" } });
    fireEvent.change(scope.getByLabelText("priority"), { target: { value: "urgent" } });
    fireEvent.click(scope.getByRole("button", { name: "common.save" }));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(path, {
        name: "Escalation",
        enabled: true,
        trigger: { type: "issue_created" },
        condition: { issue_type_id: "bug", priority: "urgent" },
        actions: [{ type: "notify_assignees" }],
      })
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("preserves state_changed values when editing a legacy rule and switches cleanly to assignee_changed", async () => {
    vi.spyOn(scenarioAutomationService, "get").mockResolvedValue(response([rule]));
    const patch = vi.spyOn(scenarioAutomationService, "patch").mockResolvedValue(
      response({
        ...rule,
        trigger: { type: "assignee_changed" },
        condition: { issue_type_id: null, priority: "medium" },
      })
    );
    mount();

    const editButton = await screen.findByRole("button", { name: "common.edit" });
    await waitFor(() => expect((editButton as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(editButton);

    const scope = within(screen.getByRole("dialog"));
    expect((scope.getByLabelText("automations.project_rules.trigger_type") as HTMLSelectElement).value).toBe(
      "state_changed"
    );
    expect((scope.getByLabelText("automations.project_rules.trigger_state") as HTMLSelectElement).value).toBe("done");

    fireEvent.change(scope.getByLabelText("automations.project_rules.trigger_type"), {
      target: { value: "assignee_changed" },
    });
    expect(scope.queryByLabelText("automations.project_rules.trigger_state")).toBeNull();
    fireEvent.change(scope.getByLabelText("priority"), { target: { value: "medium" } });
    fireEvent.click(scope.getByRole("button", { name: "common.save" }));

    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith(`${path}rule-1/`, {
        name: "Review done",
        enabled: true,
        trigger: { type: "assignee_changed" },
        condition: { issue_type_id: null, priority: "medium" },
        actions: [{ type: "add_label", label_id: "review" }],
      })
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("PATCHes only enabled when toggled and deletes only after confirmation", async () => {
    if (!window.PointerEvent) vi.stubGlobal("PointerEvent", window.MouseEvent);
    vi.spyOn(scenarioAutomationService, "get").mockResolvedValue(response([rule]));
    const patch = vi.spyOn(scenarioAutomationService, "patch").mockResolvedValue(response({ ...rule, enabled: false }));
    const remove = vi.spyOn(scenarioAutomationService, "delete").mockResolvedValue(response(null));
    mount();
    fireEvent.click(await screen.findByRole("switch", { name: "common.enabled: Review done" }));
    await waitFor(() => expect(patch).toHaveBeenCalledWith(`${path}rule-1/`, { enabled: false }));
    fireEvent.click(screen.getByRole("button", { name: "common.delete" }));
    const confirmation = within(screen.getByRole("dialog"));
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(confirmation.getByRole("button", { name: "common.delete" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith(`${path}rule-1/`));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("supports comment_created trigger without state_id in create and edit flows", async () => {
    const commentRule: TAutomationRule = {
      id: "rule-comment",
      name: "Label on comment",
      enabled: true,
      trigger: { type: "comment_created" },
      condition: { issue_type_id: null, priority: "high" },
      actions: [{ type: "add_label", label_id: "review" }],
      created_at: "2026-12-02T00:00:00Z",
    };

    vi.spyOn(scenarioAutomationService, "get").mockResolvedValue(response([rule]));
    const post = vi.spyOn(scenarioAutomationService, "post").mockResolvedValue(response(commentRule));
    const patch = vi.spyOn(scenarioAutomationService, "patch").mockResolvedValue(
      response({
        ...rule,
        trigger: { type: "comment_created" },
      })
    );
    mount();

    const create = screen.getByRole<HTMLButtonElement>("button", { name: "automations.settings.create_automation" });
    await waitFor(() => expect(create.disabled).toBe(false));
    fireEvent.click(create);

    const createScope = within(screen.getByRole("dialog"));
    fireEvent.change(createScope.getByLabelText("common.name"), { target: { value: "Comment rule" } });
    fireEvent.change(createScope.getByLabelText("automations.project_rules.trigger_type"), {
      target: { value: "comment_created" },
    });
    expect(createScope.queryByLabelText("automations.project_rules.trigger_state")).toBeNull();
    fireEvent.click(createScope.getByRole("button", { name: "common.save" }));

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(path, {
        name: "Comment rule",
        enabled: true,
        trigger: { type: "comment_created" },
        condition: { issue_type_id: null, priority: null },
        actions: [{ type: "notify_assignees" }],
      })
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const editButton = await screen.findByRole("button", { name: "common.edit" });
    fireEvent.click(editButton);
    const editScope = within(screen.getByRole("dialog"));
    fireEvent.change(editScope.getByLabelText("automations.project_rules.trigger_type"), {
      target: { value: "comment_created" },
    });
    expect(editScope.queryByLabelText("automations.project_rules.trigger_state")).toBeNull();
    fireEvent.click(editScope.getByRole("button", { name: "common.save" }));

    await waitFor(() =>
      expect(patch).toHaveBeenCalledWith(`${path}rule-1/`, {
        name: "Review done",
        enabled: true,
        trigger: { type: "comment_created" },
        condition: { issue_type_id: null, priority: null },
        actions: [{ type: "add_label", label_id: "review" }],
      })
    );
    expect(patch.mock.calls[0]?.[1]).not.toHaveProperty("trigger.state_id");
  });

  it("renders rule stats including true 0% / 0 ms and em-dash for null stats", async () => {
    const ruleWithStats: TAutomationRule = {
      id: "rule-stats",
      name: "Stats rule",
      enabled: true,
      trigger: { type: "comment_created" },
      condition: { issue_type_id: null },
      actions: [{ type: "notify_assignees" }],
      created_at: "2026-12-01T00:00:00Z",
      stats: {
        run_count: 3,
        success_count: 2,
        failure_count: 1,
        success_rate: 66.67,
        failure_rate: 33.33,
        avg_duration_ms: 18.5,
        last_run_status: "failed",
        last_run_at: "2026-12-02T06:11:00Z",
      },
    };
    const zeroMetricRule: TAutomationRule = {
      id: "rule-zero",
      name: "Zero metric rule",
      enabled: true,
      trigger: { type: "issue_created" },
      condition: { issue_type_id: null },
      actions: [{ type: "notify_assignees" }],
      created_at: "2026-12-01T00:00:00Z",
      stats: {
        run_count: 1,
        success_count: 0,
        failure_count: 1,
        success_rate: 0,
        failure_rate: 100,
        avg_duration_ms: 0,
        last_run_status: "failed",
        last_run_at: "2026-12-02T06:12:00Z",
      },
    };
    const emptyStatsRule: TAutomationRule = {
      id: "rule-empty",
      name: "Empty stats rule",
      enabled: true,
      trigger: { type: "assignee_changed" },
      condition: { issue_type_id: null },
      actions: [{ type: "notify_assignees" }],
      created_at: "2026-12-01T00:00:00Z",
      stats: {
        run_count: 0,
        success_count: 0,
        failure_count: 0,
        success_rate: null,
        failure_rate: null,
        avg_duration_ms: null,
        last_run_status: null,
        last_run_at: null,
      },
    };

    vi.spyOn(scenarioAutomationService, "get").mockResolvedValue(
      response([ruleWithStats, zeroMetricRule, emptyStatsRule])
    );
    mount();

    expect(await screen.findByText("Stats rule")).toBeTruthy();
    expect(screen.getByText("2 (66.67%)")).toBeTruthy();
    expect(screen.getByText("1 (33.33%)")).toBeTruthy();
    expect(screen.getByText("18.5 ms")).toBeTruthy();

    expect(screen.getByText("0 (0%)")).toBeTruthy();
    expect(screen.getByText("1 (100%)")).toBeTruthy();
    expect(screen.getByText("0 ms")).toBeTruthy();

    expect(screen.getAllByText("0 (—)").length).toBe(2);
    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(3);
  });

  it("displays run duration/finished_at and filters failed runs with a distinct SWR key", async () => {
    if (!window.PointerEvent) vi.stubGlobal("PointerEvent", window.MouseEvent);
    const get = vi.spyOn(scenarioAutomationService, "get").mockImplementation(async (url, config) => {
      if (url === path) return response([rule]);
      const params = (config as { params?: { status?: string } } | undefined)?.params;
      if (params?.status === "failed") {
        return response([
          {
            id: "run-failed",
            issue_id: "issue-2",
            issue_name: "Failed run item",
            status: "failed",
            actions_applied: [],
            created_at: "2026-12-02T06:10:00Z",
            finished_at: "2026-12-02T06:11:00Z",
            duration_ms: 0,
          },
        ]);
      }
      return response([
        {
          id: "run-all-1",
          issue_id: "issue-1",
          issue_name: "Succeeded run item",
          status: "succeeded",
          actions_applied: ["add_label"],
          created_at: "2026-12-02T06:00:00Z",
          finished_at: "2026-12-02T06:00:01Z",
          duration_ms: 18,
        },
        {
          id: "run-all-2",
          issue_id: "issue-3",
          issue_name: "Pending run item",
          status: "pending",
          actions_applied: [],
          created_at: "2026-12-02T06:05:00Z",
          finished_at: null,
          duration_ms: null,
        },
      ]);
    });

    mount();
    fireEvent.click(await screen.findByRole("button", { name: "automations.project_rules.run_history" }));

    expect(await screen.findByText("Succeeded run item")).toBeTruthy();
    expect(screen.getByText("Pending run item")).toBeTruthy();
    expect(screen.getByText("automations.project_rules.duration_label: 18 ms")).toBeTruthy();
    expect(screen.getByText("automations.project_rules.duration_label: —")).toBeTruthy();
    expect(screen.getByText(/automations\.project_rules\.finished_at_label/)).toBeTruthy();
    expect(get).toHaveBeenCalledWith(`${path}rule-1/runs/`);

    const failedSwitch = screen.getByRole("switch", { name: "automations.project_rules.only_failed" });
    fireEvent.click(failedSwitch);

    expect(await screen.findByText("Failed run item")).toBeTruthy();
    expect(screen.queryByText("Succeeded run item")).toBeNull();
    expect(screen.getByText("automations.project_rules.duration_label: 0 ms")).toBeTruthy();
    expect(get).toHaveBeenCalledWith(`${path}rule-1/runs/`, { params: { status: "failed" } });

    fireEvent.click(failedSwitch);
    expect(await screen.findByText("Succeeded run item")).toBeTruthy();
  });
});
