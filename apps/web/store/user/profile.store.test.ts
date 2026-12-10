/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { runInAction } from "mobx";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EStartOfTheWeek, type TUserProfile } from "@plane/types";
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

  it("serializes concurrent cross-field updates without stale full-response overwrites or cross-field rollback", async () => {
    const store = new ProfileStore({} as CoreRootStore);
    const baseline: TUserProfile = {
      ...store.data,
      id: "profile-1",
      user: "user-1",
      is_smooth_cursor_enabled: false,
      submit_on_enter: false,
      calendar_show_weekends: null,
    };
    runInAction(() => {
      store.data = { ...baseline };
    });

    type Deferred = {
      resolve: (val: typeof baseline) => void;
      reject: (err: Error) => void;
    };
    const deferreds: Deferred[] = [];
    const apiSpy = vi.spyOn(store.userService, "updateCurrentUserProfile").mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          deferreds.push({ resolve, reject });
        })
    );

    const p1 = store.updateUserProfile({ is_smooth_cursor_enabled: true });
    const p2 = store.updateUserProfile({ submit_on_enter: true });
    const p3 = store.updateUserProfile({ calendar_show_weekends: false });

    // Optimistic state updates immediately for all 3 fields while only request 1 is in flight
    expect(store.data.is_smooth_cursor_enabled).toBe(true);
    expect(store.data.submit_on_enter).toBe(true);
    expect(store.data.calendar_show_weekends).toBe(false);
    await vi.waitFor(() => expect(apiSpy).toHaveBeenCalledTimes(1));
    expect(apiSpy).toHaveBeenNthCalledWith(1, { is_smooth_cursor_enabled: true });

    // Request 1 resolves with a stale full-record response that still has old submit_on_enter/calendar_show_weekends
    deferreds[0].resolve({
      ...baseline,
      is_smooth_cursor_enabled: true,
      submit_on_enter: false,
      calendar_show_weekends: null,
    });
    await p1;

    // Stale fields in response 1 must NOT overwrite concurrent optimistic updates
    expect(store.data.is_smooth_cursor_enabled).toBe(true);
    expect(store.data.submit_on_enter).toBe(true);
    expect(store.data.calendar_show_weekends).toBe(false);
    await vi.waitFor(() => expect(apiSpy).toHaveBeenCalledTimes(2));
    expect(apiSpy).toHaveBeenNthCalledWith(2, { submit_on_enter: true });

    // Request 2 fails: only submit_on_enter rolls back, leaving other fields intact
    deferreds[1].reject(new Error("submit_on_enter failed"));
    await expect(p2).rejects.toThrow("submit_on_enter failed");

    expect(store.data.is_smooth_cursor_enabled).toBe(true);
    expect(store.data.submit_on_enter).toBe(false);
    expect(store.data.calendar_show_weekends).toBe(false);
    await vi.waitFor(() => expect(apiSpy).toHaveBeenCalledTimes(3));
    expect(apiSpy).toHaveBeenNthCalledWith(3, { calendar_show_weekends: false });

    deferreds[2].resolve({
      ...baseline,
      is_smooth_cursor_enabled: true,
      submit_on_enter: false,
      calendar_show_weekends: false,
    });
    await p3;

    expect(store.data.is_smooth_cursor_enabled).toBe(true);
    expect(store.data.submit_on_enter).toBe(false);
    expect(store.data.calendar_show_weekends).toBe(false);
  });

  it("handles rapid same-field toggles without older failure/success clobbering newer intent", async () => {
    const store = new ProfileStore({} as CoreRootStore);
    const baseline = { ...store.data, id: "profile-1", user: "user-1", is_smooth_cursor_enabled: false };
    runInAction(() => {
      store.data = { ...baseline };
    });

    const deferreds: Array<{ resolve: (v: typeof baseline) => void; reject: (e: Error) => void }> = [];
    vi.spyOn(store.userService, "updateCurrentUserProfile").mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          deferreds.push({ resolve, reject });
        })
    );

    const p1 = store.updateUserProfile({ is_smooth_cursor_enabled: true });
    const p2 = store.updateUserProfile({ is_smooth_cursor_enabled: false });
    expect(store.data.is_smooth_cursor_enabled).toBe(false);
    await vi.waitFor(() => expect(deferreds.length).toBe(1));

    // 1st succeeds -> confirmed value becomes true, but optimistic false stays because p2 is newer
    deferreds[0].resolve({ ...baseline, is_smooth_cursor_enabled: true });
    await p1;
    expect(store.data.is_smooth_cursor_enabled).toBe(false);

    // 2nd fails -> rolls back to last confirmed server value (true), not original false
    await vi.waitFor(() => expect(deferreds.length).toBe(2));
    deferreds[1].reject(new Error("toggle back failed"));
    await expect(p2).rejects.toThrow("toggle back failed");
    expect(store.data.is_smooth_cursor_enabled).toBe(true);
  });

  it("ignores stale late GET fields after a newer PATCH commits and preserves smooth-cursor DOM state (Scenario A)", async () => {
    const attrs = new Map<string, string>();
    vi.stubGlobal("document", {
      documentElement: {
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        removeAttribute: (k: string) => attrs.delete(k),
        getAttribute: (k: string) => attrs.get(k) ?? null,
      },
    });

    const store = new ProfileStore({} as CoreRootStore);
    const baseline: TUserProfile = {
      ...store.data,
      id: "profile-1",
      user: "user-1",
      is_smooth_cursor_enabled: false,
      submit_on_enter: false,
    };
    runInAction(() => {
      store.data = { ...baseline };
    });

    let resolveGet!: (val: TUserProfile) => void;
    vi.spyOn(store.userService, "getCurrentUserProfile").mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveGet = resolve;
        })
    );
    vi.spyOn(store.userService, "updateCurrentUserProfile").mockResolvedValueOnce({
      ...baseline,
      is_smooth_cursor_enabled: true,
    });

    // Start slow GET before PATCH
    const getPromise = store.fetchUserProfile();
    await vi.waitFor(() => expect(resolveGet).toBeDefined());

    // PATCH commits while GET is still in flight
    await store.updateUserProfile({ is_smooth_cursor_enabled: true });
    expect(store.data.is_smooth_cursor_enabled).toBe(true);
    expect(attrs.get("data-smooth-cursor")).toBe("true");

    // Slow GET arrives later with stale false for is_smooth_cursor_enabled, plus fresh submit_on_enter
    resolveGet({
      ...baseline,
      is_smooth_cursor_enabled: false,
      submit_on_enter: true,
    });
    await getPromise;

    // Committed PATCH field and DOM attribute must stay true; untouched GET fields still apply
    expect(store.data.is_smooth_cursor_enabled).toBe(true);
    expect(attrs.get("data-smooth-cursor")).toBe("true");
    expect(store.data.submit_on_enter).toBe(true);
  });

  it("prevents a late GET from poisoning queued/subsequent PATCH rollback baselines (Scenario B)", async () => {
    const attrs = new Map<string, string>();
    vi.stubGlobal("document", {
      documentElement: {
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        removeAttribute: (k: string) => attrs.delete(k),
        getAttribute: (k: string) => attrs.get(k) ?? null,
      },
    });

    const store = new ProfileStore({} as CoreRootStore);
    const baseline: TUserProfile = {
      ...store.data,
      id: "profile-1",
      user: "user-1",
      is_smooth_cursor_enabled: false,
    };
    runInAction(() => {
      store.data = { ...baseline };
    });

    let resolveGet!: (val: TUserProfile) => void;
    vi.spyOn(store.userService, "getCurrentUserProfile").mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveGet = resolve;
        })
    );

    const patchDeferreds: Array<{ resolve: (v: TUserProfile) => void; reject: (e: Error) => void }> = [];
    vi.spyOn(store.userService, "updateCurrentUserProfile").mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          patchDeferreds.push({ resolve, reject });
        })
    );

    // 1. Slow GET starts first (will return stale false)
    const getPromise = store.fetchUserProfile();
    await vi.waitFor(() => expect(resolveGet).toBeDefined());

    // 2. First PATCH sets true and succeeds
    const p1 = store.updateUserProfile({ is_smooth_cursor_enabled: true });
    await vi.waitFor(() => expect(patchDeferreds.length).toBe(1));
    patchDeferreds[0].resolve({ ...baseline, is_smooth_cursor_enabled: true });
    await p1;
    expect(store.data.is_smooth_cursor_enabled).toBe(true);
    expect(attrs.get("data-smooth-cursor")).toBe("true");

    // 3. Second PATCH is queued/in-flight to toggle back to false
    const p2 = store.updateUserProfile({ is_smooth_cursor_enabled: false });
    await vi.waitFor(() => expect(patchDeferreds.length).toBe(2));
    expect(store.data.is_smooth_cursor_enabled).toBe(false);
    expect(attrs.has("data-smooth-cursor")).toBe(false);

    // 4. Slow GET arrives while p2 is in-flight with stale false — must NOT poison p2 rollback baseline
    resolveGet({ ...baseline, is_smooth_cursor_enabled: false });
    await getPromise;
    expect(store.data.is_smooth_cursor_enabled).toBe(false);

    // 5. Second PATCH fails -> must roll back to p1's confirmed true (and restore DOM attribute), not stale GET false
    patchDeferreds[1].reject(new Error("second patch failed"));
    await expect(p2).rejects.toThrow("second patch failed");
    expect(store.data.is_smooth_cursor_enabled).toBe(true);
    expect(attrs.get("data-smooth-cursor")).toBe("true");
  });
});
