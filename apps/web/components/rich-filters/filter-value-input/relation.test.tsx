/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { observer } from "mobx-react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { WorkItemFilterStore } from "@plane/shared-state";
import { COLLECTION_OPERATOR, EIssuesStoreType, LOGICAL_OPERATOR } from "@plane/types";
import type { ISearchIssueResponse, IWorkflow, TWorkItemFilterProperty } from "@plane/types";
import { getRelationFilterConfig, getWorkflowFilterConfig } from "@plane/utils";
import { FilterItem } from "../filter-item/root";

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key, currentLocale: "en" }),
}));

vi.mock("../filter-item/property", () => ({ FilterItemProperty: () => null }));

vi.mock("@plane/blocks/select", () => {
  type Option = { value: string; label: string };
  return {
    Select: Object.assign(
      ({
        getValues,
        value,
        multiple,
        onChange,
      }: {
        getValues: () => Option[];
        value?: Option | null;
        multiple?: boolean;
        onChange: (value: unknown) => void;
      }) => (
        <select
          aria-label={multiple ? "values" : "operator"}
          value={value?.value ?? ""}
          onChange={(event) => onChange(multiple ? [event.target.value] : event.target.value)}
        >
          {getValues().map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </select>
      ),
      { Trigger: () => null }
    ),
  };
});

const modalSpy = vi.hoisted(() => ({
  lastProps: null as Record<string, unknown> | null,
}));

const makeIssue = (id: string, sequenceId: number, name: string): ISearchIssueResponse => ({
  id,
  name,
  project_id: "proj-1",
  project__identifier: "DEV",
  project__name: "Dev Project",
  sequence_id: sequenceId,
  start_date: null,
  state__color: "#000000",
  state__group: "backlog",
  state__name: "Backlog",
  type_id: "type-1",
  workspace__slug: "ws-1",
});

vi.mock("@/components/core/modals/existing-issues-list-modal", () => ({
  ExistingIssuesListModal: (props: {
    isOpen: boolean;
    selectedWorkItemIds?: string[];
    handleOnSubmit: (issues: ISearchIssueResponse[]) => Promise<void>;
    handleClose: () => void;
  }) => {
    modalSpy.lastProps = props;
    if (!props.isOpen) return null;

    return (
      <div data-testid="existing-issues-modal">
        <button
          type="button"
          data-testid="pick-one-issue"
          onClick={() => {
            void props.handleOnSubmit([makeIssue("uuid-1", 101, "Fix auth")]).then(props.handleClose);
          }}
        >
          Pick One
        </button>
        <button
          type="button"
          data-testid="pick-two-issues"
          onClick={() => {
            void props
              .handleOnSubmit([makeIssue("uuid-1", 101, "Fix auth"), makeIssue("uuid-2", 102, "Fix API")])
              .then(props.handleClose);
          }}
        >
          Pick Two
        </button>
      </div>
    );
  },
}));

describe("Relation & Workflow rich filters UI", () => {
  beforeEach(() => {
    modalSpy.lastProps = null;
  });

  it("mounts WorkItemSelectFilterValueInput using ExistingIssuesListModal and toggles negation cleanly", async () => {
    const store = new WorkItemFilterStore();
    const emitted: unknown[] = [];
    const instance = store.getOrCreateFilter({
      entityType: EIssuesStoreType.PROJECT,
      entityId: "proj-1",
      onExpressionChange: (expr) => emitted.push(expr),
    });

    instance.configManager.registerAll([
      getRelationFilterConfig<TWorkItemFilterProperty>("blocking")({
        defaultLabel: "Blocking",
        label: "rich_filters.properties.blocking",
        isEnabled: true,
        allowedOperators: new Set([COLLECTION_OPERATOR.IN]),
        allowNegative: true,
        workspaceSlug: "ws-1",
        projectId: "proj-1",
      }),
    ]);

    act(() => {
      instance.addCondition(
        LOGICAL_OPERATOR.AND,
        { property: "blocking", operator: COLLECTION_OPERATOR.IN, value: undefined },
        false
      );
    });

    const Harness = observer(() => (
      <>
        {instance.allConditionsForDisplay.map((condition) => (
          <FilterItem key={condition.id} condition={condition} filter={instance} showTransition={false} />
        ))}
      </>
    ));

    render(<Harness />);

    // Auto-opens ExistingIssuesListModal when empty condition is added
    expect(screen.getByTestId("existing-issues-modal")).toBeTruthy();

    // Pick single issue -> emits bare UUID key
    await act(async () => {
      fireEvent.click(screen.getByTestId("pick-one-issue"));
    });
    expect(emitted.at(-1)).toEqual({ blocking: "uuid-1" });
    expect(screen.getByTestId("work-item-filter-trigger-blocking").textContent).toContain("DEV-101 Fix auth");

    // Reopen via trigger pill and pick two issues -> emits blocking__in array
    fireEvent.click(screen.getByTestId("work-item-filter-trigger-blocking"));
    await act(async () => {
      fireEvent.click(screen.getByTestId("pick-two-issues"));
    });
    expect(emitted.at(-1)).toEqual({ blocking__in: ["uuid-1", "uuid-2"] });

    // Operator dropdown includes both positive ("in") and negated ("not_in") options
    const operatorSelect = screen.getByLabelText("operator") as HTMLSelectElement;
    expect(Array.from(operatorSelect.options).map((o) => o.value)).toEqual(["in", "not_in"]);

    // Switch to negated -> emits { not: { blocking__in: [...] } }
    fireEvent.change(operatorSelect, { target: { value: "not_in" } });
    expect(emitted.at(-1)).toEqual({ not: { blocking__in: ["uuid-1", "uuid-2"] } });

    // Switch back to positive -> removes not wrapper
    fireEvent.change(operatorSelect, { target: { value: "in" } });
    expect(emitted.at(-1)).toEqual({ blocking__in: ["uuid-1", "uuid-2"] });
  });

  it("supports negative operator switching for workflow_id with active project workflows", async () => {
    const store = new WorkItemFilterStore();
    const emitted: unknown[] = [];
    const instance = store.getOrCreateFilter({
      entityType: EIssuesStoreType.PROJECT,
      entityId: "proj-wf",
      onExpressionChange: (expr) => emitted.push(expr),
    });

    const workflows: IWorkflow[] = [
      {
        id: "wf-default",
        name: "Default Workflow",
        is_active: true,
        project: "proj-wf",
        workspace: "ws-1",
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
      {
        id: "wf-disabled",
        name: "Disabled Workflow",
        is_active: false,
        project: "proj-wf",
        workspace: "ws-1",
        created_at: "2026-01-01T00:00:00Z",
        updated_at: "2026-01-01T00:00:00Z",
      },
    ];

    instance.configManager.registerAll([
      getWorkflowFilterConfig<TWorkItemFilterProperty>("workflow_id")({
        label: "rich_filters.properties.workflow_id",
        isEnabled: true,
        allowedOperators: new Set([COLLECTION_OPERATOR.IN]),
        allowNegative: true,
        workflows,
      }),
    ]);

    act(() => {
      instance.addCondition(
        LOGICAL_OPERATOR.AND,
        { property: "workflow_id", operator: COLLECTION_OPERATOR.IN, value: [] },
        false
      );
    });

    const Harness = observer(() => (
      <>
        {instance.allConditionsForDisplay.map((condition) => (
          <FilterItem key={condition.id} condition={condition} filter={instance} showTransition={false} />
        ))}
      </>
    ));

    render(<Harness />);
    const valuesSelect = screen.getByLabelText("values") as HTMLSelectElement;
    await waitFor(() => {
      expect(Array.from(valuesSelect.options).map((o) => o.value)).toEqual(["wf-default"]);
    });

    fireEvent.change(valuesSelect, { target: { value: "wf-default" } });
    expect(emitted.at(-1)).toEqual({ workflow_id: "wf-default" });

    const operatorSelect = screen.getByLabelText("operator") as HTMLSelectElement;
    expect(Array.from(operatorSelect.options).map((o) => o.value)).toEqual(["in", "not_in"]);

    fireEvent.change(operatorSelect, { target: { value: "not_in" } });
    expect(emitted.at(-1)).toEqual({ not: { workflow_id: "wf-default" } });
  });
});
