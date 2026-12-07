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

  it("serializes rapid concurrent toggles in click order and keeps UI aligned with final server state", async () => {
    if (!window.PointerEvent) vi.stubGlobal("PointerEvent", window.MouseEvent);

    let resolveFirst!: (val: unknown) => void;
    let resolveSecond!: (val: unknown) => void;
    const firstPromise = new Promise((resolve) => {
      resolveFirst = resolve;
    });
    const secondPromise = new Promise((resolve) => {
      resolveSecond = resolve;
    });

    const updateSpy = vi
      .spyOn(UserService.prototype, "updateCurrentUserEmailNotificationSettings")
      .mockReturnValueOnce(firstPromise)
      .mockReturnValueOnce(secondPromise);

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

    // Rapidly toggle false -> true -> false before the first PATCH settles
    fireEvent.click(reminderSwitch);
    fireEvent.click(reminderSwitch);

    // Second PATCH must NOT be sent before the first PATCH completes
    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(1));
    expect(updateSpy).toHaveBeenNthCalledWith(1, { due_date_reminder_email: true });
    expect(reminderSwitch.getAttribute("aria-checked")).toBe("false");

    // Resolve first PATCH -> only now should second PATCH fire
    resolveFirst({ due_date_reminder_email: true });
    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(2));
    expect(updateSpy).toHaveBeenNthCalledWith(2, { due_date_reminder_email: false });
    // Stale first response must not emit toast or flip UI to true
    expect(setToastMock).not.toHaveBeenCalled();

    // Resolve second PATCH -> UI strictly matches server persisted value
    resolveSecond({ due_date_reminder_email: false });
    await waitFor(() => expect(setToastMock).toHaveBeenCalledTimes(1));
    expect(reminderSwitch.getAttribute("aria-checked")).toBe("false");
    expect(setToastMock).toHaveBeenCalledWith(
      expect.objectContaining({ type: "success", message: "email_notification_setting_updated_successfully" })
    );
  });

  it("ignores stale earlier failure rollback when superseded by a newer toggle", async () => {
    if (!window.PointerEvent) vi.stubGlobal("PointerEvent", window.MouseEvent);

    let rejectFirst!: (err: unknown) => void;
    let resolveSecond!: (val: unknown) => void;
    const firstPromise = new Promise((_resolve, reject) => {
      rejectFirst = reject;
    });
    const secondPromise = new Promise((resolve) => {
      resolveSecond = resolve;
    });

    const updateSpy = vi
      .spyOn(UserService.prototype, "updateCurrentUserEmailNotificationSettings")
      .mockReturnValueOnce(firstPromise)
      .mockReturnValueOnce(secondPromise);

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

    fireEvent.click(reminderSwitch);
    fireEvent.click(reminderSwitch);

    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(1));
    rejectFirst(new Error("first failed"));

    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(2));
    expect(setToastMock).not.toHaveBeenCalled();

    resolveSecond({ due_date_reminder_email: false });
    await waitFor(() => expect(setToastMock).toHaveBeenCalledTimes(1));
    expect(reminderSwitch.getAttribute("aria-checked")).toBe("false");
  });

  it("serializes concurrent toggles across two different switches without stale snapshot overwrite", async () => {
    if (!window.PointerEvent) vi.stubGlobal("PointerEvent", window.MouseEvent);

    let resolveFirst!: (val: unknown) => void;
    let resolveSecond!: (val: unknown) => void;
    const firstPromise = new Promise((resolve) => {
      resolveFirst = resolve;
    });
    const secondPromise = new Promise((resolve) => {
      resolveSecond = resolve;
    });

    const updateSpy = vi
      .spyOn(UserService.prototype, "updateCurrentUserEmailNotificationSettings")
      .mockReturnValueOnce(firstPromise)
      .mockReturnValueOnce(secondPromise);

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

    const mentionSwitch = screen.getByRole("switch", { name: "mentions" });
    const reminderSwitch = screen.getByRole("switch", { name: "automations.due_date_reminder_email.title" });

    expect(mentionSwitch.getAttribute("aria-checked")).toBe("true");
    expect(reminderSwitch.getAttribute("aria-checked")).toBe("false");

    // Rapidly click two different switches concurrently
    fireEvent.click(mentionSwitch);
    fireEvent.click(reminderSwitch);

    // Only the first switch PATCH should be in flight; second switch must wait in the single form queue
    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(1));
    expect(updateSpy).toHaveBeenNthCalledWith(1, { mention: false });
    expect(mentionSwitch.getAttribute("aria-checked")).toBe("false");
    expect(reminderSwitch.getAttribute("aria-checked")).toBe("true");

    // Slow first response returns full row snapshot where due_date_reminder_email is still false;
    // UI must NOT revert reminderSwitch back to false while its queued update is pending.
    resolveFirst({
      property_change: true,
      state_change: true,
      issue_completed: true,
      comment: true,
      mention: false,
      due_date_reminder_email: false,
    });

    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(2));
    expect(updateSpy).toHaveBeenNthCalledWith(2, { due_date_reminder_email: true });
    expect(mentionSwitch.getAttribute("aria-checked")).toBe("false");
    expect(reminderSwitch.getAttribute("aria-checked")).toBe("true");

    resolveSecond({
      property_change: true,
      state_change: true,
      issue_completed: true,
      comment: true,
      mention: false,
      due_date_reminder_email: true,
    });

    await waitFor(() => expect(setToastMock).toHaveBeenCalledTimes(2));
    expect(mentionSwitch.getAttribute("aria-checked")).toBe("false");
    expect(reminderSwitch.getAttribute("aria-checked")).toBe("true");
  });

  it("rolls back only the failed switch when two different switches are queued sequentially", async () => {
    if (!window.PointerEvent) vi.stubGlobal("PointerEvent", window.MouseEvent);

    let rejectFirst!: (err: unknown) => void;
    let resolveSecond!: (val: unknown) => void;
    const firstPromise = new Promise((_resolve, reject) => {
      rejectFirst = reject;
    });
    const secondPromise = new Promise((resolve) => {
      resolveSecond = resolve;
    });

    const updateSpy = vi
      .spyOn(UserService.prototype, "updateCurrentUserEmailNotificationSettings")
      .mockReturnValueOnce(firstPromise)
      .mockReturnValueOnce(secondPromise);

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

    const mentionSwitch = screen.getByRole("switch", { name: "mentions" });
    const reminderSwitch = screen.getByRole("switch", { name: "automations.due_date_reminder_email.title" });

    fireEvent.click(mentionSwitch);
    fireEvent.click(reminderSwitch);

    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(1));
    rejectFirst(new Error("mention failed"));

    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(2));
    expect(mentionSwitch.getAttribute("aria-checked")).toBe("true");
    expect(reminderSwitch.getAttribute("aria-checked")).toBe("true");

    resolveSecond({
      property_change: true,
      state_change: true,
      issue_completed: true,
      comment: true,
      mention: true,
      due_date_reminder_email: true,
    });

    await waitFor(() => expect(setToastMock).toHaveBeenCalledTimes(2));
    expect(mentionSwitch.getAttribute("aria-checked")).toBe("true");
    expect(reminderSwitch.getAttribute("aria-checked")).toBe("true");
  });
});
