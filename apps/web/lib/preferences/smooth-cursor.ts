/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

export const SMOOTH_CURSOR_ATTRIBUTE = "data-smooth-cursor";

/**
 * Syncs the root document attribute used by global smooth cursor CSS rules.
 */
export function syncSmoothCursorAttribute(enabled: boolean | null | undefined): void {
  if (typeof document === "undefined" || !document.documentElement) return;
  if (enabled) {
    document.documentElement.setAttribute(SMOOTH_CURSOR_ATTRIBUTE, "true");
  } else {
    document.documentElement.removeAttribute(SMOOTH_CURSOR_ATTRIBUTE);
  }
}
