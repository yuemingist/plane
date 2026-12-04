/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

export type PageLiveVisitError = {
  kind: "revoked" | "unavailable" | "upgrade";
  message?: string;
  requiredSchemaVersion?: number;
};

// Retain only the terminal outcome (never the ticket or document) for the current
// history entry. Focus/SWR can remount the subtree without a user opening the page.
const terminalVisits = new Map<string, PageLiveVisitError>();
const LIMIT = 32;

export function rememberPageLiveTerminal(key: string, state: PageLiveVisitError) {
  terminalVisits.set(key, state);
  if (terminalVisits.size > LIMIT) {
    const oldest = terminalVisits.keys().next().value;
    if (oldest) terminalVisits.delete(oldest);
  }
}

export const getPageLiveTerminal = (key: string) => terminalVisits.get(key);
export const forgetPageLiveTerminal = (key: string) => terminalVisits.delete(key);
