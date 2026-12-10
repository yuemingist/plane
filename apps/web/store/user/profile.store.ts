/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { cloneDeep, set } from "lodash-es";
import { action, makeObservable, observable, runInAction } from "mobx";
// plane imports
import { setLanguage } from "@plane/i18n";
import type { TLanguage } from "@plane/i18n";
// types
import type { IUserTheme, TUserProfile } from "@plane/types";
import { EStartOfTheWeek } from "@plane/types";
// lib
import { syncSmoothCursorAttribute } from "@/lib/preferences/smooth-cursor";
// services
import { UserService } from "@/services/user.service";
// store
import type { CoreRootStore } from "../root.store";

type TError = {
  status: string;
  message: string;
};

export interface IUserProfileStore {
  // observables
  isLoading: boolean;
  error: TError | undefined;
  data: TUserProfile;
  // actions
  fetchUserProfile: () => Promise<TUserProfile | undefined>;
  updateUserProfile: (data: Partial<TUserProfile>) => Promise<TUserProfile | undefined>;
  finishUserOnboarding: () => Promise<void>;
  updateTourCompleted: () => Promise<TUserProfile | undefined>;
  updateUserTheme: (data: Partial<IUserTheme>) => Promise<TUserProfile | undefined>;
}

export class ProfileStore implements IUserProfileStore {
  isLoading: boolean = false;
  error: TError | undefined = undefined;
  data: TUserProfile = {
    id: undefined,
    user: undefined,
    role: undefined,
    last_workspace_id: undefined,
    theme: {
      theme: undefined,
      primary: undefined,
      background: undefined,
      darkPalette: false,
    },
    onboarding_step: {
      workspace_join: false,
      profile_complete: false,
      workspace_create: false,
      workspace_invite: false,
    },
    is_onboarded: false,
    is_tour_completed: false,
    use_case: undefined,
    billing_address_country: undefined,
    billing_address: undefined,
    has_billing_address: false,
    has_marketing_email_consent: false,
    created_at: "",
    updated_at: "",
    language: "",
    start_of_the_week: EStartOfTheWeek.SUNDAY,
    is_smooth_cursor_enabled: false,
    submit_on_enter: false,
    calendar_show_weekends: null,
  };

  // services
  userService: UserService;
  private updateQueue: Promise<void> = Promise.resolve();
  private updateSeq: number = 0;
  private latestFieldSeq = new Map<keyof TUserProfile, number>();
  private confirmedFieldValues = new Map<keyof TUserProfile, unknown>();

  constructor(public store: CoreRootStore) {
    makeObservable(this, {
      // observables
      isLoading: observable.ref,
      error: observable,
      data: observable,
      // actions
      fetchUserProfile: action,
      updateUserProfile: action,
      updateTourCompleted: action,
      updateUserTheme: action,
    });
    // services
    this.userService = new UserService();
  }

  // helper action
  private enqueueUpdate = <T>(task: () => Promise<T>): Promise<T> => {
    const nextTask = this.updateQueue.catch(() => undefined).then(task);
    this.updateQueue = nextTask.then(
      () => undefined,
      () => undefined
    );
    return nextTask;
  };

  mutateUserProfile = (data: Partial<TUserProfile>) => {
    if (!data) return;
    runInAction(() => {
      Object.entries(data).forEach(([key, value]) => {
        if (key in this.data) set(this.data, key, value);
      });
      if ("is_smooth_cursor_enabled" in data) {
        syncSmoothCursorAttribute(this.data.is_smooth_cursor_enabled);
      }
    });
  };

  // actions
  /**
   * @description fetches user profile information
   * @returns {Promise<TUserProfile | undefined>}
   */
  fetchUserProfile = async (): Promise<TUserProfile | undefined> => {
    try {
      runInAction(() => {
        this.isLoading = true;
        this.error = undefined;
      });
      const userProfile = await this.userService.getCurrentUserProfile();
      runInAction(() => {
        this.isLoading = false;
        const mergedProfile = { ...userProfile };
        this.latestFieldSeq.forEach((_seq, key) => {
          if (key in userProfile) {
            this.confirmedFieldValues.set(key, cloneDeep(userProfile[key]));
          }
          if (this.data && key in this.data) {
            mergedProfile[key] = cloneDeep(this.data[key]) as never;
          }
        });
        this.data = mergedProfile;
      });
      syncSmoothCursorAttribute(this.data?.is_smooth_cursor_enabled);
      if (this.data.language) {
        void setLanguage(this.data.language as TLanguage);
      }
      return userProfile;
    } catch (error) {
      runInAction(() => {
        this.isLoading = false;
        this.error = {
          status: "user-profile-fetch-error",
          message: "Failed to fetch user profile",
        };
      });
      throw error;
    }
  };

  /**
   * @description updated the user profile information
   * @param {Partial<TUserProfile>} data
   * @returns {Promise<TUserProfile | undefined>}
   */
  updateUserProfile = async (data: Partial<TUserProfile>): Promise<TUserProfile | undefined> => {
    const submittedKeys = Object.keys(data) as Array<keyof TUserProfile>;
    const seq = ++this.updateSeq;

    submittedKeys.forEach((key) => {
      if (!this.latestFieldSeq.has(key) && this.data && key in this.data) {
        this.confirmedFieldValues.set(key, cloneDeep(this.data[key]));
      }
      this.latestFieldSeq.set(key, seq);
    });

    if (this.data) {
      this.mutateUserProfile(data);
    }
    if (data.language) {
      void setLanguage(data.language as TLanguage);
    }

    return this.enqueueUpdate(async () => {
      try {
        const userProfile = await this.userService.updateCurrentUserProfile(data);
        const fieldsToApply: Partial<TUserProfile> = {};
        runInAction(() => {
          submittedKeys.forEach((key) => {
            const hasServerVal = Boolean(userProfile && typeof userProfile === "object" && key in userProfile);
            const resolvedVal = hasServerVal ? userProfile[key] : data[key];
            this.confirmedFieldValues.set(key, cloneDeep(resolvedVal));
            if (this.latestFieldSeq.get(key) === seq) {
              fieldsToApply[key] = resolvedVal as never;
              this.latestFieldSeq.delete(key);
              this.confirmedFieldValues.delete(key);
            }
          });
          if (this.data && Object.keys(fieldsToApply).length > 0) {
            this.mutateUserProfile(fieldsToApply);
          }
        });
        return userProfile;
      } catch (error) {
        let rollbackLanguage: string | undefined;
        runInAction(() => {
          const rollbackFields: Partial<TUserProfile> = {};
          submittedKeys.forEach((key) => {
            if (this.latestFieldSeq.get(key) === seq) {
              if (this.confirmedFieldValues.has(key)) {
                rollbackFields[key] = cloneDeep(this.confirmedFieldValues.get(key)) as never;
              }
              this.latestFieldSeq.delete(key);
              this.confirmedFieldValues.delete(key);
            }
          });
          if (this.data && Object.keys(rollbackFields).length > 0) {
            this.mutateUserProfile(rollbackFields);
          }
          if ("language" in rollbackFields && rollbackFields.language) {
            rollbackLanguage = rollbackFields.language;
          }
          this.error = {
            status: "user-profile-update-error",
            message: "Failed to update user profile",
          };
        });
        if (rollbackLanguage) {
          void setLanguage(rollbackLanguage as TLanguage);
        }
        throw error;
      }
    });
  };

  /**
   * @description finishes the user onboarding
   * @returns { void }
   */
  finishUserOnboarding = async (): Promise<void> => {
    try {
      const firstWorkspace = Object.values(this.store.workspaceRoot.workspaces ?? {})?.[0];
      const dataToUpdate: Partial<TUserProfile> = {
        onboarding_step: {
          profile_complete: true,
          workspace_join: true,
          workspace_create: true,
          workspace_invite: true,
        },
        last_workspace_id: firstWorkspace?.id,
      };

      // update user onboarding steps
      await this.userService.updateCurrentUserProfile(dataToUpdate);

      // update user onboarding status
      await this.userService.updateUserOnBoard();

      // Wait for user settings to be refreshed with cache-busting before updating onboarding status
      await Promise.all([
        this.fetchUserProfile(),
        this.store.user.userSettings.fetchCurrentUserSettings(true), // Cache-busting enabled
      ]);

      // Only after settings are refreshed, update the user profile store to mark as onboarded
      runInAction(() => {
        this.mutateUserProfile({ ...dataToUpdate, is_onboarded: true });
      });
    } catch (error) {
      runInAction(() => {
        this.error = {
          status: "user-profile-onboard-finish-error",
          message: "Failed to finish user onboarding",
        };
      });
      throw error;
    }
  };

  /**
   * @description updates the user tour completed status
   * @returns @returns {Promise<TUserProfile | undefined>}
   */
  updateTourCompleted = async () => {
    const isUserProfileTourCompleted = this.data.is_tour_completed || false;
    try {
      this.mutateUserProfile({ is_tour_completed: true });
      const userProfile = await this.userService.updateUserTourCompleted();
      return userProfile;
    } catch (error) {
      runInAction(() => {
        this.mutateUserProfile({ is_tour_completed: isUserProfileTourCompleted });
        this.error = {
          status: "user-profile-tour-complete-error",
          message: "Failed to update user profile is_tour_completed",
        };
      });
      throw error;
    }
  };

  /**
   * @description updates the user theme
   * @returns @returns {Promise<TUserProfile | undefined>}
   */
  updateUserTheme = async (data: Partial<IUserTheme>) => {
    const seq = ++this.updateSeq;
    if (!this.latestFieldSeq.has("theme") && this.data) {
      this.confirmedFieldValues.set("theme", cloneDeep(this.data.theme));
    }
    this.latestFieldSeq.set("theme", seq);

    runInAction(() => {
      Object.keys(data).forEach((key) => {
        const dataKey = key as keyof IUserTheme;
        if (this.data.theme) set(this.data.theme, dataKey, data[dataKey]);
      });
    });
    const themePayload = cloneDeep(this.data.theme);

    return this.enqueueUpdate(async () => {
      try {
        const userProfile = await this.userService.updateCurrentUserProfile({
          theme: themePayload,
        });
        runInAction(() => {
          const resolvedTheme =
            userProfile && typeof userProfile === "object" && "theme" in userProfile ? userProfile.theme : themePayload;
          this.confirmedFieldValues.set("theme", cloneDeep(resolvedTheme));
          if (this.latestFieldSeq.get("theme") === seq) {
            this.mutateUserProfile({ theme: resolvedTheme });
            this.latestFieldSeq.delete("theme");
            this.confirmedFieldValues.delete("theme");
          }
        });
        return userProfile;
      } catch (error) {
        runInAction(() => {
          if (this.latestFieldSeq.get("theme") === seq) {
            if (this.confirmedFieldValues.has("theme")) {
              this.mutateUserProfile({
                theme: cloneDeep(this.confirmedFieldValues.get("theme")) as TUserProfile["theme"],
              });
            }
            this.latestFieldSeq.delete("theme");
            this.confirmedFieldValues.delete("theme");
          }
          this.error = {
            status: "user-profile-theme-update-error",
            message: "Failed to update user profile theme",
          };
        });
        throw error;
      }
    });
  };
}
