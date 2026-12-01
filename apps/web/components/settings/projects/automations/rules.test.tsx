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
});
