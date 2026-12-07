/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { render, screen } from "@testing-library/react";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppProviders } from "@/app/providers";
import { handle as publishedViewHandle } from "@/app/views/[anchor]/layout";

const instanceProviderRenderSpy = vi.fn();
const fetchSpy = vi.fn();

vi.mock("@/lib/instance-provider", () => ({
  InstanceProvider: ({ children }: { children: React.ReactNode }) => {
    instanceProviderRenderSpy();
    return <div data-testid="mock-instance-provider">{children}</div>;
  },
}));

vi.mock("@/lib/store-provider", () => ({
  StoreProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock("@/lib/toast-provider", () => ({
  ToastProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock("@/lib/b-progress", () => ({
  AppProgressBar: () => null,
}));

function RouterShell() {
  return (
    <AppProviders>
      <Outlet />
    </AppProviders>
  );
}

describe("AppProviders route-level InstanceProvider bypass", () => {
  beforeEach(() => {
    instanceProviderRenderSpy.mockClear();
    fetchSpy.mockClear();
    vi.stubGlobal("fetch", fetchSpy);
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  });

  it("bypasses InstanceProvider and makes zero auth/instance/settings requests on views/:anchor", () => {
    const router = createMemoryRouter(
      [
        {
          element: <RouterShell />,
          children: [
            {
              path: "views/:anchor",
              handle: publishedViewHandle,
              element: <div data-testid="guest-view-child">Guest Snapshot Route</div>,
            },
          ],
        },
      ],
      { initialEntries: ["/views/pub_anchor_123"] }
    );

    render(<RouterProvider router={router} />);

    expect(screen.getByTestId("guest-view-child")).toBeTruthy();
    expect(screen.queryByTestId("mock-instance-provider")).toBeNull();
    expect(instanceProviderRenderSpy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("keeps InstanceProvider active on existing issues/:anchor route", () => {
    const router = createMemoryRouter(
      [
        {
          element: <RouterShell />,
          children: [
            {
              path: "issues/:anchor",
              element: <div data-testid="issues-board-child">Project Board Route</div>,
            },
          ],
        },
      ],
      { initialEntries: ["/issues/board_anchor_123"] }
    );

    render(<RouterProvider router={router} />);

    expect(screen.getByTestId("mock-instance-provider")).toBeTruthy();
    expect(screen.getByTestId("issues-board-child")).toBeTruthy();
    expect(instanceProviderRenderSpy).toHaveBeenCalledTimes(1);
  });
});
