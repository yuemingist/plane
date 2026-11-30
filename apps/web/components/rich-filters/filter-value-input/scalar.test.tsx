/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { act, fireEvent, render, screen } from "@testing-library/react";
import { observer } from "mobx-react";
import { describe, expect, it, vi } from "vitest";
import { WorkItemFilterStore } from "@plane/shared-state";
import { CORE_OPERATORS, EIssuesStoreType, LOGICAL_OPERATOR } from "@plane/types";
import type { IIssueProperty } from "@plane/types";
import { getCustomPropertyFilterConfig } from "@plane/utils";
import { FilterItem } from "../filter-item/root";

vi.mock("@plane/i18n", () => ({ useTranslation: () => ({ t: (key: string) => key, currentLocale: "en" }) }));
// The property picker is unrelated to entering the value or changing its operator.
vi.mock("../filter-item/property", () => ({ FilterItemProperty: () => null }));

// Replace only the popup mechanics; FilterItem still builds the operator choices and handles selection.
vi.mock("@plane/blocks/select", () => {
  type Option = { value: string; label: string };
  return {
    Select: Object.assign(
      ({
        getValues,
        value,
        onChange,
      }: {
        getValues: () => Option[];
        value: Option | null;
        onChange: (value: string) => void;
      }) => (
        <select aria-label="operator" value={value?.value ?? ""} onChange={(event) => onChange(event.target.value)}>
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

function mount(propertyType: "text" | "decimal", addCondition = true) {
  const property: IIssueProperty = {
    id: "p1",
    name: "Custom value",
    description: "",
    property_type: propertyType,
    settings: {},
    is_required: false,
    is_active: true,
    default_value: null,
    sort_order: 0,
    issue_type_bindings_count: 0,
    issue_type_bindings: [],
    project: "project",
    workspace: "team",
    created_at: "",
    updated_at: "",
  };
  const key = `customproperty_${property.id}` as const;
  const onExpressionChange = vi.fn();
  const filter = new WorkItemFilterStore().getOrCreateFilter({
    entityType: EIssuesStoreType.PROJECT,
    entityId: "project",
    onExpressionChange,
  });
  filter.configManager.register(
    getCustomPropertyFilterConfig(key)({
      isEnabled: true,
      property,
      propertyDisplayName: property.name,
      allowedOperators: new Set(Object.values(CORE_OPERATORS)),
    })
  );
  const config = filter.configManager.getConfigByProperty(key)!;
  const operator = config.firstOperator;
  if (addCondition && operator) {
    filter.addCondition(LOGICAL_OPERATOR.AND, { property: key, operator, value: null }, false);
  }

  const Items = observer(function Items() {
    return filter.allConditionsForDisplay.map((condition) => (
      <FilterItem key={condition.id} condition={condition} filter={filter} showTransition={false} />
    ));
  });
  render(<Items />);
  return { filter, config, key, onExpressionChange };
}

const valueLabel = "rich_filters.filter_item.value";

describe("scalar custom property filters", () => {
  it("commits text contains without splitting punctuation or publishing draft keystrokes", () => {
    const { config, onExpressionChange } = mount("text");
    expect(config.allEnabledSupportedOperators).toEqual(["contains"]);
    const input = screen.getByRole<HTMLInputElement>("textbox", { name: valueLabel });
    fireEvent.change(input, { target: { value: "urgent: review, now" } });
    expect(onExpressionChange).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(onExpressionChange).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onExpressionChange).toHaveBeenLastCalledWith({ customproperty_p1__contains: "urgent: review, now" });
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.blur(input);
    expect(onExpressionChange).toHaveBeenLastCalledWith({});
  });

  it("serializes a finite number, including zero, and uses the selected numeric operator", () => {
    const { config, onExpressionChange } = mount("decimal");
    expect(config.allEnabledSupportedOperators).toEqual(["eq", "gt", "lt"]);
    const input = screen.getByRole<HTMLInputElement>("spinbutton", { name: valueLabel });
    fireEvent.change(input, { target: { value: "0" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onExpressionChange).toHaveBeenLastCalledWith({ customproperty_p1__eq: 0 });

    expect(screen.getByRole("option", { name: "rich_filters.operators.greater_than" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("operator"), { target: { value: "gt" } });
    expect(onExpressionChange).toHaveBeenLastCalledWith({ customproperty_p1__gt: 0 });
    fireEvent.change(input, { target: { value: "-1.25" } });
    fireEvent.blur(input);
    expect(onExpressionChange).toHaveBeenLastCalledWith({ customproperty_p1__gt: -1.25 });
  });

  it("keeps independent lower and upper bounds on the same property in the existing AND format", () => {
    const { config, filter, key, onExpressionChange } = mount("decimal", false);
    expect(config.allowMultipleFilters).toBe(true);
    act(() => {
      filter.addCondition(LOGICAL_OPERATOR.AND, { property: key, operator: "gt", value: 2 }, false);
      filter.addCondition(LOGICAL_OPERATOR.AND, { property: key, operator: "lt", value: null }, false);
    });
    const [, upperBound] = screen.getAllByRole<HTMLInputElement>("spinbutton", { name: valueLabel });
    fireEvent.change(upperBound, { target: { value: "7.5" } });
    fireEvent.keyDown(upperBound, { key: "Enter" });
    expect(onExpressionChange).toHaveBeenLastCalledWith({
      and: [{ customproperty_p1__gt: 2 }, { customproperty_p1__lt: 7.5 }],
    });
  });
});
