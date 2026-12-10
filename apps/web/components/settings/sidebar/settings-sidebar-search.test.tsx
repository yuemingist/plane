/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate, useParams } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// i18n locale dictionaries for real EN / zh-CN verification
import enCommon from "../../../../../packages/i18n/src/locales/en/common.json";
import enProjectSettings from "../../../../../packages/i18n/src/locales/en/project-settings.json";
import enSettings from "../../../../../packages/i18n/src/locales/en/settings.json";
import enTemplate from "../../../../../packages/i18n/src/locales/en/template.json";
import enWorkItemType from "../../../../../packages/i18n/src/locales/en/work-item-type.json";
import enWorkflow from "../../../../../packages/i18n/src/locales/en/workflow.json";
import enWorkspaceSettings from "../../../../../packages/i18n/src/locales/en/workspace-settings.json";
import zhCommon from "../../../../../packages/i18n/src/locales/zh-CN/common.json";
import zhProjectSettings from "../../../../../packages/i18n/src/locales/zh-CN/project-settings.json";
import zhSettings from "../../../../../packages/i18n/src/locales/zh-CN/settings.json";
import zhTemplate from "../../../../../packages/i18n/src/locales/zh-CN/template.json";
import zhWorkItemType from "../../../../../packages/i18n/src/locales/zh-CN/work-item-type.json";
import zhWorkflow from "../../../../../packages/i18n/src/locales/zh-CN/workflow.json";
import zhWorkspaceSettings from "../../../../../packages/i18n/src/locales/zh-CN/workspace-settings.json";
// plane imports
import { EUserPermissionsLevel } from "@plane/constants";
import { EUserProjectRoles, EUserWorkspaceRoles } from "@plane/types";
// components
import { ProfileSettingsSidebarItemCategories } from "@/components/settings/profile/sidebar/item-categories";
import { ProjectSettingsSidebarItemCategories } from "@/components/settings/project/sidebar/item-categories";
import { WorkspaceSettingsSidebarItemCategories } from "@/components/settings/workspace/sidebar/item-categories";
import { filterSettingsCategories, normalizeSettingsSearchText } from "@/components/settings/sidebar/search-config";

const mockPush = vi.fn();
let mockLocale: "en" | "zh-CN" = "zh-CN";
let mockPathname = "/team-alpha/settings/";
let mockWorkspaceRole: EUserWorkspaceRoles | null = EUserWorkspaceRoles.ADMIN;
let mockProjectRole: EUserProjectRoles | null = EUserProjectRoles.ADMIN;
let mockDirectProjectRole: EUserProjectRoles | null = EUserProjectRoles.ADMIN;

const localeDictionaries = {
  en: [enCommon, enProjectSettings, enSettings, enTemplate, enWorkItemType, enWorkflow, enWorkspaceSettings],
  "zh-CN": [zhCommon, zhProjectSettings, zhSettings, zhTemplate, zhWorkItemType, zhWorkflow, zhWorkspaceSettings],
} as const;

function lookupTranslation(locale: "en" | "zh-CN", key: string): string {
  const parts = key.split(".");
  for (const dict of localeDictionaries[locale]) {
    let cursor: unknown = dict;
    for (const part of parts) {
      if (cursor && typeof cursor === "object" && part in cursor) {
        cursor = (cursor as Record<string, unknown>)[part];
      } else {
        cursor = undefined;
        break;
      }
    }
    if (typeof cursor === "string") return cursor;
  }
  return key;
}

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string) => lookupTranslation(mockLocale, key),
    currentLocale: mockLocale,
  }),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
}));

vi.mock("@/hooks/use-app-router", () => ({
  useAppRouter: () => ({ push: mockPush }),
}));

vi.mock("@/hooks/store/use-workspace", () => ({
  useWorkspace: () => ({ workspaces: {} }),
}));

vi.mock("@/hooks/store/user", () => ({
  useUserPermissions: () => ({
    allowPermissions: (
      allowedRoles: number[],
      level: EUserPermissionsLevel,
      _workspaceSlug?: string,
      _projectId?: string
    ) => {
      if (level === EUserPermissionsLevel.WORKSPACE) {
        return mockWorkspaceRole !== null && allowedRoles.includes(mockWorkspaceRole);
      }
      return mockProjectRole !== null && allowedRoles.includes(mockProjectRole);
    },
    allowDirectProjectPermissions: (allowedRoles: number[]) =>
      mockDirectProjectRole !== null && allowedRoles.includes(mockDirectProjectRole),
  }),
}));

function RouteSwitchControls() {
  const navigate = useNavigate();
  return (
    <div>
      <button type="button" onClick={() => navigate("/team-beta/settings/")}>
        switch-workspace
      </button>
      <button type="button" onClick={() => navigate("/team-alpha/settings/projects/proj-2/")}>
        switch-project
      </button>
    </div>
  );
}

function renderWorkspaceSidebar(initialEntry = "/team-alpha/settings/") {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route
          path="/:workspaceSlug/settings/*"
          element={
            <>
              <RouteSwitchControls />
              <WorkspaceSettingsSidebarItemCategories />
            </>
          }
        />
      </Routes>
    </MemoryRouter>
  );
}

function ProjectSidebarRouteHarness() {
  const { projectId = "proj-1" } = useParams();
  return (
    <>
      <RouteSwitchControls />
      <ProjectSettingsSidebarItemCategories projectId={projectId} />
    </>
  );
}

function renderProjectSidebar(projectId = "proj-1", workspaceSlug = "team-alpha") {
  return render(
    <MemoryRouter initialEntries={[`/${workspaceSlug}/settings/projects/${projectId}/`]}>
      <Routes>
        <Route path="/:workspaceSlug/settings/projects/:projectId/*" element={<ProjectSidebarRouteHarness />} />
      </Routes>
    </MemoryRouter>
  );
}

beforeEach(() => {
  mockPush.mockReset();
  mockLocale = "zh-CN";
  mockPathname = "/team-alpha/settings/";
  mockWorkspaceRole = EUserWorkspaceRoles.ADMIN;
  mockProjectRole = EUserProjectRoles.ADMIN;
  mockDirectProjectRole = EUserProjectRoles.ADMIN;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("filterSettingsCategories pure helpers", () => {
  it("normalizes full-width spaces, repeated whitespace, and casing", () => {
    expect(normalizeSettingsSearchText("　Auto   Archive　")).toBe("auto archive");
  });

  it("matches by localized label, category title, and multi-token bilingual aliases", () => {
    const t = (key: string) => lookupTranslation("zh-CN", key);
    const categories = [
      {
        category: "work-structure",
        label: "common.work_structure",
        items: [
          { key: "automations", i18n_label: "project_settings.automations.label" },
          { key: "labels", i18n_label: "common.labels" },
        ],
      },
      {
        category: "features",
        label: "common.features",
        items: [{ key: "features_intake", i18n_label: "project_settings.features.intake.short_title" }],
      },
    ];

    expect(
      filterSettingsCategories({ categories, query: "自动 归档", t, scope: "project" }).map((c) => c.items[0]?.key)
    ).toEqual(["automations"]);

    expect(
      filterSettingsCategories({ categories, query: "收集", t, scope: "project" }).map((c) => c.items[0]?.key)
    ).toEqual(["features_intake"]);

    expect(
      filterSettingsCategories({ categories, query: "工作结构 标签", t, scope: "project" }).map((c) => c.items[0]?.key)
    ).toEqual(["labels"]);
  });
});

describe("Workspace settings sidebar search", () => {
  it("supports Chinese, English, alias, and category matching while hiding empty categories", () => {
    renderWorkspaceSidebar();
    const searchInput = screen.getByPlaceholderText("搜索设置...");

    // Alias match: "csv" -> Exports ("导出"), and hides "Developer" category
    fireEvent.change(searchInput, { target: { value: "csv" } });
    expect(screen.getByRole("link", { name: "导出" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "常规" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Webhooks" })).toBeNull();
    expect(screen.queryByText("开发者")).toBeNull();

    // Category match in Chinese: "开发者" -> Webhooks, hides "管理"
    fireEvent.change(searchInput, { target: { value: "开发者" } });
    expect(screen.getByRole("link", { name: "Webhooks" })).toBeTruthy();
    expect(screen.queryByText("管理")).toBeNull();
    expect(screen.queryByRole("link", { name: "导出" })).toBeNull();
  });

  it("never leaks restricted workspace items to Member or Guest users", () => {
    // Member cannot see billing-and-plans or webhooks
    mockWorkspaceRole = EUserWorkspaceRoles.MEMBER;
    const { unmount } = renderWorkspaceSidebar();

    const memberInput = screen.getByPlaceholderText("搜索设置...");
    fireEvent.change(memberInput, { target: { value: "webhooks" } });
    expect(screen.queryByRole("link", { name: "Webhooks" })).toBeNull();
    expect(screen.getByText("未找到匹配的设置项")).toBeTruthy();

    fireEvent.change(memberInput, { target: { value: "billing" } });
    expect(screen.queryByRole("link", { name: "账单与计划" })).toBeNull();
    expect(screen.getByText("未找到匹配的设置项")).toBeTruthy();

    // Member CAN still search general/members/exports
    fireEvent.change(memberInput, { target: { value: "导出" } });
    expect(screen.getByRole("link", { name: "导出" })).toBeTruthy();
    unmount();

    // Guest has zero accessible workspace settings
    mockWorkspaceRole = EUserWorkspaceRoles.GUEST;
    renderWorkspaceSidebar();
    const guestInput = screen.getByPlaceholderText("搜索设置...");
    fireEvent.change(guestInput, { target: { value: "general" } });
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("未找到匹配的设置项")).toBeTruthy();
  });

  it("clears the search query automatically when switching workspaces", () => {
    renderWorkspaceSidebar("/team-alpha/settings/");

    const input = screen.getByPlaceholderText("搜索设置...") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "webhooks" } });
    expect(input.value).toBe("webhooks");
    expect(screen.queryByRole("link", { name: "常规" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "switch-workspace" }));

    expect((screen.getByPlaceholderText("搜索设置...") as HTMLInputElement).value).toBe("");
    expect(screen.getByRole("link", { name: "常规" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Webhooks" })).toBeTruthy();
  });
});

describe("Project settings sidebar search", () => {
  it("matches Chinese labels, English keys/aliases, and English locale labels", () => {
    const { unmount } = renderProjectSidebar("proj-1");
    const zhInput = screen.getByPlaceholderText("搜索设置...");

    // Chinese alias: 自动提醒 -> 自动化
    fireEvent.change(zhInput, { target: { value: "自动提醒" } });
    expect(screen.getByRole("link", { name: "自动化" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "常规" })).toBeNull();
    expect(screen.queryByText("功能")).toBeNull();

    // Bilingual intake alias: 收集 and legacy 接收 / intake all match 收集
    fireEvent.change(zhInput, { target: { value: "收集" } });
    expect(screen.getByRole("link", { name: "收集" })).toBeTruthy();

    fireEvent.change(zhInput, { target: { value: "接收" } });
    expect(screen.getByRole("link", { name: "收集" })).toBeTruthy();

    fireEvent.change(zhInput, { target: { value: "intake" } });
    expect(screen.getByRole("link", { name: "收集" })).toBeTruthy();

    // English & legacy aliases in Chinese UI: sla -> SLA, templates / 工作项模板 -> 模板
    fireEvent.change(zhInput, { target: { value: "sla" } });
    expect(screen.getByRole("link", { name: "SLA" })).toBeTruthy();

    fireEvent.change(zhInput, { target: { value: "templates" } });
    expect(screen.getByRole("link", { name: "模板" })).toBeTruthy();

    fireEvent.change(zhInput, { target: { value: "工作项模板" } });
    expect(screen.getByRole("link", { name: "模板" })).toBeTruthy();
    unmount();

    // English UI locale also works with both EN and ZH queries
    mockLocale = "en";
    renderProjectSidebar("proj-1");
    const enInput = screen.getByPlaceholderText("Search settings...");
    fireEvent.change(enInput, { target: { value: "工作流" } });
    expect(screen.getByRole("link", { name: "Workflows" })).toBeTruthy();
  });

  it("enforces allowPermissions and directAccessOnly before searching", () => {
    // 1. Project Member: cannot search ADMIN-only settings (automations, sla, features)
    mockProjectRole = EUserProjectRoles.MEMBER;
    mockDirectProjectRole = EUserProjectRoles.MEMBER;
    const { unmount: unmountMember } = renderProjectSidebar("proj-1");
    const memberInput = screen.getByPlaceholderText("搜索设置...");

    fireEvent.change(memberInput, { target: { value: "自动化" } });
    expect(screen.queryByRole("link", { name: "自动化" })).toBeNull();
    expect(screen.getByText("未找到匹配的设置项")).toBeTruthy();

    fireEvent.change(memberInput, { target: { value: "sla" } });
    expect(screen.queryByRole("link", { name: "SLA" })).toBeNull();
    expect(screen.getByText("未找到匹配的设置项")).toBeTruthy();

    // Direct member CAN search recurring_work_items
    fireEvent.change(memberInput, { target: { value: "重复" } });
    expect(screen.getByRole("link", { name: "重复工作项" })).toBeTruthy();
    unmountMember();

    // 2. Workspace Admin who is NOT a direct project member: allowPermissions=true, allowDirectProjectPermissions=false
    mockProjectRole = EUserProjectRoles.ADMIN;
    mockDirectProjectRole = null;
    const { unmount: unmountIndirect } = renderProjectSidebar("proj-1");
    const indirectInput = screen.getByPlaceholderText("搜索设置...");

    fireEvent.change(indirectInput, { target: { value: "recurring" } });
    expect(screen.queryByRole("link", { name: "重复工作项" })).toBeNull();
    expect(screen.getByText("未找到匹配的设置项")).toBeTruthy();
    unmountIndirect();

    // 3. Project Guest: can only see General & Members
    mockProjectRole = EUserProjectRoles.GUEST;
    mockDirectProjectRole = EUserProjectRoles.GUEST;
    renderProjectSidebar("proj-1");
    const guestInput = screen.getByPlaceholderText("搜索设置...");

    fireEvent.change(guestInput, { target: { value: "工作流" } });
    expect(screen.queryByRole("link", { name: "工作流" })).toBeNull();
    expect(screen.getByText("未找到匹配的设置项")).toBeTruthy();

    fireEvent.change(guestInput, { target: { value: "成员" } });
    expect(screen.getByRole("link", { name: "成员" })).toBeTruthy();
  });

  it("clears the search query automatically when switching projects", () => {
    renderProjectSidebar("proj-1");

    const input = screen.getByPlaceholderText("搜索设置...") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "sla" } });
    expect(input.value).toBe("sla");
    expect(screen.queryByRole("link", { name: "常规" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "switch-project" }));

    expect((screen.getByPlaceholderText("搜索设置...") as HTMLInputElement).value).toBe("");
    expect(screen.getByRole("link", { name: "常规" })).toBeTruthy();
  });

  it("supports cyclic ArrowDown/ArrowUp highlighting, Enter navigation, Esc clear, and does not hijack Cmd/Ctrl+K", () => {
    const documentKeyDownSpy = vi.fn();
    document.addEventListener("keydown", documentKeyDownSpy);

    try {
      renderProjectSidebar("proj-1");
      const input = screen.getByPlaceholderText("搜索设置...") as HTMLInputElement;
      input.focus();

      // Search "模板" -> matches only "工作项模板", wait let's search "工作" -> matches "工作项类型", "工作项模板", "工作流", "重复工作项"
      fireEvent.change(input, { target: { value: "工作" } });

      const items = screen.getAllByRole("link");
      expect(items.length).toBeGreaterThanOrEqual(3);

      // First item highlighted automatically on query match
      const firstRow = items[0]!.closest("[data-highlighted]");
      expect(firstRow?.getAttribute("data-highlighted")).toBe("true");
      expect(input.getAttribute("aria-activedescendant")).toBe(firstRow?.id);

      // ArrowDown moves highlight to second item
      fireEvent.keyDown(input, { key: "ArrowDown" });
      const secondRow = items[1]!.closest("[data-highlighted]");
      expect(secondRow?.getAttribute("data-highlighted")).toBe("true");
      expect(input.getAttribute("aria-activedescendant")).toBe(secondRow?.id);

      // ArrowUp wraps back to first item, then to last item
      fireEvent.keyDown(input, { key: "ArrowUp" });
      expect(items[0]!.closest("[data-highlighted]")?.getAttribute("data-highlighted")).toBe("true");

      fireEvent.keyDown(input, { key: "ArrowUp" });
      const lastRow = items[items.length - 1]!.closest("[data-highlighted]");
      expect(lastRow?.getAttribute("data-highlighted")).toBe("true");

      // Enter navigates to currently highlighted item
      fireEvent.keyDown(input, { key: "Enter" });
      expect(mockPush).toHaveBeenCalledTimes(1);
      expect(mockPush).toHaveBeenCalledWith(items[items.length - 1]!.getAttribute("href"));

      // Cmd+K and Ctrl+K bubble up to document without preventDefault
      const cmdK = new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true, cancelable: true });
      input.dispatchEvent(cmdK);
      expect(cmdK.defaultPrevented).toBe(false);
      expect(documentKeyDownSpy).toHaveBeenCalled();

      const ctrlK = new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true });
      input.dispatchEvent(ctrlK);
      expect(ctrlK.defaultPrevented).toBe(false);

      // IME composing does not trigger Enter navigation or Esc clear
      fireEvent.keyDown(input, { key: "Enter", isComposing: true });
      expect(mockPush).toHaveBeenCalledTimes(1);

      // Esc clears query and resets highlight
      fireEvent.keyDown(input, { key: "Escape" });
      expect(input.value).toBe("");
      expect(input.getAttribute("aria-activedescendant")).toBeNull();
    } finally {
      document.removeEventListener("keydown", documentKeyDownSpy);
    }
  });

  it("renders compact zero-match empty state and supports clearing via inline button and empty-state CTA", () => {
    renderProjectSidebar("proj-1");
    const input = screen.getByPlaceholderText("搜索设置...") as HTMLInputElement;

    // Inline clear button clears query and keeps focus
    fireEvent.change(input, { target: { value: "sla" } });
    const inlineClear = screen.getByRole("button", { name: "清除搜索" });
    fireEvent.click(inlineClear);
    expect(input.value).toBe("");
    expect(document.activeElement).toBe(input);
    expect(screen.getByRole("link", { name: "常规" })).toBeTruthy();

    // Zero-match empty state
    fireEvent.change(input, { target: { value: "zzzz" } });
    expect(screen.getByText("未找到匹配的设置项")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();

    // Empty-state clear button restores full menu
    const clearButtons = screen.getAllByRole("button", { name: "清除搜索" });
    fireEvent.click(clearButtons[clearButtons.length - 1]!);
    expect(input.value).toBe("");
    expect(screen.getByRole("link", { name: "常规" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "自动化" })).toBeTruthy();
  });
});

describe("Profile settings sidebar lightweight reuse", () => {
  it("filters profile settings items and activates tab on Enter", () => {
    const updateActiveTab = vi.fn();
    render(
      <MemoryRouter>
        <ProfileSettingsSidebarItemCategories activeTab="general" updateActiveTab={updateActiveTab} />
      </MemoryRouter>
    );

    const input = screen.getByPlaceholderText("搜索设置...");
    fireEvent.change(input, { target: { value: "令牌" } });

    expect(screen.getByRole("button", { name: "个人访问令牌" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "偏好设置" })).toBeNull();

    fireEvent.keyDown(input, { key: "Enter" });
    expect(updateActiveTab).toHaveBeenCalledWith("api-tokens");
  });
});
