/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

export type TCalendarWeekendsPreferenceValue = "follow_view" | "always_show" | "always_hide";

/**
 * Resolves effective weekend visibility from the 3-state profile preference (`null` | `true` | `false`)
 * and the current calendar view filter.
 */
export function resolveCalendarShowWeekends(
  profileShowWeekends: boolean | null | undefined,
  viewShowWeekends: boolean | undefined
): boolean {
  if (typeof profileShowWeekends === "boolean") {
    return profileShowWeekends;
  }
  return Boolean(viewShowWeekends);
}

/**
 * Maps tri-state boolean|null to SelectField string key.
 */
export function toCalendarWeekendsOptionValue(
  profileShowWeekends: boolean | null | undefined
): TCalendarWeekendsPreferenceValue {
  if (profileShowWeekends === true) return "always_show";
  if (profileShowWeekends === false) return "always_hide";
  return "follow_view";
}

/**
 * Maps SelectField string key back to tri-state boolean|null.
 */
export function fromCalendarWeekendsOptionValue(value: TCalendarWeekendsPreferenceValue): boolean | null {
  if (value === "always_show") return true;
  if (value === "always_hide") return false;
  return null;
}
