/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { ReactNode } from "react";
import { createContext, useContext, useMemo } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { Menu, MenuContent, MenuTrigger } from "@makeplane/propel/components/menu";
import type { IIssueProperty, TIssueOrderByOptions } from "@plane/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FilterOrderBy } from "./order-by";
import {
  buildCustomPropertyOrderKey,
  getCustomPropertyIdFromOrderBy,
  getSortableBoundProperties,
  isCustomPropertyOrderBy,
  resolveOrderByDirectionChange,
  resolveOrderByFieldChange,
} from "./order-by.utils";

const RadioCtx = createContext<{ value?: string; onValueChange?: (val: string) => void }>({});

vi.mock("@makeplane/propel/components/menu", () => ({
  Menu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  MenuTrigger: ({ render: triggerEl }: { render?: ReactNode }) => <>{triggerEl}</>,
  MenuContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  MenuSubmenu: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  MenuSubmenuTrigger: ({ label, trailing }: { label: ReactNode; trailing?: ReactNode }) => (
    <div>
      <span>{label}</span>
      {trailing}
    </div>
  ),
  MenuSubmenuContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  MenuSeparator: () => <hr />,
  MenuRadioGroup: ({
    value,
    onValueChange,
    children,
  }: {
    value?: string;
    onValueChange?: (val: string) => void;
    children: ReactNode;
  }) => {
    const ctxValue = useMemo(() => ({ value, onValueChange }), [value, onValueChange]);
    return <RadioCtx.Provider value={ctxValue}>{children}</RadioCtx.Provider>;
  },
  MenuRadioItem: ({ value, label }: { value: string; label: ReactNode }) => {
    const ctx = useContext(RadioCtx);
    return (
      <button
        type="button"
        role="menuitemradio"
        aria-checked={ctx.value === value}
        onClick={() => ctx.onValueChange?.(value)}
      >
        {label}
      </button>
    );
  },
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

function makeProperty(overrides: Partial<IIssueProperty> & { id: string; name: string }): IIssueProperty {
  return {
    description: "",
    property_type: "text",
    settings: {},
    is_required: false,
    is_active: true,
    default_value: null,
    sort_order: 1,
    issue_type_bindings_count: 1,
    issue_type_bindings: [],
    project: "proj-1",
    workspace: "ws-1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

const properties: IIssueProperty[] = [
  makeProperty({ id: "prop-text", name: "Customer", property_type: "text", sort_order: 2 }),
  makeProperty({ id: "prop-num", name: "Score", property_type: "decimal", sort_order: 1 }),
  makeProperty({
    id: "prop-date",
    name: "Release Window",
    property_type: "date",
    sort_order: 3,
    issue_type_bindings_count: 0,
    issue_type_bindings: [{ issue_type_id: "type-1", issue_type_name: "Task" }],
  }),
  makeProperty({ id: "prop-unbound", name: "Unbound Text", property_type: "text", issue_type_bindings_count: 0 }),
  makeProperty({ id: "prop-inactive", name: "Inactive Text", property_type: "text", is_active: false }),
  makeProperty({ id: "prop-option", name: "Severity", property_type: "option" }),
  makeProperty({ id: "prop-rich", name: "Notes", property_type: "rich_text" }),
];

describe("FilterOrderBy custom property sorting", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("constructs order_by keys and filters only active bound text/decimal/date properties", () => {
    const sortable = getSortableBoundProperties(properties);
    expect(sortable.map((p) => p.id)).toEqual(["prop-num", "prop-text", "prop-date"]);

    expect(buildCustomPropertyOrderKey("prop-num")).toBe("customproperty_prop-num");
    expect(buildCustomPropertyOrderKey("prop-num", "desc")).toBe("-customproperty_prop-num");
    expect(isCustomPropertyOrderBy("-customproperty_prop-num")).toBe(true);
    expect(getCustomPropertyIdFromOrderBy("-customproperty_prop-num")).toBe("prop-num");
    expect(isCustomPropertyOrderBy("-created_at")).toBe(false);

    const allowed = new Set(["created_at", "sort_order", "customproperty_prop-num"]);
    expect(resolveOrderByFieldChange("-created_at", "customproperty_prop-num", allowed)).toBe(
      "-customproperty_prop-num"
    );
    expect(resolveOrderByFieldChange("sort_order", "customproperty_prop-num", allowed)).toBe("customproperty_prop-num");
    expect(resolveOrderByDirectionChange("customproperty_prop-num", "desc")).toBe("-customproperty_prop-num");
    expect(resolveOrderByDirectionChange("customproperty_prop-num", "asc")).toBe("customproperty_prop-num");
  });

  it("renders sortable custom properties in menu and emits asc/desc customproperty_<id>", () => {
    const handleUpdate = vi.fn<(val: TIssueOrderByOptions) => void>();

    const { rerender } = render(
      <Menu open>
        <MenuTrigger render={<button type="button">Display</button>} />
        <MenuContent>
          <FilterOrderBy
            selectedOrderBy="-created_at"
            handleUpdate={handleUpdate}
            orderByOptions={["-created_at", "sort_order"]}
            customProperties={properties}
          />
        </MenuContent>
      </Menu>
    );

    expect(screen.getByRole("menuitemradio", { name: "Score" })).toBeTruthy();
    expect(screen.getByRole("menuitemradio", { name: "Customer" })).toBeTruthy();
    expect(screen.getByRole("menuitemradio", { name: "Release Window" })).toBeTruthy();
    expect(screen.queryByRole("menuitemradio", { name: "Unbound Text" })).toBeNull();
    expect(screen.queryByRole("menuitemradio", { name: "Inactive Text" })).toBeNull();
    expect(screen.queryByRole("menuitemradio", { name: "Severity" })).toBeNull();
    expect(screen.queryByRole("menuitemradio", { name: "Notes" })).toBeNull();

    fireEvent.click(screen.getByRole("menuitemradio", { name: "Score" }));
    expect(handleUpdate).toHaveBeenCalledWith("-customproperty_prop-num");

    rerender(
      <Menu open>
        <MenuTrigger render={<button type="button">Display</button>} />
        <MenuContent>
          <FilterOrderBy
            selectedOrderBy="-customproperty_prop-num"
            handleUpdate={handleUpdate}
            orderByOptions={["-created_at", "sort_order"]}
            customProperties={properties}
          />
        </MenuContent>
      </Menu>
    );

    expect(screen.getByRole("menuitemradio", { name: "Score" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "common.order_by.asc" }));
    expect(handleUpdate).toHaveBeenLastCalledWith("customproperty_prop-num");
  });
});
