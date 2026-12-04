/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { TWikiPresenceEntry } from "@plane/types";
import type { TRealtimeConfig } from "./config";

export type CollaborationError =
  | { type: "auth-failed"; message: string; code?: number }
  | { type: "network-error"; message: string }
  | { type: "forced-close"; code: number; message: string }
  | { type: "access-revoked"; code: number; message: string; epoch?: string }
  | { type: "access-recheck-failed"; code: number; message: string }
  | { type: "schema-upgrade-required"; requiredSchemaVersion?: number }
  | { type: "max-retries"; message: string };

/**
 * Single-stage state machine for collaboration lifecycle.
 * Stages represent the sequential progression: initial → connecting → awaiting-sync → synced
 *
 * Invariants:
 * - "awaiting-sync" only occurs when connection is successful and sync is pending
 * - "synced" occurs only after connection success and onSynced callback
 * - "reconnecting" with attempt > 0 when retrying after a connection drop
 * - "reauthorizing" when protocol 2 requests a fresh live-token before building a new provider
 * - "disconnected" is terminal (connection failed, forced close, or access revoked)
 */
export type CollabStage =
  | { kind: "initial" }
  | { kind: "connecting" }
  | { kind: "awaiting-sync" }
  | { kind: "synced" }
  | { kind: "reconnecting"; attempt: number }
  | { kind: "reauthorizing"; attempt: number }
  | { kind: "disconnected"; error: CollaborationError };

/**
 * Public collaboration state exposed to consumers.
 * Contains the current stage and derived booleans for convenience.
 */
export type CollaborationState = {
  stage: CollabStage;
  isServerSynced: boolean;
  isServerDisconnected: boolean;
  isTerminalRevoked?: boolean;
  protocol?: 1 | 2;
  mode?: "viewer" | "editor";
  canWriteSchemaV2?: boolean;
};

export type TRefreshedRealtimeSession = TRealtimeConfig & {
  contentRevision?: string;
};

export type TServerHandler = {
  onStateChange: (state: CollaborationState) => void;
  onTokenRefresh?: (reason: {
    code?: number;
    signalCode?: string;
    attempt: number;
    signal: AbortSignal;
  }) => Promise<TRefreshedRealtimeSession | Extract<CollaborationError, { type: "schema-upgrade-required" }> | null>;
  onAccessRevoked?: (reason: { code?: number; signalCode?: string; epoch?: string }) => void;
  onThreadChanged?: (payload: { page_id?: string; revision?: string; thread_id?: string }) => void;
  onPresenceChange?: (entries: TWikiPresenceEntry[]) => void;
};
