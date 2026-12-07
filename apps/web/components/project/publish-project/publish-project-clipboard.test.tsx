/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PublishProjectModal } from "./modal";

const mocks = vi.hoisted(() => ({
  setToast: vi.fn(),
  getPublishSettings: vi.fn(async () => ({})),
  publishSettings: { id: "pub-1", anchor: "proj-anchor-1", view_props: { list: true } },
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ workspaceSlug: "team" }),
}));

vi.mock("@plane/blocks/toast", () => ({
  setToast: mocks.setToast,
}));

vi.mock("@plane/blocks/select", () => ({
  Select: Object.assign(({ children }: { children?: ReactNode }) => <div>{children}</div>, {
    Trigger: ({ children }: { children?: ReactNode | ((options: unknown[]) => ReactNode) }) => (
      <div>{typeof children === "function" ? children([]) : children}</div>
    ),
  }),
}));

vi.mock("@makeplane/propel/components/dialog", () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) => (open ? <div>{children}</div> : null),
  DialogContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogMain: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogHeading: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
  DialogBody: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogActions: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogInfo: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogInfoIcon: () => null,
}));

vi.mock("@/hooks/store/use-project-publish", () => ({
  useProjectPublish: () => ({
    getPublishSettingsByProjectID: () => mocks.publishSettings,
    fetchSettingsLoader: false,
    fetchPublishSettings: mocks.getPublishSettings,
    publishProject: vi.fn(),
    updatePublishSettings: vi.fn(),
    unPublishProject: vi.fn(),
  }),
}));

describe("PublishProjectModal clipboard handling under HTTP non-secure context", () => {
  beforeEach(() => {
    mocks.setToast.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("emits error toast instead of success toast on double clipboard failure", async () => {
    Object.defineProperty(document, "execCommand", { value: vi.fn(() => false), configurable: true });
    vi.stubGlobal("navigator", {
      clipboard: {
        writeText: vi.fn(async () => {
          throw new DOMException("NotAllowedError");
        }),
      },
    });

    render(<PublishProjectModal isOpen projectId="proj-1" onClose={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));

    await waitFor(() => {
      expect(mocks.setToast).toHaveBeenCalledWith({
        type: "error",
        title: "Couldn't copy to your clipboard",
      });
    });
    expect(mocks.setToast).not.toHaveBeenCalledWith(expect.objectContaining({ type: "success" }));
  });
});
