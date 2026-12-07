/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { TIssuePriorities } from "./issues";

export type TPageTemplateScope = "workspace" | "project";

export interface IPageTemplate {
  id: string;
  workspace: string;
  project: string | null;
  scope: TPageTemplateScope;
  name: string;
  description: string;
  page_title: string;
  description_html: string;
  description_stripped: string | null;
  version: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  updated_by: string | null;
}

export interface IPageTemplateInput {
  name: string;
  description?: string;
  page_title?: string;
  description_html: string;
}

export interface IPageTemplateInstantiateInput {
  project_id?: string;
  name?: string;
  access?: 0 | 1;
  collection_id?: string | null;
  parent_id?: string | null;
}

export type TProjectTemplateStateGroup = "backlog" | "unstarted" | "started" | "completed" | "cancelled";

export interface IProjectTemplateFeatures {
  cycle_view: boolean;
  module_view: boolean;
  issue_views_view: boolean;
  page_view: boolean;
  intake_view: boolean;
  is_time_tracking_enabled: boolean;
  is_parallel_cycles_enabled?: boolean;
  is_milestone_enabled: boolean;
}

export interface IProjectTemplateStateConfig {
  name: string;
  group: TProjectTemplateStateGroup;
  color: string;
  default: boolean;
  description?: string;
}

export interface IProjectTemplateLabelConfig {
  name: string;
  color: string;
  description?: string;
}

export interface IProjectTemplateIssueTypeConfig {
  name: string;
  issue_type_id?: string;
  is_epic?: boolean;
  is_default?: boolean;
  level?: number;
  description?: string;
}

export interface IProjectTemplateStarterItemConfig {
  name: string;
  description?: string;
  description_html?: string;
  priority: TIssuePriorities;
  state_name?: string;
  label_names: string[];
}

export interface IProjectTemplate {
  id: string;
  workspace: string;
  source_project: string | null;
  name: string;
  description: string;
  default_project_name: string;
  default_project_description: string;
  cover_image: string | null;
  network: 0 | 2;
  is_issue_type_enabled: boolean;
  features: IProjectTemplateFeatures;
  states_config: IProjectTemplateStateConfig[];
  labels_config: IProjectTemplateLabelConfig[];
  issue_types_config: IProjectTemplateIssueTypeConfig[];
  starter_items_config: IProjectTemplateStarterItemConfig[];
  version: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
  created_by: string | null;
  updated_by: string | null;
}

export interface IProjectTemplateInput {
  name: string;
  description?: string;
  default_project_name?: string;
  default_project_description?: string;
  cover_image?: string | null;
  network?: 0 | 2;
  is_issue_type_enabled?: boolean;
  features: IProjectTemplateFeatures;
  states_config: IProjectTemplateStateConfig[];
  labels_config?: IProjectTemplateLabelConfig[];
  issue_types_config?: IProjectTemplateIssueTypeConfig[];
  starter_items_config?: IProjectTemplateStarterItemConfig[];
}

export interface IProjectTemplateInstantiateInput {
  name?: string;
  identifier: string;
  description?: string;
  cover_image?: string | null;
  network?: 0 | 2;
  project_lead?: string | null;
}
