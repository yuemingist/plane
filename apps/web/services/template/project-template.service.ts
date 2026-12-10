/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
import type { IProject, IProjectTemplate, IProjectTemplateInput, IProjectTemplateInstantiateInput } from "@plane/types";
import { APIService } from "@/services/api.service";

export const projectTemplatesPath = (workspaceSlug: string): string =>
  `/api/workspaces/${workspaceSlug}/project-templates/`;

export class ProjectTemplateService extends APIService {
  constructor() {
    super(API_BASE_URL);
  }

  async list(workspaceSlug: string): Promise<IProjectTemplate[]> {
    return this.get(projectTemplatesPath(workspaceSlug))
      .then((response) => (Array.isArray(response?.data) ? response.data : []))
      .catch((error) => {
        throw error?.response?.data ?? error;
      });
  }

  async retrieve(workspaceSlug: string, templateId: string): Promise<IProjectTemplate> {
    return this.get(`${projectTemplatesPath(workspaceSlug)}${templateId}/`)
      .then((response) => response?.data)
      .catch((error) => {
        throw error?.response?.data ?? error;
      });
  }

  async create(workspaceSlug: string, data: IProjectTemplateInput): Promise<IProjectTemplate> {
    return this.post(projectTemplatesPath(workspaceSlug), data)
      .then((response) => response?.data)
      .catch((error) => {
        throw error?.response?.data ?? error;
      });
  }

  async update(
    workspaceSlug: string,
    templateId: string,
    data: Partial<IProjectTemplateInput>
  ): Promise<IProjectTemplate> {
    return this.patch(`${projectTemplatesPath(workspaceSlug)}${templateId}/`, data)
      .then((response) => response?.data)
      .catch((error) => {
        throw error?.response?.data ?? error;
      });
  }

  async deleteTemplate(workspaceSlug: string, templateId: string): Promise<void> {
    return this.delete(`${projectTemplatesPath(workspaceSlug)}${templateId}/`)
      .then(() => undefined)
      .catch((error) => {
        throw error?.response?.data ?? error;
      });
  }

  async instantiate(
    workspaceSlug: string,
    templateId: string,
    data: IProjectTemplateInstantiateInput,
    idempotencyKey?: string
  ): Promise<IProject> {
    const config = idempotencyKey ? { headers: { "Idempotency-Key": idempotencyKey } } : {};
    return this.post(`${projectTemplatesPath(workspaceSlug)}${templateId}/instantiate/`, data, config)
      .then((response) => response?.data)
      .catch((error) => {
        throw error?.response?.data ?? error;
      });
  }
}

export const projectTemplateService = new ProjectTemplateService();
