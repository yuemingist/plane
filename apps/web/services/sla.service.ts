/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
import type { IIssueSLAResponse, IProjectSLAPolicy, IProjectSLAPolicyInput } from "@plane/types";
import { APIService } from "@/services/api.service";

export const projectSLAPath = (workspaceSlug: string, projectId: string): string =>
  `/api/workspaces/${workspaceSlug}/projects/${projectId}/sla/`;

export const issueSLAPath = (workspaceSlug: string, projectId: string, issueId: string): string =>
  `/api/workspaces/${workspaceSlug}/projects/${projectId}/issues/${issueId}/sla/`;

export class SLAService extends APIService {
  constructor() {
    super(API_BASE_URL);
  }

  async getProjectSLA(workspaceSlug: string, projectId: string): Promise<IProjectSLAPolicy> {
    return this.get(projectSLAPath(workspaceSlug, projectId))
      .then((response) => response?.data)
      .catch((error) => {
        throw error?.response?.data ?? error;
      });
  }

  async updateProjectSLA(
    workspaceSlug: string,
    projectId: string,
    data: IProjectSLAPolicyInput
  ): Promise<IProjectSLAPolicy> {
    return this.put(projectSLAPath(workspaceSlug, projectId), data)
      .then((response) => response?.data)
      .catch((error) => {
        throw error?.response?.data ?? error;
      });
  }

  async getIssueSLA(workspaceSlug: string, projectId: string, issueId: string): Promise<IIssueSLAResponse> {
    return this.get(issueSLAPath(workspaceSlug, projectId, issueId))
      .then((response) => response?.data)
      .catch((error) => {
        throw error?.response?.data ?? error;
      });
  }
}

export const slaService = new SLAService();
