/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useMemo, useState } from "react";
import { observer } from "mobx-react";
import useSWR from "swr";
// plane imports
import { Checkbox } from "@makeplane/propel/components/checkbox";
import { Switch } from "@makeplane/propel/components/switch";
import { Select } from "@plane/blocks/select";
import { Loader } from "@plane/blocks/skeleton";
import { setToast } from "@plane/blocks/toast";
import { EUserPermissions } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import { cn } from "@plane/utils";
// components
import { SettingsBoxedControlItem } from "@/components/settings/boxed-control-item";
// hooks
import { useUserPermissions } from "@/hooks/store/user";
// services
import {
  dueDateReminderService,
  dueDateReminderSettingsPath,
  type TProjectDueDateReminderSetting,
} from "@/services/project/due-date-reminder.service";
// local imports
import { AutomationPanel, AutomationPanelRow } from "./automation-panel";

type Props = {
  workspaceSlug: string;
  projectId: string;
};

type TLeadDayOption = {
  id: string;
  label: string;
};

const LEAD_DAY_VALUES = [1, 2, 3, 4, 5, 6, 7] as const;

const DEFAULT_SETTINGS: TProjectDueDateReminderSetting = {
  enabled: false,
  lead_days: 1,
  in_app_enabled: true,
  email_enabled: false,
};

export const AutoRemindersAutomation = observer(function AutoRemindersAutomation({ workspaceSlug, projectId }: Props) {
  const { t } = useTranslation();
  const { allowDirectProjectPermissions } = useUserPermissions();
  const [isSaving, setIsSaving] = useState(false);

  const isDirectProjectAdmin = allowDirectProjectPermissions([EUserPermissions.ADMIN], workspaceSlug, projectId);

  const path =
    isDirectProjectAdmin && workspaceSlug && projectId ? dueDateReminderSettingsPath(workspaceSlug, projectId) : null;

  const { data, isLoading, mutate } = useSWR<TProjectDueDateReminderSetting>(path, (url: string) =>
    dueDateReminderService.getSettings(url)
  );

  const settings = data ?? DEFAULT_SETTINGS;

  const leadDayOptions = useMemo<TLeadDayOption[]>(
    () =>
      LEAD_DAY_VALUES.map((days) => ({
        id: String(days),
        label: t("project_settings.automations.auto-remind.days_before", { days }),
      })),
    [t]
  );

  const selectedLeadDayOption =
    leadDayOptions.find((option) => option.id === String(settings.lead_days)) ?? leadDayOptions[0];

  const handleUpdate = async (patch: Partial<TProjectDueDateReminderSetting>) => {
    if (!path || isSaving) return;
    const previous = settings;
    const optimistic = { ...previous, ...patch };
    setIsSaving(true);
    try {
      await mutate(optimistic, { revalidate: false });
      const saved = await dueDateReminderService.updateSettings(path, patch);
      await mutate(saved, { revalidate: false });
      setToast({
        type: "success",
        title: t("success"),
        message: t("project_settings.automations.auto-remind.toast.success"),
      });
    } catch {
      await mutate(previous, { revalidate: false });
      setToast({
        type: "error",
        title: t("error"),
        message: t("project_settings.automations.auto-remind.toast.error"),
      });
    } finally {
      setIsSaving(false);
    }
  };

  const isDisabled = !isDirectProjectAdmin || isSaving || isLoading;

  return (
    <div>
      <SettingsBoxedControlItem
        title={t("project_settings.automations.auto-remind.title")}
        description={
          isDirectProjectAdmin
            ? t("project_settings.automations.auto-remind.description")
            : t("project_settings.automations.auto-remind.admin_only")
        }
        className={cn({ "rounded-b-none": settings.enabled })}
        control={
          <Switch
            size="md"
            checked={settings.enabled}
            onCheckedChange={(checked) => void handleUpdate({ enabled: checked })}
            disabled={isDisabled}
            aria-label={t("project_settings.automations.auto-remind.title")}
          />
        }
      />
      {isDirectProjectAdmin && isLoading ? (
        <Loader className="mt-2">
          <Loader.Item height="50px" />
        </Loader>
      ) : (
        <AutomationPanel isOpen={settings.enabled}>
          <AutomationPanelRow label={t("project_settings.automations.auto-remind.duration")}>
            <Select<TLeadDayOption>
              getValues={() => leadDayOptions}
              value={selectedLeadDayOption}
              onChange={(val) => {
                const parsed = Number(val);
                if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 7) {
                  void handleUpdate({ lead_days: parsed });
                }
              }}
              getOptionValue={(option) => option.id}
              getOptionLabel={(option) => option.label}
              showSearch={false}
              pinSelected={false}
              disabled={isDisabled}
            >
              <Select.Trigger
                variant="select-md"
                disabled={isDisabled}
                aria-label={t("project_settings.automations.auto-remind.duration")}
              >
                <Select.Value />
              </Select.Trigger>
            </Select>
          </AutomationPanelRow>
          <AutomationPanelRow label={t("project_settings.automations.auto-remind.channels")}>
            <div className="flex flex-wrap items-center gap-4">
              <label className="inline-flex cursor-pointer items-center gap-2 text-body-xs-regular text-primary">
                <Checkbox
                  checked={settings.in_app_enabled}
                  disabled={isDisabled}
                  onCheckedChange={(checked) => void handleUpdate({ in_app_enabled: Boolean(checked) })}
                />
                <span>{t("project_settings.automations.auto-remind.in_app")}</span>
              </label>
              <label className="inline-flex cursor-pointer items-center gap-2 text-body-xs-regular text-primary">
                <Checkbox
                  checked={settings.email_enabled}
                  disabled={isDisabled}
                  onCheckedChange={(checked) => void handleUpdate({ email_enabled: Boolean(checked) })}
                />
                <span>{t("project_settings.automations.auto-remind.email")}</span>
              </label>
            </div>
          </AutomationPanelRow>
        </AutomationPanel>
      )}
    </div>
  );
});
