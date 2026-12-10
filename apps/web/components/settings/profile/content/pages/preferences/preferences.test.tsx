/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import fs from "node:fs";
import path from "node:path";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { runInAction } from "mobx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import enCommon from "../../../../../../../../packages/i18n/src/locales/en/common.json";
import enSettings from "../../../../../../../../packages/i18n/src/locales/en/settings.json";
import { PROFILE_SETTINGS_TABS } from "@plane/constants";
import type { TUserProfile } from "@plane/types";
import { EStartOfTheWeek } from "@plane/types";
import { useProjectsAppPowerKCommands } from "@/components/power-k/config/commands";
import { PROFILE_SETTINGS_PAGES_MAP } from "@/components/settings/profile/content/pages";
import { PreferencesProfileSettings } from "@/components/settings/profile/content/pages/preferences";
import type { CoreRootStore } from "@/store/root.store";
import { ProfileStore } from "@/store/user/profile.store";

const mocks = vi.hoisted(() => ({
  toast: vi.fn(),
  updateUserProfileImpl: vi.fn(),
  updateCurrentUser: vi.fn(),
  profileStore: null as ProfileStore | null,
}));

function lookupEn(key: string, options?: Record<string, unknown>): string {
  const parts = key.split(".");
  for (const dict of [enSettings, enCommon]) {
    let cur: unknown = dict;
    for (const part of parts) {
      if (cur && typeof cur === "object" && part in cur) {
        cur = (cur as Record<string, unknown>)[part];
      } else {
        cur = undefined;
        break;
      }
    }
    if (typeof cur === "string") {
      if (!options) return cur;
      return Object.entries(options).reduce((acc, [k, v]) => acc.replaceAll(`{${k}}`, String(v)), cur);
    }
  }
  return key;
}

vi.mock("@plane/i18n", () => ({
  SUPPORTED_LANGUAGES: [
    { value: "en", label: "English" },
    { value: "zh-CN", label: "简体中文" },
  ],
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => lookupEn(key, options),
  }),
}));

vi.mock("@plane/blocks/toast", () => ({
  setToast: (args: unknown) => mocks.toast(args),
  setPromiseToast: vi.fn(),
}));

vi.mock("next-themes", () => ({
  useTheme: () => ({ theme: "light", setTheme: vi.fn() }),
}));

vi.mock("@/components/core/theme/theme-switch", () => ({
  ThemeSwitch: () => <div data-testid="theme-switch" />,
}));

vi.mock("@/components/core/theme/custom-theme-selector", () => ({
  CustomThemeSelector: () => null,
}));

vi.mock("@/components/global/timezone-select", () => ({
  TimezoneSelect: ({ value }: { value: string }) => <div data-testid="timezone-select">{value}</div>,
}));

vi.mock("@/hooks/store/user", () => ({
  useUser: () => ({
    data: { id: "user-1", user_timezone: "Asia/Shanghai" },
    updateCurrentUser: mocks.updateCurrentUser,
    userProfile: { data: mocks.profileStore?.data },
    permission: { allowPermissions: () => true },
  }),
  useUserProfile: () => mocks.profileStore!,
  useUserPermissions: () => ({
    allowPermissions: () => true,
  }),
}));

vi.mock("@/hooks/store/use-app-theme", () => ({
  useAppTheme: () => ({ toggleSidebar: vi.fn() }),
}));

vi.mock("@/hooks/store/use-command-palette", () => ({
  useCommandPalette: () => ({
    toggleCreateProjectModal: vi.fn(),
    toggleCreateIssueModal: vi.fn(),
    toggleCreatePageModal: vi.fn(),
    toggleCreateCycleModal: vi.fn(),
    toggleCreateModuleModal: vi.fn(),
    toggleCreateViewModal: vi.fn(),
  }),
}));

vi.mock("@/hooks/store/use-workspace", () => ({
  useWorkspace: () => ({
    workspaces: {},
    currentWorkspace: { id: "ws-1", slug: "team" },
  }),
}));

vi.mock("@/hooks/store/use-project", () => ({
  useProject: () => ({
    workspaceProjectIds: [],
    getPartialProjectById: () => undefined,
  }),
}));

vi.mock("@/hooks/store/use-power-k", () => ({
  usePowerK: () => ({
    togglePowerKModal: vi.fn(),
    toggleShortcutsListModal: vi.fn(),
    setActiveContext: vi.fn(),
    setActivePage: vi.fn(),
    focusTopNavSearch: vi.fn(),
  }),
}));

vi.mock("@/hooks/use-app-router", () => ({
  useAppRouter: () => ({ push: vi.fn() }),
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ workspaceSlug: "team" }),
  usePathname: () => "/settings/profile/preferences",
}));

vi.mock("@/components/power-k/ui/pages/context-based", () => ({
  usePowerKContextBasedActions: () => [],
}));

describe("Profile preferences, smooth cursor CSS, profile tabs & Power K regression", () => {
  beforeEach(() => {
    if (typeof Element !== "undefined" && !Element.prototype.getAnimations) {
      Reflect.defineProperty(Element.prototype, "getAnimations", {
        value: () => [],
        configurable: true,
      });
    }
    if (!window.PointerEvent) vi.stubGlobal("PointerEvent", window.MouseEvent);
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    );
    document.documentElement.removeAttribute("data-smooth-cursor");
    const store = new ProfileStore({} as CoreRootStore);
    runInAction(() => {
      store.data = {
        id: "prof-1",
        user: "user-1",
        role: undefined,
        last_workspace_id: undefined,
        theme: { theme: "light", primary: undefined, background: undefined, darkPalette: false },
        onboarding_step: {
          workspace_join: true,
          profile_complete: true,
          workspace_create: true,
          workspace_invite: true,
        },
        is_onboarded: true,
        is_tour_completed: true,
        use_case: undefined,
        billing_address_country: undefined,
        billing_address: undefined,
        has_billing_address: false,
        has_marketing_email_consent: false,
        language: "en",
        created_at: "",
        updated_at: "",
        start_of_the_week: EStartOfTheWeek.SUNDAY,
        is_smooth_cursor_enabled: false,
        submit_on_enter: false,
        calendar_show_weekends: null,
      };
    });
    vi.spyOn(store.userService, "updateCurrentUserProfile").mockImplementation((payload) =>
      mocks.updateUserProfileImpl(payload)
    );
    mocks.profileStore = store;
    mocks.updateUserProfileImpl.mockResolvedValue({});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    mocks.toast.mockReset();
    mocks.updateUserProfileImpl.mockReset();
    document.documentElement.removeAttribute("data-smooth-cursor");
  });

  it("renders all preference controls with OS-aware shortcut description and persists/rolls back smooth cursor & submit_on_enter", async () => {
    Object.defineProperty(window.navigator, "userAgent", {
      value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      configurable: true,
    });

    const { unmount } = render(<PreferencesProfileSettings />);

    expect(screen.getByText("Smooth Cursor")).toBeTruthy();
    expect(screen.getByText("Submit comments with Enter")).toBeTruthy();
    expect(screen.getByText(/⌘ \+ Enter/)).toBeTruthy();
    expect(screen.getByText("Calendar weekends")).toBeTruthy();
    expect(screen.getByText("First day of the week")).toBeTruthy();

    // Smooth cursor toggle -> sets data-smooth-cursor="true", then rolls back on error
    const smoothSwitch = screen.getByRole("switch", { name: "Smooth Cursor" });
    expect(smoothSwitch.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(smoothSwitch);
    await waitFor(() => expect(mocks.updateUserProfileImpl).toHaveBeenCalledWith({ is_smooth_cursor_enabled: true }));
    expect(document.documentElement.getAttribute("data-smooth-cursor")).toBe("true");
    expect(smoothSwitch.getAttribute("aria-checked")).toBe("true");

    mocks.updateUserProfileImpl.mockRejectedValueOnce(new Error("fail"));
    fireEvent.click(smoothSwitch);
    await waitFor(() =>
      expect(mocks.toast).toHaveBeenLastCalledWith(
        expect.objectContaining({
          type: "error",
          message: "Failed to update smooth cursor preference",
        })
      )
    );
    expect(document.documentElement.getAttribute("data-smooth-cursor")).toBe("true");
    expect(smoothSwitch.getAttribute("aria-checked")).toBe("true");

    // Submit on Enter toggle + error rollback
    const submitSwitch = screen.getByRole("switch", { name: "Submit comments with Enter" });
    fireEvent.click(submitSwitch);
    await waitFor(() => expect(mocks.updateUserProfileImpl).toHaveBeenCalledWith({ submit_on_enter: true }));
    expect(submitSwitch.getAttribute("aria-checked")).toBe("true");

    mocks.updateUserProfileImpl.mockRejectedValueOnce(new Error("fail"));
    fireEvent.click(submitSwitch);
    await waitFor(() =>
      expect(mocks.toast).toHaveBeenLastCalledWith(
        expect.objectContaining({
          type: "error",
          message: "Failed to update comment submit shortcut",
        })
      )
    );
    expect(submitSwitch.getAttribute("aria-checked")).toBe("true");

    unmount();

    // Windows OS renders Ctrl + Enter
    Object.defineProperty(window.navigator, "userAgent", {
      value: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
      configurable: true,
    });
    render(<PreferencesProfileSettings />);
    expect(screen.getByText(/Ctrl \+ Enter/)).toBeTruthy();
  });

  it("updates calendar_show_weekends across all 3 states and rolls back on failure", async () => {
    render(<PreferencesProfileSettings />);

    const weekendsTrigger = screen.getByRole("combobox", { name: "Calendar weekends" });
    expect(weekendsTrigger.textContent).toContain("Follow view");

    const openSelectAndChoose = async (optionLabel: string) => {
      fireEvent.pointerDown(weekendsTrigger);
      fireEvent.click(weekendsTrigger);
      const option = await screen.findByRole("option", { name: optionLabel });
      fireEvent.pointerMove(option);
      fireEvent.pointerDown(option);
      fireEvent.mouseDown(option);
      fireEvent.mouseUp(option);
      fireEvent.click(option);
    };

    await openSelectAndChoose("Always show");
    await waitFor(() => expect(mocks.updateUserProfileImpl).toHaveBeenCalledWith({ calendar_show_weekends: true }));
    expect(weekendsTrigger.textContent).toContain("Always show");

    await openSelectAndChoose("Always hide");
    await waitFor(() => expect(mocks.updateUserProfileImpl).toHaveBeenCalledWith({ calendar_show_weekends: false }));
    expect(weekendsTrigger.textContent).toContain("Always hide");

    mocks.updateUserProfileImpl.mockRejectedValueOnce(new Error("fail"));
    await openSelectAndChoose("Follow view");
    await waitFor(() =>
      expect(mocks.toast).toHaveBeenLastCalledWith(
        expect.objectContaining({
          type: "error",
          message: "Failed to update calendar weekends preference",
        })
      )
    );
    expect(weekendsTrigger.textContent).toContain("Always hide");
  });

  it("defines smooth cursor CSS rules and reduced-motion degradation in globals.css", () => {
    const globalsCss = fs.readFileSync(path.resolve(process.cwd(), "styles/globals.css"), "utf8");
    expect(globalsCss).toContain('[data-smooth-cursor="true"]');
    expect(globalsCss).toContain("@media (prefers-reduced-motion: reduce)");
    expect(globalsCss).toContain("transition: none !important");
  });

  it("preserves all CE /settings/profile/* independent tabs and all 6 Power K command groups", () => {
    expect(PROFILE_SETTINGS_TABS).toEqual(["general", "security", "preferences", "notifications", "api-tokens"]);
    for (const tab of PROFILE_SETTINGS_TABS) {
      expect(PROFILE_SETTINGS_PAGES_MAP[tab]).toBeDefined();
    }

    function PowerKProbe() {
      const commands = useProjectsAppPowerKCommands();
      const groups = Array.from(new Set(commands.map((c) => c.group)));
      return <div data-testid="powerk-groups">{groups.join(",")}</div>;
    }

    render(<PowerKProbe />);
    const renderedGroups = (screen.getByTestId("powerk-groups").textContent ?? "").split(",");
    expect(renderedGroups).toHaveLength(6);
    expect(renderedGroups).toEqual(
      expect.arrayContaining(["account", "create", "help", "miscellaneous", "navigation", "preferences"])
    );
  });

  it("serializes rapid cross-control preference clicks and preserves updates when stale full responses or partial errors occur", async () => {
    const baseline = { ...mocks.profileStore!.data };
    const deferreds: Array<{ resolve: (val: TUserProfile) => void; reject: (err: Error) => void }> = [];
    mocks.updateUserProfileImpl.mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          deferreds.push({ resolve, reject });
        })
    );

    render(<PreferencesProfileSettings />);

    const smoothSwitch = screen.getByRole("switch", { name: "Smooth Cursor" });
    const submitSwitch = screen.getByRole("switch", { name: "Submit comments with Enter" });
    const weekendsTrigger = screen.getByRole("combobox", { name: "Calendar weekends" });

    // Rapidly toggle Smooth Cursor, Submit on Enter, and Calendar weekends before any request resolves
    fireEvent.click(smoothSwitch);
    fireEvent.click(submitSwitch);
    fireEvent.pointerDown(weekendsTrigger);
    fireEvent.click(weekendsTrigger);
    const hideOption = await screen.findByRole("option", { name: "Always hide" });
    fireEvent.pointerMove(hideOption);
    fireEvent.pointerDown(hideOption);
    fireEvent.mouseDown(hideOption);
    fireEvent.mouseUp(hideOption);
    fireEvent.click(hideOption);

    // Only the first request should be in flight; all 3 controls reflect optimistic state
    expect(mocks.updateUserProfileImpl).toHaveBeenCalledTimes(1);
    expect(mocks.updateUserProfileImpl).toHaveBeenNthCalledWith(1, { is_smooth_cursor_enabled: true });
    expect(smoothSwitch.getAttribute("aria-checked")).toBe("true");
    expect(submitSwitch.getAttribute("aria-checked")).toBe("true");
    expect(weekendsTrigger.textContent).toContain("Always hide");

    // 1st request returns stale full payload with old submit_on_enter=false and calendar_show_weekends=null
    deferreds[0].resolve({
      ...baseline,
      is_smooth_cursor_enabled: true,
      submit_on_enter: false,
      calendar_show_weekends: null,
    });
    await waitFor(() => expect(mocks.updateUserProfileImpl).toHaveBeenCalledTimes(2));
    expect(mocks.updateUserProfileImpl).toHaveBeenNthCalledWith(2, { submit_on_enter: true });
    expect(submitSwitch.getAttribute("aria-checked")).toBe("true");
    expect(weekendsTrigger.textContent).toContain("Always hide");

    // 2nd request fails: only submit_on_enter rolls back
    deferreds[1].reject(new Error("network fail"));
    await waitFor(() => expect(mocks.updateUserProfileImpl).toHaveBeenCalledTimes(3));
    expect(mocks.updateUserProfileImpl).toHaveBeenNthCalledWith(3, { calendar_show_weekends: false });
    expect(smoothSwitch.getAttribute("aria-checked")).toBe("true");
    expect(submitSwitch.getAttribute("aria-checked")).toBe("false");
    expect(weekendsTrigger.textContent).toContain("Always hide");

    // 3rd request succeeds
    deferreds[2].resolve({
      ...baseline,
      is_smooth_cursor_enabled: true,
      submit_on_enter: false,
      calendar_show_weekends: false,
    });
    await waitFor(() =>
      expect(mocks.toast).toHaveBeenLastCalledWith(
        expect.objectContaining({
          type: "success",
          message: "Calendar weekends preference updated",
        })
      )
    );

    expect(mocks.profileStore!.data.is_smooth_cursor_enabled).toBe(true);
    expect(mocks.profileStore!.data.submit_on_enter).toBe(false);
    expect(mocks.profileStore!.data.calendar_show_weekends).toBe(false);
    expect(document.documentElement.getAttribute("data-smooth-cursor")).toBe("true");
    expect(smoothSwitch.getAttribute("aria-checked")).toBe("true");
    expect(submitSwitch.getAttribute("aria-checked")).toBe("false");
    expect(weekendsTrigger.textContent).toContain("Always hide");
  });
});
