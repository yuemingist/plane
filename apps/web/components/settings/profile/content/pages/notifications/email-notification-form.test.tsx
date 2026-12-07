/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UserService } from "@/services/user.service";
import { NotificationsProfileSettingsForm } from "./email-notification-form";

const setToastMock = vi.fn();

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@plane/blocks/toast", () => ({
  setToast: (...args: unknown[]) => setToastMock(...args),
}));

describe("NotificationsProfileSettingsForm", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    setToastMock.mockReset();
  });

  it("renders and updates due_date_reminder_email preference, reverting on error", async () => {
    if (!window.PointerEvent) vi.stubGlobal("PointerEvent", window.MouseEvent);
    const updateSpy = vi
      .spyOn(UserService.prototype, "updateCurrentUserEmailNotificationSettings")
      .mockResolvedValueOnce({ due_date_reminder_email: true })
      .mockRejectedValueOnce(new Error("fail"));

    render(
      <NotificationsProfileSettingsForm
        data={{
          property_change: true,
          state_change: true,
          issue_completed: true,
          comment: true,
          mention: true,
          due_date_reminder_email: false,
        }}
      />
    );

    const reminderSwitch = screen.getByRole("switch", { name: "automations.due_date_reminder_email.title" });
    expect(reminderSwitch.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(reminderSwitch);
    await waitFor(() => expect(updateSpy).toHaveBeenNthCalledWith(1, { due_date_reminder_email: true }));
    expect(reminderSwitch.getAttribute("aria-checked")).toBe("true");
    expect(setToastMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: "success", message: "email_notification_setting_updated_successfully" })
    );

    fireEvent.click(reminderSwitch);
    await waitFor(() => expect(updateSpy).toHaveBeenNthCalledWith(2, { due_date_reminder_email: false }));
    await waitFor(() => expect(reminderSwitch.getAttribute("aria-checked")).toBe("true"));
    expect(setToastMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: "error", message: "failed_to_update_email_notification_setting" })
    );
  });
});
