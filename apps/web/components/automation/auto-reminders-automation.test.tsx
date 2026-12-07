/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { AxiosHeaders } from "axios";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dueDateReminderService, dueDateReminderSettingsPath } from "@/services/project/due-date-reminder.service";
import { AutoRemindersAutomation } from "./auto-reminders-automation";

const setToastMock = vi.fn();
let isDirectAdminMock = true;

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params?.days !== undefined ? `${key}:${params.days}` : key),
  }),
}));

vi.mock("@plane/blocks/toast", () => ({
  setToast: (...args: unknown[]) => setToastMock(...args),
}));

vi.mock("@/hooks/store/user", () => ({
  useUserPermissions: () => ({
    allowDirectProjectPermissions: () => isDirectAdminMock,
  }),
}));

const okResponse = (data: unknown) => ({
  data,
  status: 200,
  statusText: "OK",
  headers: {},
  config: { headers: new AxiosHeaders() },
});

function mount() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
      <AutoRemindersAutomation workspaceSlug="team" projectId="proj-1" />
    </SWRConfig>
  );
}

describe("AutoRemindersAutomation", () => {
  beforeEach(() => {
    if (!window.PointerEvent) vi.stubGlobal("PointerEvent", window.MouseEvent);
    isDirectAdminMock = true;
    setToastMock.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("loads settings, enables reminders, toggles channels, preserves lead_days on disable, and rolls back on error", async () => {
    const path = dueDateReminderSettingsPath("team", "proj-1");
    const getSpy = vi.spyOn(dueDateReminderService, "get").mockResolvedValue(
      okResponse({
        enabled: false,
        lead_days: 3,
        in_app_enabled: true,
        email_enabled: false,
      })
    );
    const patchSpy = vi
      .spyOn(dueDateReminderService, "patch")
      .mockResolvedValueOnce(
        okResponse({
          enabled: true,
          lead_days: 3,
          in_app_enabled: true,
          email_enabled: false,
        })
      )
      .mockResolvedValueOnce(
        okResponse({
          enabled: true,
          lead_days: 3,
          in_app_enabled: true,
          email_enabled: true,
        })
      )
      .mockRejectedValueOnce(new Error("network error"))
      .mockResolvedValueOnce(
        okResponse({
          enabled: false,
          lead_days: 3,
          in_app_enabled: true,
          email_enabled: true,
        })
      );

    mount();

    const toggle = await screen.findByRole("switch", { name: "project_settings.automations.auto-remind.title" });
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
    expect(getSpy).toHaveBeenCalledWith(path);

    // Enable reminders
    fireEvent.click(toggle);
    await waitFor(() => expect(patchSpy).toHaveBeenNthCalledWith(1, path, { enabled: true }));
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    expect(setToastMock).toHaveBeenCalledWith(
      expect.objectContaining({ type: "success", message: "project_settings.automations.auto-remind.toast.success" })
    );

    // Enable email channel
    const emailCheckbox = screen.getByRole("checkbox", { name: "project_settings.automations.auto-remind.email" });
    fireEvent.click(emailCheckbox);
    await waitFor(() => expect(patchSpy).toHaveBeenNthCalledWith(2, path, { email_enabled: true }));
    await waitFor(() => expect(emailCheckbox.getAttribute("aria-checked")).toBe("true"));

    // Failed update rolls back optimistic change and emits error toast
    fireEvent.click(emailCheckbox);
    await waitFor(() => expect(patchSpy).toHaveBeenNthCalledWith(3, path, { email_enabled: false }));
    await waitFor(() => expect(emailCheckbox.getAttribute("aria-checked")).toBe("true"));
    expect(setToastMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: "error", message: "project_settings.automations.auto-remind.toast.error" })
    );

    // Disabling sends only { enabled: false }, preserving lead_days
    fireEvent.click(toggle);
    await waitFor(() => expect(patchSpy).toHaveBeenNthCalledWith(4, path, { enabled: false }));
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
  });

  it("blocks API fetch and disables controls when user is not a direct project admin", () => {
    isDirectAdminMock = false;
    const getSpy = vi.spyOn(dueDateReminderService, "get");

    mount();

    const toggle = screen.getByRole("switch", { name: "project_settings.automations.auto-remind.title" });
    expect(toggle.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("project_settings.automations.auto-remind.admin_only")).toBeTruthy();
    expect(getSpy).not.toHaveBeenCalled();
  });
});
