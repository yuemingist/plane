/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useMemo, useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IIssueProperty, IIssuePropertyValueRow, TIssuePropertyValueErrors } from "@plane/types";
import { CustomPropertiesSection } from "./custom-properties-section";
import { CustomPropertyFields } from "@/components/issues/issue-modal/components/custom-property-fields";
import { IssueModalContext, type TIssueModalContext } from "@/components/issues/issue-modal/context";
import {
  buildPropertyErrorMap,
  formatRequiredPropertiesAlert,
  isPropertyRequired,
  parseRequiredPropertiesError,
} from "@/components/issues/issue-property-errors";

const toastSpy = vi.fn();

vi.mock("@plane/blocks/toast", () => ({
  setToast: (...args: unknown[]) => toastSpy(...args),
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

vi.mock("@/hooks/store/use-issue-detail", () => ({
  useIssueDetail: () => ({
    issue: {
      getIssueById: (issueId: string) => ({ id: issueId, type_id: "type-1" }),
    },
  }),
}));

vi.mock("@/hooks/store/use-issue-type", () => ({
  useIssueType: () => ({
    getTypeById: (typeId?: string | null) => (typeId ? { id: typeId, name: "Bug" } : undefined),
  }),
}));

vi.mock("@/hooks/store/use-project", () => ({
  useProject: () => ({
    getProjectById: () => ({ id: "proj-1", is_issue_type_enabled: true }),
  }),
}));

vi.mock("@/hooks/store/use-member", () => ({
  useMember: () => ({
    project: {
      getProjectMemberIds: () => [],
      getProjectMemberDetails: () => undefined,
    },
  }),
}));

const storeMock = vi.hoisted(() => ({
  properties: [] as IIssueProperty[],
  storedValues: [] as IIssuePropertyValueRow[],
  draftValues: {} as Record<string, unknown>,
  saveIssuePropertyValues: vi.fn(),
  setDraftValue: vi.fn(),
  clearDraftValues: vi.fn(),
}));

vi.mock("@/hooks/store/use-issue-property", () => ({
  useIssueProperty: () => ({
    draftValues: storeMock.draftValues,
    getActiveBoundPropertiesByTypeId: () => storeMock.properties,
    fetchTypeProperties: vi.fn().mockResolvedValue(undefined),
    areTypeBindingsFetched: () => true,
    fetchIssuePropertyValues: vi.fn().mockResolvedValue(storeMock.storedValues),
    getValuesByIssueId: () => storeMock.storedValues,
    saveIssuePropertyValues: storeMock.saveIssuePropertyValues,
    setDraftValue: (propertyId: string, value: unknown) => {
      storeMock.draftValues = { ...storeMock.draftValues, [propertyId]: value };
      storeMock.setDraftValue(propertyId, value);
    },
    clearDraftValues: storeMock.clearDraftValues,
  }),
}));

function makeProperty(overrides: Partial<IIssueProperty> & { id: string; name: string }): IIssueProperty {
  return {
    description: "",
    property_type: "text",
    settings: { display_format: "single-line" },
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

function makeModalContextStub(
  issuePropertyValueErrors: TIssuePropertyValueErrors,
  setIssuePropertyValueErrors: React.Dispatch<React.SetStateAction<TIssuePropertyValueErrors>>
): TIssueModalContext {
  return {
    allowedProjectIds: ["proj-1"],
    workItemTemplateId: null,
    setWorkItemTemplateId: vi.fn(),
    isApplyingTemplate: false,
    setIsApplyingTemplate: vi.fn(),
    selectedParentIssue: null,
    setSelectedParentIssue: vi.fn(),
    issuePropertyValues: {},
    setIssuePropertyValues: vi.fn(),
    issuePropertyValueErrors,
    setIssuePropertyValueErrors,
    getIssueTypeIdOnProjectChange: () => "type-1",
    getActiveAdditionalPropertiesLength: () => 0,
    handlePropertyValuesValidation: () => true,
    handleCreateUpdatePropertyValues: vi.fn().mockResolvedValue(undefined),
    handleProjectEntitiesFetch: vi.fn().mockResolvedValue(undefined),
    handleTemplateChange: vi.fn().mockResolvedValue(undefined),
    handleConvert: vi.fn().mockResolvedValue(undefined),
    handleCreateSubWorkItem: vi.fn().mockResolvedValue(undefined),
  };
}

describe("issue-property-errors & required property UI", () => {
  beforeEach(() => {
    toastSpy.mockReset();
    storeMock.saveIssuePropertyValues.mockReset();
    storeMock.setDraftValue.mockReset();
    storeMock.clearDraftValues.mockReset();
    storeMock.draftValues = {};
    storeMock.storedValues = [];
    storeMock.properties = [
      makeProperty({ id: "prop-req-1", name: "Environment", is_required: true }),
      makeProperty({
        id: "prop-req-2",
        name: "Owner Note",
        is_required: false,
        settings: { display_format: "single-line", is_required: true },
      }),
      makeProperty({ id: "prop-opt", name: "Optional Tag", is_required: false }),
    ];
  });

  it("detects required status from either top-level or settings flag and parses 400 payload", () => {
    expect(isPropertyRequired(storeMock.properties[0])).toBe(true);
    expect(isPropertyRequired(storeMock.properties[1])).toBe(true);
    expect(isPropertyRequired(storeMock.properties[2])).toBe(false);

    const parsed = parseRequiredPropertiesError({
      response: {
        data: {
          error: "Required properties missing",
          properties: ["prop-req-1", { id: "prop-req-2", name: "Owner Note" }],
        },
      },
    });
    expect(parsed).toEqual({
      message: "Required properties missing",
      propertyIds: ["prop-req-1", "prop-req-2"],
      propertyNames: ["prop-req-1", "Owner Note"],
    });
    expect(buildPropertyErrorMap(parsed!.propertyIds, parsed!.message)).toEqual({
      "prop-req-1": "Required properties missing",
      "prop-req-2": "Required properties missing",
    });
    expect(
      formatRequiredPropertiesAlert(
        parsed!.propertyIds,
        storeMock.properties,
        parsed!.propertyNames,
        "common.errors.required_properties_missing"
      )
    ).toBe("common.errors.required_properties_missing: Environment, Owner Note");
  });

  it("renders red asterisk for required properties and highlights all missing items on 400 in CustomPropertiesSection", async () => {
    storeMock.saveIssuePropertyValues.mockRejectedValueOnce({
      response: {
        data: {
          error: "Required properties missing",
          properties: ["prop-req-1", "prop-req-2"],
        },
      },
    });

    const { container } = render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <CustomPropertiesSection workspaceSlug="ws-1" projectId="proj-1" issueId="issue-1" disabled={false} />
      </SWRConfig>
    );

    const reqRow1 = container.querySelector('[data-property-id="prop-req-1"]')!;
    const reqRow2 = container.querySelector('[data-property-id="prop-req-2"]')!;
    const optRow = container.querySelector('[data-property-id="prop-opt"]')!;

    expect(reqRow1.querySelector("span.text-danger-primary")?.textContent?.trim()).toBe("*");
    expect(reqRow2.querySelector("span.text-danger-primary")?.textContent?.trim()).toBe("*");
    expect(optRow.querySelector("span.text-danger-primary")).toBeNull();

    const inputs = screen.getAllByRole("textbox") as HTMLInputElement[];
    await waitFor(() => expect(inputs[0].disabled).toBe(false));
    fireEvent.change(inputs[0], { target: { value: "staging" } });
    fireEvent.blur(inputs[0]);

    await waitFor(() => {
      expect(screen.getByTestId("required-properties-alert").textContent).toContain("Environment, Owner Note");
    });

    expect(reqRow1.getAttribute("data-invalid")).toBe("true");
    expect(reqRow2.getAttribute("data-invalid")).toBe("true");
    expect(optRow.getAttribute("data-invalid")).toBeNull();
    expect(toastSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
        message: "common.errors.required_properties_missing: Environment, Owner Note",
      })
    );
  });

  it("renders required marker, highlights missing fields, and clears field error on edit in CustomPropertyFields", () => {
    function Harness() {
      const [errors, setErrors] = useState<TIssuePropertyValueErrors>({
        "prop-req-1": "Required properties missing",
        "prop-req-2": "Required properties missing",
      });
      const contextValue = useMemo(() => makeModalContextStub(errors, setErrors), [errors]);
      return (
        <IssueModalContext.Provider value={contextValue}>
          <CustomPropertyFields workspaceSlug="ws-1" projectId="proj-1" typeId="type-1" />
        </IssueModalContext.Provider>
      );
    }

    render(<Harness />);

    const reqField1 = screen.getByTestId("custom-property-field-prop-req-1");
    const reqField2 = screen.getByTestId("custom-property-field-prop-req-2");
    const optField = screen.getByTestId("custom-property-field-prop-opt");

    expect(reqField1.querySelector("span.text-danger-primary")?.textContent?.trim()).toBe("*");
    expect(optField.querySelector("span.text-danger-primary")).toBeNull();
    expect(screen.getByTestId("required-properties-alert").textContent).toContain("Environment, Owner Note");
    expect(reqField1.querySelector("[data-invalid='true']")).not.toBeNull();
    expect(reqField2.querySelector("[data-invalid='true']")).not.toBeNull();

    const firstInput = reqField1.querySelector("input")!;
    fireEvent.change(firstInput, { target: { value: "prod" } });
    fireEvent.blur(firstInput);

    expect(reqField1.querySelector("[data-invalid='true']")).toBeNull();
    expect(reqField2.querySelector("[data-invalid='true']")).not.toBeNull();
    expect(screen.getByTestId("required-properties-alert").textContent).not.toContain("Environment");
    expect(screen.getByTestId("required-properties-alert").textContent).toContain("Owner Note");
  });
});
