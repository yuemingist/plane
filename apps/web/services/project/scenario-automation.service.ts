/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
import type { TIssuePriorities } from "@plane/types";
import { APIService } from "@/services/api.service";

export type TAutomationTriggerType = "state_changed" | "issue_created" | "assignee_changed" | "comment_created";

export type TAutomationTrigger =
  | { type?: "state_changed"; state_id: string }
  | { type: "issue_created" }
  | { type: "assignee_changed" }
  | { type: "comment_created" };

export type TAutomationCondition = {
  issue_type_id?: string | null;
  priority?: TIssuePriorities | null;
};

export type TAutomationAction =
  | { type: "set_property"; property_id: string; option_id: string }
  | { type: "add_label"; label_id: string }
  | { type: "notify_assignees" };

export type TAutomationRuleInput = {
  name: string;
  enabled: boolean;
  trigger: TAutomationTrigger;
  condition: TAutomationCondition;
  actions: TAutomationAction[];
};

export type TAutomationRuleStats = {
  run_count: number;
  success_count: number;
  failure_count: number;
  success_rate: number | null;
  failure_rate: number | null;
  avg_duration_ms: number | null;
  last_run_status: string | null;
  last_run_at: string | null;
};

export type TAutomationRule = TAutomationRuleInput & {
  id: string;
  created_at: string;
  stats?: TAutomationRuleStats;
};

export type TAutomationRuleListItem = TAutomationRule & {
  stats: TAutomationRuleStats;
};

export type TAutomationRunStatusFilter = "all" | "failed";

export type TAutomationRun = {
  id: string;
  issue_id: string;
  issue_name: string;
  actions_applied: string[];
  status: string;
  created_at: string;
  finished_at: string | null;
  duration_ms: number | null;
};

export const automationPath = (workspaceSlug: string, projectId: string) =>
  `/api/workspaces/${workspaceSlug}/projects/${projectId}/automations/`;

class ScenarioAutomationService extends APIService {
  constructor() {
    super(API_BASE_URL);
  }

  async list(path: string): Promise<TAutomationRuleListItem[]> {
    const { data } = await this.get(path);
    return data;
  }

  async create(path: string, rule: TAutomationRuleInput): Promise<TAutomationRule> {
    const { data } = await this.post(path, rule);
    return data;
  }

  async update(
    path: string,
    ruleId: string,
    rule: TAutomationRuleInput | { enabled: boolean }
  ): Promise<TAutomationRule> {
    const { data } = await this.patch(`${path}${ruleId}/`, rule);
    return data;
  }

  async remove(path: string, ruleId: string): Promise<void> {
    await this.delete(`${path}${ruleId}/`);
  }

  async runs(
    path: string,
    ruleId: string,
    statusFilter: TAutomationRunStatusFilter = "all"
  ): Promise<TAutomationRun[]> {
    const response =
      statusFilter === "failed"
        ? await this.get(`${path}${ruleId}/runs/`, { params: { status: "failed" } })
        : await this.get(`${path}${ruleId}/runs/`);
    return response.data;
  }
}

export const scenarioAutomationService = new ScenarioAutomationService();
