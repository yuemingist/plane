/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it } from "vitest";
import { LIVE_CLOSE_CODES } from "@plane/constants";
import type { CollaborationState } from "@plane/editor";
import { shouldAllowPageFallback } from "@/hooks/use-page-fallback";

describe("shouldAllowPageFallback", () => {
  const networkDisconnectedState: CollaborationState = {
    stage: {
      kind: "disconnected",
      error: { type: "max-retries", message: "Lost connection" },
    },
    isServerSynced: false,
    isServerDisconnected: true,
    protocol: 1,
  };

  it("allows legacy fallback only on protocol 1 transient network/retry exhaustion", () => {
    expect(shouldAllowPageFallback(networkDisconnectedState, 1, false)).toBe(true);
    expect(
      shouldAllowPageFallback(
        {
          stage: { kind: "disconnected", error: { type: "network-error", message: "Offline" } },
          isServerSynced: false,
          isServerDisconnected: true,
          protocol: 1,
        },
        1,
        false
      )
    ).toBe(true);
  });

  it("disables REST fallback polling under protocol 2", () => {
    expect(
      shouldAllowPageFallback(
        {
          ...networkDisconnectedState,
          protocol: 2,
        },
        2,
        false
      )
    ).toBe(false);
    expect(shouldAllowPageFallback(networkDisconnectedState, 2, true)).toBe(false);
  });

  it("never falls back after a schema upgrade requirement", () => {
    const stage = {
      kind: "disconnected",
      error: { type: "schema-upgrade-required", requiredSchemaVersion: 2 },
    } as const;
    for (const protocol of [1, 2] as const) {
      expect(shouldAllowPageFallback({ ...networkDisconnectedState, stage, protocol }, protocol, false)).toBe(false);
    }
  });

  it("disables REST fallback polling when access is revoked or auth fails", () => {
    expect(
      shouldAllowPageFallback(
        {
          stage: {
            kind: "disconnected",
            error: {
              type: "access-revoked",
              code: LIVE_CLOSE_CODES.ACCESS_REVOKED,
              message: "Revoked",
            },
          },
          isServerSynced: false,
          isServerDisconnected: true,
          isTerminalRevoked: true,
          protocol: 1,
        },
        1,
        false
      )
    ).toBe(false);

    expect(
      shouldAllowPageFallback(
        {
          stage: {
            kind: "disconnected",
            error: { type: "auth-failed", message: "Forbidden" },
          },
          isServerSynced: false,
          isServerDisconnected: true,
          protocol: 1,
        },
        1,
        false
      )
    ).toBe(false);

    expect(
      shouldAllowPageFallback(
        {
          stage: { kind: "reauthorizing", attempt: 1 },
          isServerSynced: false,
          isServerDisconnected: false,
          protocol: 1,
        },
        1,
        false
      )
    ).toBe(false);
  });
});
