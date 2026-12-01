/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
import type { IIssueTemplate, IIssueTemplateApplyResponse, IIssueTemplateInput } from "@plane/types";
import { APIService } from "@/services/api.service";

export const issueTemplatesPath = (workspaceSlug: string, projectId: string): string =>
  `/api/workspaces/${workspaceSlug}/projects/${projectId}/issue-templates/`;

export class IssueTemplateService extends APIService {
  constructor() {
    super(API_BASE_URL);
  }

  async list(workspaceSlug: string, projectId: string): Promise<IIssueTemplate[]> {
    return this.get(issueTemplatesPath(workspaceSlug, projectId))
      .then((response) => (Array.isArray(response?.data) ? response.data : []))
      .catch((error) => {
        throw error?.response?.data ?? error;
      });
  }

  async create(workspaceSlug: string, projectId: string, data: IIssueTemplateInput): Promise<IIssueTemplate> {
    return this.post(issueTemplatesPath(workspaceSlug, projectId), data)
      .then((response) => response?.data)
      .catch((error) => {
        throw error?.response?.data ?? error;
      });
  }

  async update(
    workspaceSlug: string,
    projectId: string,
    templateId: string,
    data: Partial<IIssueTemplateInput>
  ): Promise<IIssueTemplate> {
    return this.patch(`${issueTemplatesPath(workspaceSlug, projectId)}${templateId}/`, data)
      .then((response) => response?.data)
      .catch((error) => {
        throw error?.response?.data ?? error;
      });
  }

  async deleteTemplate(workspaceSlug: string, projectId: string, templateId: string): Promise<void> {
    return this.delete(`${issueTemplatesPath(workspaceSlug, projectId)}${templateId}/`)
      .then(() => undefined)
      .catch((error) => {
        throw error?.response?.data ?? error;
      });
  }

  async apply(workspaceSlug: string, projectId: string, templateId: string): Promise<IIssueTemplateApplyResponse> {
    return this.get(`${issueTemplatesPath(workspaceSlug, projectId)}${templateId}/apply/`)
      .then((response) => response?.data)
      .catch((error) => {
        throw error?.response?.data ?? error;
      });
  }
}

export const issueTemplateService = new IssueTemplateService();
