/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { act } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { ThemeProvider } from "next-themes";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@plane/constants", () => ({ SITE_NAME: "Plane", SITE_DESCRIPTION: "Plane" }));
vi.mock("@/app/error", () => ({ CustomErrorComponent: () => null }));
vi.mock("@/components/common/logo-spinner", () => ({
  LogoSpinner: () => <span data-testid="logo-spinner" />,
}));

import { HydrateFallback } from "@/app/root";

let root: Root | undefined;
afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("HydrateFallback React 19 hydration", () => {
  it.each(["light", "dark"])("hydrates the prerendered shell with cached %s theme", async (theme) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("localStorage", window.localStorage);
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addListener: () => {},
      removeListener: () => {},
    }));
    localStorage.setItem("theme", theme);
    const fallback = (
      <ThemeProvider defaultTheme="system">
        <HydrateFallback />
      </ThemeProvider>
    );
    // Model the build's server render while keeping the actual React/next-themes components.
    const browserWindow = window;
    vi.stubGlobal("window", undefined);
    let html: string;
    try {
      html = renderToString(fallback);
    } finally {
      vi.stubGlobal("window", browserWindow);
    }
    expect(html).toContain("<div></div>");
    expect(html).not.toContain("logo-spinner");
    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.appendChild(container);
    const onRecoverableError = vi.fn();
    await act(async () => {
      root = hydrateRoot(container, fallback, { onRecoverableError });
    });
    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="logo-spinner"]')).not.toBeNull();
  });
});
