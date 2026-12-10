/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { getI18n } from "@plane/i18n";

/**
 * Non-React editor translation helper that reads the active `i18next` instance safely
 * and falls back to the English string when i18n is uninitialized or unavailable.
 */
export function translateEditor(key: string, fallback: string, params?: Record<string, unknown>): string {
  try {
    const i18n = getI18n?.();
    if (!i18n || typeof i18n.t !== "function") return fallback;
    const translated = i18n.t(key, params ? { defaultValue: fallback, ...params } : { defaultValue: fallback });
    if (typeof translated === "string" && translated.length > 0 && translated !== key) {
      return translated;
    }
  } catch {
    // Fall back to English when i18n is unavailable (e.g. SSR or isolated unit tests)
  }
  return fallback;
}

export function getEditorLanguage(): string | undefined {
  try {
    return getI18n?.()?.language;
  } catch {
    return undefined;
  }
}
