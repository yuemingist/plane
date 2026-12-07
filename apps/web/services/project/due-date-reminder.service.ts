/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
import { APIService } from "@/services/api.service";

export type TProjectDueDateReminderSetting = {
  enabled: boolean;
  lead_days: number;
  in_app_enabled: boolean;
  email_enabled: boolean;
};

export const dueDateReminderSettingsPath = (workspaceSlug: string, projectId: string) =>
  `/api/workspaces/${workspaceSlug}/projects/${projectId}/due-date-reminder-settings/`;

class DueDateReminderService extends APIService {
  constructor() {
    super(API_BASE_URL);
  }

  async getSettings(path: string): Promise<TProjectDueDateReminderSetting> {
    const { data } = await this.get(path);
    return data;
  }

  async updateSettings(
    path: string,
    payload: Partial<TProjectDueDateReminderSetting>
  ): Promise<TProjectDueDateReminderSetting> {
    const { data } = await this.patch(path, payload);
    return data;
  }
}

export const dueDateReminderService = new DueDateReminderService();
