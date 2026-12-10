/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback } from "react";
import { useTranslation } from "@plane/i18n";

export type TEditorTranslateFn = (key: string, params?: Record<string, unknown>) => string;

/**
 * Translates an editor i18n key with a safe fallback when `@plane/i18n` is uninitialized
 * or mocked as an identity function in isolated package tests.
 */
export function translateEditorWithT(
  t: TEditorTranslateFn | undefined,
  key: string,
  fallback: string,
  params?: Record<string, unknown>
): string {
  if (!t) return fallback;
  try {
    const translated = t(key, params ? { defaultValue: fallback, ...params } : { defaultValue: fallback });
    if (typeof translated === "string" && translated.length > 0 && translated !== key) {
      return translated;
    }
  } catch {
    // Fall back to English when i18n is not available
  }
  return fallback;
}

export function useEditorTranslation() {
  const { t } = useTranslation();

  const tEditor = useCallback(
    (key: string, fallback: string, params?: Record<string, unknown>) => translateEditorWithT(t, key, fallback, params),
    [t]
  );

  return { t, tEditor };
}
