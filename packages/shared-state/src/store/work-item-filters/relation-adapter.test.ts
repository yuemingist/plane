/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it } from "vitest";
import { COLLECTION_OPERATOR, EIssuesStoreType, EQUALITY_OPERATOR, LOGICAL_OPERATOR } from "@plane/types";
import type { IWorkflow, TFilterNotGroupNode, TWorkItemFilterProperty } from "@plane/types";
import { getRelationFilterConfig, getWorkflowFilterConfig, getOperatorForPayload } from "@plane/utils";
import { WorkItemFilterStore, workItemFiltersAdapter } from "./index";

const makeFilterStore = (onExpressionChange?: (expr: unknown) => void) => {
  const store = new WorkItemFilterStore();
  const instance = store.getOrCreateFilter({
    entityType: EIssuesStoreType.PROJECT,
    entityId: "proj-1",
    onExpressionChange: onExpressionChange as ((expr: Record<string, unknown>) => void) | undefined,
  });

  const relationKeys: TWorkItemFilterProperty[] = ["blocking", "blocked_by", "relates_to", "parent_id"];
  const relationConfigs = relationKeys.map((key) =>
    getRelationFilterConfig<TWorkItemFilterProperty>(key)({
      defaultLabel: key,
      isEnabled: true,
      allowedOperators: new Set([COLLECTION_OPERATOR.IN]),
      allowNegative: true,
      workspaceSlug: "ws-1",
      projectId: "proj-1",
    })
  );

  const workflows: IWorkflow[] = [
    {
      id: "wf-active",
      name: "Default Workflow",
      is_active: true,
      project: "proj-1",
      workspace: "ws-1",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    },
    {
      id: "wf-disabled",
      name: "Disabled Workflow",
      is_active: false,
      project: "proj-1",
      workspace: "ws-1",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    },
  ];

  const workflowConfig = getWorkflowFilterConfig<TWorkItemFilterProperty>("workflow_id")({
    isEnabled: true,
    allowedOperators: new Set([COLLECTION_OPERATOR.IN]),
    allowNegative: true,
    workflows,
  });

  instance.configManager.registerAll([...relationConfigs, workflowConfig]);
  return instance;
};

describe("workItemFiltersAdapter relation & workflow filters", () => {
  it("serializes single UUID without __in and multiple UUIDs as an array with __in", () => {
    const snapshots: unknown[] = [];
    const instance = makeFilterStore((expr) => snapshots.push(expr));

    instance.addCondition(
      LOGICAL_OPERATOR.AND,
      { property: "blocking", operator: COLLECTION_OPERATOR.IN, value: ["issue-1"] },
      false
    );
    expect(snapshots.at(-1)).toEqual({ blocking: "issue-1" });

    const condition = instance.allConditions[0];
    instance.updateConditionValue(condition.id, ["issue-1", "issue-2"]);
    expect(snapshots.at(-1)).toEqual({ blocking__in: ["issue-1", "issue-2"] });
  });

  it("wraps excluded conditions in { not: ... } and unwraps cleanly back to positive", () => {
    const snapshots: unknown[] = [];
    const instance = makeFilterStore((expr) => snapshots.push(expr));

    instance.addCondition(
      LOGICAL_OPERATOR.AND,
      { property: "relates_to", operator: COLLECTION_OPERATOR.IN, value: ["issue-a", "issue-b"] },
      false
    );
    expect(snapshots.at(-1)).toEqual({ relates_to__in: ["issue-a", "issue-b"] });

    const condId = instance.allConditions[0].id;
    const negated = getOperatorForPayload("not_in");
    expect(negated).toEqual({ operator: COLLECTION_OPERATOR.IN, isNegation: true });

    instance.updateConditionOperator(condId, negated.operator, negated.isNegation);
    expect(snapshots.at(-1)).toEqual({ not: { relates_to__in: ["issue-a", "issue-b"] } });
    expect(instance.allConditionsForDisplay[0].operator).toBe("not_in");

    // Switching back to 1 item updates display operator to not_exact while payload becomes scalar not
    instance.updateConditionValue(condId, ["issue-a"]);
    expect(snapshots.at(-1)).toEqual({ not: { relates_to: "issue-a" } });

    const config = instance.configManager.getConfigByProperty("relates_to")!;
    expect(config.getDisplayOperatorByValue("not_in", ["issue-a"])).toBe("not_exact");

    // Switch back to positive
    instance.updateConditionOperator(condId, COLLECTION_OPERATOR.IN, false);
    expect(snapshots.at(-1)).toEqual({ relates_to: "issue-a" });
  });

  it("round-trips bare keys, __exact, __in arrays, and { not } envelopes via toInternal / toExternal", () => {
    const external = {
      and: [
        { blocking: "11111111-1111-1111-1111-111111111111" },
        { blocked_by__exact: "22222222-2222-2222-2222-222222222222" },
        {
          not: {
            parent_id__in: ["33333333-3333-3333-3333-333333333333", "44444444-4444-4444-4444-444444444444"],
          },
        },
        { not: { workflow_id: "55555555-5555-5555-5555-555555555555" } },
      ],
    };

    const internal = workItemFiltersAdapter.toInternal(external);
    if (!internal) throw new Error("Expected internal expression");
    const notNodes =
      internal && "children" in internal
        ? internal.children.filter(
            (c): c is TFilterNotGroupNode<TWorkItemFilterProperty> =>
              "logicalOperator" in c && c.logicalOperator === "not"
          )
        : [];
    expect(notNodes).toHaveLength(2);

    const serialized = workItemFiltersAdapter.toExternal(internal);
    expect(serialized).toEqual({
      and: [
        { blocking: "11111111-1111-1111-1111-111111111111" },
        { blocked_by: "22222222-2222-2222-2222-222222222222" },
        {
          not: {
            parent_id__in: ["33333333-3333-3333-3333-333333333333", "44444444-4444-4444-4444-444444444444"],
          },
        },
        { not: { workflow_id: "55555555-5555-5555-5555-555555555555" } },
      ],
    });
  });

  it("includes only active workflows in workflow_id filter config", async () => {
    const instance = makeFilterStore();
    const wfConfig = instance.configManager.getConfigByProperty("workflow_id");
    const operatorConfig =
      wfConfig?.getOperatorConfig(EQUALITY_OPERATOR.EXACT) ?? wfConfig?.getOperatorConfig(COLLECTION_OPERATOR.IN);
    expect(operatorConfig?.type).toBe("multi_select");
    if (operatorConfig?.type === "multi_select") {
      const options =
        typeof operatorConfig.getOptions === "function" ? await operatorConfig.getOptions() : operatorConfig.getOptions;
      expect(options.map((o) => o.value)).toEqual(["wf-active"]);
    }
  });
});
