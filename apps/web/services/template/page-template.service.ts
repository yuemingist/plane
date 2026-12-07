/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
import type { IPageTemplate, IPageTemplateInput, IPageTemplateInstantiateInput, TPage } from "@plane/types";
import { APIService } from "@/services/api.service";

export const workspacePageTemplatesPath = (workspaceSlug: string): string =>
  `/api/workspaces/${workspaceSlug}/page-templates/`;

export const projectPageTemplatesPath = (workspaceSlug: string, projectId: string): string =>
  `/api/workspaces/${workspaceSlug}/projects/${projectId}/page-templates/`;

export class PageTemplateService extends APIService {
  constructor() {
    super(API_BASE_URL);
  }

  async listWorkspace(workspaceSlug: string): Promise<IPageTemplate[]> {
    return this.get(workspacePageTemplatesPath(workspaceSlug))
      .then((response) => (Array.isArray(response?.data) ? response.data : []))
      .catch((error) => {
        throw error?.response?.data ?? error;
      });
  }

  async createWorkspace(workspaceSlug: string, data: IPageTemplateInput): Promise<IPageTemplate> {
    return this.post(workspacePageTemplatesPath(workspaceSlug), data)
      .then((response) => response?.data)
      .catch((error) => {
        throw error?.response?.data ?? error;
      });
  }

  async updateWorkspace(
    workspaceSlug: string,
    templateId: string,
    data: Partial<IPageTemplateInput>
  ): Promise<IPageTemplate> {
    return this.patch(`${workspacePageTemplatesPath(workspaceSlug)}${templateId}/`, data)
      .then((response) => response?.data)
      .catch((error) => {
        throw error?.response?.data ?? error;
      });
  }

  async deleteWorkspace(workspaceSlug: string, templateId: string): Promise<void> {
    return this.delete(`${workspacePageTemplatesPath(workspaceSlug)}${templateId}/`)
      .then(() => undefined)
      .catch((error) => {
        throw error?.response?.data ?? error;
      });
  }

  async instantiateWorkspace(
    workspaceSlug: string,
    templateId: string,
    data: IPageTemplateInstantiateInput & { project_id: string }
  ): Promise<TPage> {
    return this.post(`${workspacePageTemplatesPath(workspaceSlug)}${templateId}/instantiate/`, data)
      .then((response) => response?.data)
      .catch((error) => {
        throw error?.response?.data ?? error;
      });
  }

  async listProject(workspaceSlug: string, projectId: string): Promise<IPageTemplate[]> {
    return this.get(projectPageTemplatesPath(workspaceSlug, projectId))
      .then((response) => (Array.isArray(response?.data) ? response.data : []))
      .catch((error) => {
        throw error?.response?.data ?? error;
      });
  }

  async createProject(workspaceSlug: string, projectId: string, data: IPageTemplateInput): Promise<IPageTemplate> {
    return this.post(projectPageTemplatesPath(workspaceSlug, projectId), data)
      .then((response) => response?.data)
      .catch((error) => {
        throw error?.response?.data ?? error;
      });
  }

  async updateProject(
    workspaceSlug: string,
    projectId: string,
    templateId: string,
    data: Partial<IPageTemplateInput>
  ): Promise<IPageTemplate> {
    return this.patch(`${projectPageTemplatesPath(workspaceSlug, projectId)}${templateId}/`, data)
      .then((response) => response?.data)
      .catch((error) => {
        throw error?.response?.data ?? error;
      });
  }

  async deleteProject(workspaceSlug: string, projectId: string, templateId: string): Promise<void> {
    return this.delete(`${projectPageTemplatesPath(workspaceSlug, projectId)}${templateId}/`)
      .then(() => undefined)
      .catch((error) => {
        throw error?.response?.data ?? error;
      });
  }

  async instantiateProject(
    workspaceSlug: string,
    projectId: string,
    templateId: string,
    data: IPageTemplateInstantiateInput = {}
  ): Promise<TPage> {
    return this.post(`${projectPageTemplatesPath(workspaceSlug, projectId)}${templateId}/instantiate/`, data)
      .then((response) => response?.data)
      .catch((error) => {
        throw error?.response?.data ?? error;
      });
  }
}

export const pageTemplateService = new PageTemplateService();
