/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import React, { useImperativeHandle } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IIssueProperty } from "@plane/types";
import { IssuePropertyControl } from "@/components/issues/issue-property-controls";
import {
  RICH_TEXT_MAX_LENGTH,
  RichTextPropertyControl,
  getRichTextCharacterCount,
  normalizeRichTextCommitValue,
  normalizeRichTextInitialValue,
} from "@/components/issues/rich-text-property-control";

const editorSpies = vi.hoisted(() => ({
  setEditorValue: vi.fn(),
  latestProps: null as Record<string, unknown> | null,
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ workspaceSlug: "ws-fallback" }),
}));

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params && "max" in params ? `${key}:${String(params.max)}` : key,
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

type TMockLiteTextEditorProps = {
  id: string;
  initialValue: string;
  editable: boolean;
  onChange?: (json: object, html: string) => void;
  handleEditorReady?: (ready: boolean) => void;
  variant?: string;
  showSubmitButton?: boolean;
  showToolbarInitially?: boolean;
  disabledExtensions?: string[];
  containerClassName?: string;
};

vi.mock("@/components/editor/lite-text", () => ({
  LiteTextEditor: React.forwardRef<
    { setEditorValue: (content: string, emitUpdate?: boolean) => void },
    TMockLiteTextEditorProps
  >(function MockLiteTextEditor(props, ref) {
    editorSpies.latestProps = props;
    useImperativeHandle(ref, () => ({
      setEditorValue: editorSpies.setEditorValue,
    }));

    return (
      <div
        data-testid="mock-lite-text-editor"
        data-editor-id={props.id}
        data-editable={String(props.editable)}
        data-initial-value={props.initialValue}
      >
        <button
          type="button"
          data-testid="simulate-edit-valid"
          onClick={() => props.onChange?.({}, "<p>Updated rich note</p>")}
        >
          Edit Valid
        </button>
        <button type="button" data-testid="simulate-edit-clear" onClick={() => props.onChange?.({}, "<p></p>")}>
          Clear
        </button>
        <button
          type="button"
          data-testid="simulate-edit-overflow"
          onClick={() => props.onChange?.({}, `<p>${"a".repeat(RICH_TEXT_MAX_LENGTH + 5)}</p>`)}
        >
          Overflow
        </button>
      </div>
    );
  }),
}));

function makeRichTextProperty(): IIssueProperty {
  return {
    id: "prop-rich-1",
    name: "Acceptance Notes",
    description: "",
    property_type: "rich_text",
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
  };
}

describe("RichTextPropertyControl", () => {
  beforeEach(() => {
    editorSpies.setEditorValue.mockReset();
    editorSpies.latestProps = null;
  });

  it("normalizes values and calculates character counts accurately", () => {
    expect(RICH_TEXT_MAX_LENGTH).toBe(10000);
    expect(normalizeRichTextInitialValue(null)).toBe("<p></p>");
    expect(normalizeRichTextInitialValue("<p>   </p>")).toBe("<p></p>");
    expect(normalizeRichTextInitialValue("<p>Hello</p>")).toBe("<p>Hello</p>");

    expect(normalizeRichTextCommitValue("<p></p>")).toBeNull();
    expect(normalizeRichTextCommitValue("<p>Saved</p>")).toBe("<p>Saved</p>");

    expect(getRichTextCharacterCount("<p></p>")).toBe(0);
    expect(getRichTextCharacterCount("<p>Hello <b>world</b></p>")).toBe(11);
  });

  it("renders LiteTextEditor in compact mode via IssuePropertyControl instead of textarea", () => {
    const onChange = vi.fn();
    const { container } = render(
      <IssuePropertyControl
        property={makeRichTextProperty()}
        value={null}
        projectId="proj-1"
        workspaceSlug="ws-1"
        onChange={onChange}
      />
    );

    expect(container.querySelector("textarea")).toBeNull();
    const editor = screen.getByTestId("mock-lite-text-editor");
    expect(editor.getAttribute("data-initial-value")).toBe("<p></p>");
    expect(editor.getAttribute("data-editable")).toBe("true");
    expect(editorSpies.latestProps?.variant).toBe("full");
    expect(editorSpies.latestProps?.showSubmitButton).toBe(false);
    expect(editorSpies.latestProps?.showToolbarInitially).toBe(false);
    expect(editorSpies.latestProps?.disabledExtensions).toEqual(["enter-key"]);
    expect(String(editorSpies.latestProps?.containerClassName)).toContain("min-h-[72px]");
    expect(String(editorSpies.latestProps?.containerClassName)).toContain("max-h-[180px]");
    expect(screen.getByTestId("rich-text-char-count").textContent).toContain("0 / 10000");
    expect(screen.getByTestId("rich-text-char-count").textContent).toContain("common.character_limit_hint:10000");
  });

  it("backfills editor content when external value updates or resetKey rolls back", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <RichTextPropertyControl
        propertyId="prop-rich-1"
        projectId="proj-1"
        workspaceSlug="ws-1"
        value={null}
        resetKey={0}
        onChange={onChange}
      />
    );

    expect(screen.getByTestId("rich-text-char-count").textContent).toContain("0 / 10000");

    // External async fetch or template backfill arrives
    rerender(
      <RichTextPropertyControl
        propertyId="prop-rich-1"
        projectId="proj-1"
        workspaceSlug="ws-1"
        value="<p>Backfilled detail</p>"
        resetKey={0}
        onChange={onChange}
      />
    );

    expect(editorSpies.setEditorValue).toHaveBeenCalledWith("<p>Backfilled detail</p>", false);
    expect(screen.getByTestId("rich-text-char-count").textContent).toContain("17 / 10000");
    expect(onChange).not.toHaveBeenCalled();

    // User edits locally then parent rolls back via resetKey increment
    fireEvent.click(screen.getByTestId("simulate-edit-valid"));
    expect(screen.getByTestId("rich-text-char-count").textContent).toContain("17 / 10000");

    rerender(
      <RichTextPropertyControl
        propertyId="prop-rich-1"
        projectId="proj-1"
        workspaceSlug="ws-1"
        value="<p>Backfilled detail</p>"
        resetKey={1}
        onChange={onChange}
      />
    );

    expect(editorSpies.setEditorValue).toHaveBeenLastCalledWith("<p>Backfilled detail</p>", false);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("commits on blur within limit, normalizes empty to null, and warns above 10000 characters", () => {
    const onChange = vi.fn();
    render(
      <RichTextPropertyControl
        propertyId="prop-rich-1"
        projectId="proj-1"
        workspaceSlug="ws-1"
        value="<p>Initial</p>"
        onChange={onChange}
      />
    );

    const wrapper = screen.getByTestId("rich-text-property-control-prop-rich-1");

    fireEvent.click(screen.getByTestId("simulate-edit-valid"));
    fireEvent.blur(wrapper);
    expect(onChange).toHaveBeenCalledWith("<p>Updated rich note</p>");

    onChange.mockClear();
    fireEvent.click(screen.getByTestId("simulate-edit-clear"));
    fireEvent.blur(wrapper);
    expect(onChange).toHaveBeenCalledWith(null);

    onChange.mockClear();
    fireEvent.click(screen.getByTestId("simulate-edit-overflow"));
    expect(screen.getByTestId("rich-text-limit-error").textContent).toContain(
      "common.errors.max_characters_exceeded:10000"
    );
    fireEvent.blur(wrapper);
    expect(onChange).not.toHaveBeenCalled();
  });
});
