/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

export type TMilestoneStatus = "planned" | "active" | "completed";

export interface IMilestoneProgress {
  total_issues: number;
  backlog_issues: number;
  unstarted_issues: number;
  started_issues: number;
  completed_issues: number;
  cancelled_issues: number;
}

export interface IMilestone {
  id: string;
  name: string;
  description: string;
  status: TMilestoneStatus;
  start_date: string | null;
  target_date: string | null;
  progress: IMilestoneProgress;
}

export interface IMilestoneFormPayload {
  name: string;
  description?: string;
  status: TMilestoneStatus;
  start_date?: string | null;
  target_date?: string | null;
}

export interface IProjectOverviewProject {
  id: string;
  name: string;
  identifier: string;
  description: string;
  description_html?: string | null;
  cover_image?: string | null;
  cover_image_url?: string | null;
}

export interface IProjectOverviewRecentUpdate {
  id: string;
  issue_id: string;
  issue_name: string;
  sequence_id: number;
  actor: {
    id: string;
    display_name: string;
    avatar_url?: string | null;
  } | null;
  field: string | null;
  verb: string | null;
  created_at: string;
}

export interface IProjectOverviewUpcomingIssue {
  id: string;
  name: string;
  sequence_id: number;
  state_id: string | null;
  priority: string | null;
  target_date: string | null;
  state_group: string | null;
}

export interface IProjectOverviewResponse {
  project: IProjectOverviewProject;
  progress: IMilestoneProgress;
  recent_updates: IProjectOverviewRecentUpdate[];
  upcoming_issues: IProjectOverviewUpcomingIssue[];
}
