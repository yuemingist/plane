/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { TIssuePriorities } from "./issues";

export type TSLAClockStatus = "not_applicable" | "pending" | "met" | "breached" | "cancelled";

export type TSLAStatus = "pending" | "met" | "breached" | "cancelled";

export interface ISLAPriorityTarget {
  response_hours: number | null;
  resolution_hours: number | null;
}

export type TSLATargets = Partial<Record<TIssuePriorities, ISLAPriorityTarget>>;

export interface IProjectSLAPolicy {
  enabled: boolean;
  targets: TSLATargets;
  revision: number;
}

export interface IProjectSLAPolicyInput {
  enabled: boolean;
  targets: TSLATargets;
}

export interface ISLAClockState {
  due_at: string | null;
  finished_at: string | null;
  status: TSLAClockStatus;
  breached_at: string | null;
}

export interface IIssueSLA {
  started_at: string;
  priority: TIssuePriorities;
  policy_revision: number;
  first_response: ISLAClockState;
  resolution: ISLAClockState;
}

export interface IIssueSLAResponse {
  sla: IIssueSLA | null;
}
