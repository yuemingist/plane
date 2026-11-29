/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { TLogoProps } from "@plane/types";
import { TypeIcon } from "./type-icon";

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

describe("P1 TypeIcon fallback 渲染", () => {
  it("Task/Bug/Feature 在 logo_props 为空时渲染 SVG 图标而非空白方块", () => {
    for (const name of ["Task", "Bug", "Feature", "CustomType"]) {
      const { container } = render(
        <TypeIcon issueType={{ name, is_epic: false, logo_props: {} as TLogoProps }} size={16} />
      );
      const svg = container.querySelector("svg");
      expect(svg, `${name} should render fallback SVG`).not.toBeNull();
    }
  });

  it("未知 icon 名称时回退渲染 SVG 图标而非空白方块", () => {
    const { container } = render(
      <TypeIcon
        issueType={{
          name: "Bug",
          is_epic: false,
          logo_props: { in_use: "icon", icon: { name: "non-existent-icon-xyz", color: "#ef4444" } },
        }}
        size={14}
      />
    );
    const svg = container.querySelector("svg");
    expect(svg).not.toBeNull();
  });
});
