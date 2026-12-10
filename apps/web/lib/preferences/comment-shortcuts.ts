/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { KeyboardEvent } from "react";

/**
 * Detects whether the current environment is an Apple desktop/mobile platform.
 */
export function isMacPlatform(userAgentOverride?: string): boolean {
  if (typeof userAgentOverride === "string") {
    return /Mac|Macintosh|iPhone|iPad|iPod/i.test(userAgentOverride);
  }
  if (typeof window === "undefined" || typeof window.navigator === "undefined") {
    return false;
  }
  const ua = window.navigator.userAgent ?? "";
  const platform = (window.navigator as { platform?: string }).platform ?? "";
  return /Mac|Macintosh|iPhone|iPad|iPod/i.test(ua) || /Mac/i.test(platform);
}

/**
 * Returns the platform-appropriate primary modifier + Enter shortcut label ("⌘ + Enter" on Mac, "Ctrl + Enter" otherwise).
 */
export function getModEnterShortcutLabel(userAgentOverride?: string): string {
  return isMacPlatform(userAgentOverride) ? "⌘ + Enter" : "Ctrl + Enter";
}

/**
 * Returns the canonical aria-keyshortcuts string for the active submit preference.
 */
export function getCommentSubmitAriaKeyShortcuts(submitOnEnter: boolean, userAgentOverride?: string): string {
  if (submitOnEnter) return "Enter";
  return isMacPlatform(userAgentOverride) ? "Meta+Enter" : "Control+Enter";
}

/**
 * Returns user-facing shortcut hint and submit tooltip text based on `submit_on_enter` and OS platform.
 */
export function getCommentShortcutCopy(
  submitOnEnter: boolean | undefined,
  t: (key: string, options?: Record<string, unknown>) => string,
  userAgentOverride?: string
): {
  modEnterShortcut: string;
  activeShortcut: string;
  hintText: string;
  submitTooltip: string;
  ariaKeyShortcuts: string;
} {
  const isEnterSubmit = Boolean(submitOnEnter);
  const modEnterShortcut = getModEnterShortcutLabel(userAgentOverride);
  const activeShortcut = isEnterSubmit ? "Enter" : modEnterShortcut;
  const hintText = isEnterSubmit
    ? t("comment_shortcuts.enter_to_submit")
    : t("comment_shortcuts.mod_enter_to_submit", { shortcut: modEnterShortcut });
  const submitTooltip = t("comment_shortcuts.tooltip_submit", { shortcut: activeShortcut });
  const ariaKeyShortcuts = getCommentSubmitAriaKeyShortcuts(isEnterSubmit, userAgentOverride);

  return {
    modEnterShortcut,
    activeShortcut,
    hintText,
    submitTooltip,
    ariaKeyShortcuts,
  };
}

/**
 * Checks whether a keyboard event is part of an active CJK/IME composition session.
 */
export function isComposingKeyboardEvent(
  event: Pick<KeyboardEvent, "nativeEvent" | "keyCode"> & { isComposing?: boolean },
  isComposingRef: boolean
): boolean {
  if (isComposingRef) return true;
  if (event.nativeEvent?.isComposing === true) return true;
  if (event.isComposing === true) return true;
  const legacyKeyCode = event.keyCode ?? (event.nativeEvent as { keyCode?: number } | undefined)?.keyCode;
  return legacyKeyCode === 229;
}

/**
 * Determines whether a keydown event inside a comment input should submit the comment.
 */
export function shouldSubmitCommentOnKeyDown(
  event: Pick<KeyboardEvent, "key" | "shiftKey" | "ctrlKey" | "metaKey" | "altKey" | "nativeEvent" | "keyCode"> & {
    isComposing?: boolean;
  },
  options: {
    submitOnEnter: boolean;
    isComposing: boolean;
  }
): boolean {
  if (event.key !== "Enter") return false;
  if (isComposingKeyboardEvent(event, options.isComposing)) return false;
  if (event.altKey || event.shiftKey) return false;

  if (options.submitOnEnter) {
    return true;
  }

  return Boolean(event.metaKey || event.ctrlKey);
}
