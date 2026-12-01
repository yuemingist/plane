/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { TIssuePriorities } from "./issues";

export interface IIssueTemplatePrefill {
  name?: string;
  description_html?: string;
  type_id?: string | null;
  state_id?: string | null;
  priority?: TIssuePriorities;
  label_ids?: string[];
  assignee_ids?: string[];
  issue_property_values?: Record<string, unknown>;
}

export interface IIssueTemplate {
  id: string;
  name: string;
  description: string;
  prefill: IIssueTemplatePrefill;
  is_default: boolean;
}

export interface IIssueTemplateInput {
  name: string;
  description?: string;
  prefill: IIssueTemplatePrefill;
  is_default?: boolean;
}

export interface IIssueTemplateApplyResponse {
  template_id: string;
  prefill: IIssueTemplatePrefill;
}
