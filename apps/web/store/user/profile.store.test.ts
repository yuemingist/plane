/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { runInAction } from "mobx";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EStartOfTheWeek } from "@plane/types";
import { CalendarStore } from "@/store/issue/issue_calendar_view.store";
import type { IIssueRootStore } from "@/store/issue/root.store";
import type { CoreRootStore } from "@/store/root.store";
import { ProfileStore } from "@/store/user/profile.store";

describe("ProfileStore & CalendarStore preferences", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("initializes Step05 preference fields and syncs data-smooth-cursor on fetch/update/rollback", async () => {
    const attrs = new Map<string, string>();
    vi.stubGlobal("document", {
      documentElement: {
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        removeAttribute: (k: string) => attrs.delete(k),
        getAttribute: (k: string) => attrs.get(k) ?? null,
      },
    });

    const store = new ProfileStore({} as CoreRootStore);
    expect(store.data.is_smooth_cursor_enabled).toBe(false);
    expect(store.data.submit_on_enter).toBe(false);
    expect(store.data.calendar_show_weekends).toBeNull();

    vi.spyOn(store.userService, "getCurrentUserProfile").mockResolvedValue({
      ...store.data,
      id: "profile-1",
      user: "user-1",
      language: "en",
      start_of_the_week: EStartOfTheWeek.MONDAY,
      is_smooth_cursor_enabled: true,
      submit_on_enter: true,
      calendar_show_weekends: false,
    });

    await store.fetchUserProfile();
    expect(attrs.get("data-smooth-cursor")).toBe("true");
    expect(store.data.submit_on_enter).toBe(true);
    expect(store.data.calendar_show_weekends).toBe(false);

    // Failed update rolls back optimistic changes and smooth cursor attribute and rethrows
    vi.spyOn(store.userService, "updateCurrentUserProfile").mockRejectedValueOnce(new Error("network error"));

    await expect(
      store.updateUserProfile({
        is_smooth_cursor_enabled: false,
        submit_on_enter: false,
        calendar_show_weekends: null,
      })
    ).rejects.toThrow("network error");

    expect(store.data.is_smooth_cursor_enabled).toBe(true);
    expect(store.data.submit_on_enter).toBe(true);
    expect(store.data.calendar_show_weekends).toBe(false);
    expect(attrs.get("data-smooth-cursor")).toBe("true");

    // Successful update persists tri-state null and removes attribute when disabled
    vi.spyOn(store.userService, "updateCurrentUserProfile").mockResolvedValueOnce({
      ...store.data,
      is_smooth_cursor_enabled: false,
      calendar_show_weekends: null,
    });
    await store.updateUserProfile({ is_smooth_cursor_enabled: false, calendar_show_weekends: null });
    expect(store.data.is_smooth_cursor_enabled).toBe(false);
    expect(store.data.calendar_show_weekends).toBeNull();
    expect(attrs.has("data-smooth-cursor")).toBe(false);
  });

  it("regenerates CalendarStore weeks when start_of_the_week changes", () => {
    const profileStore = new ProfileStore({} as CoreRootStore);
    runInAction(() => {
      profileStore.data.start_of_the_week = EStartOfTheWeek.SUNDAY;
    });

    const fakeIssueRootStore = {
      rootStore: {
        user: {
          userProfile: profileStore,
        },
      },
    } as unknown as IIssueRootStore;

    const calendarStore = new CalendarStore(fakeIssueRootStore);
    const sundayWeekDays = Object.values(calendarStore.allDaysOfActiveWeek ?? {}).map((d) => d.date.getDay());
    expect(sundayWeekDays[0]).toBe(EStartOfTheWeek.SUNDAY);

    profileStore.mutateUserProfile({ start_of_the_week: EStartOfTheWeek.MONDAY });
    const mondayWeekDays = Object.values(calendarStore.allDaysOfActiveWeek ?? {}).map((d) => d.date.getDay());
    expect(mondayWeekDays[0]).toBe(EStartOfTheWeek.MONDAY);
  });
});
