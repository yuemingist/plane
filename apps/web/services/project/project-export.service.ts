/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
import type { TWorkItemFilterExpression } from "@plane/types";
import { triggerAuthenticatedExportDownload } from "@/helpers/export-download.helper";
import { APIService } from "@/services/api.service";
// helpers

export const issueExportDownloadPath = (workspaceSlug: string, exportId: string) =>
  `/api/workspaces/${workspaceSlug}/export-issues/${exportId}/download/`;

export class ProjectExportService extends APIService {
  constructor() {
    super(API_BASE_URL);
  }

  async csvExport(
    workspaceSlug: string,
    data: {
      provider: string;
      project: string[];
      multiple?: boolean;
      rich_filters?: TWorkItemFilterExpression;
    }
  ): Promise<any> {
    return this.post(`/api/workspaces/${workspaceSlug}/export-issues/`, data)
      .then((response) => response?.data)
      .catch((error) => {
        throw error?.response?.data;
      });
  }

  async downloadExport(urlOrPath: string, fallbackFilename = "export.zip"): Promise<void> {
    return triggerAuthenticatedExportDownload(this, urlOrPath, fallbackFilename);
  }
}
