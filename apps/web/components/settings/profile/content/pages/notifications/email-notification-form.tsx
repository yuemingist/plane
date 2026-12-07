/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useRef } from "react";
import { observer } from "mobx-react";
import { Controller, useForm } from "react-hook-form";
// plane imports
import { useTranslation } from "@plane/i18n";
import { setToast } from "@plane/blocks/toast";
import type { IUserEmailNotificationSettings } from "@plane/types";
import { Switch } from "@makeplane/propel/components/switch";
// components
import { SettingsControlItem } from "@/components/settings/control-item";
// services
import { UserService } from "@/services/user.service";

type Props = {
  data: IUserEmailNotificationSettings;
};

// services
const userService = new UserService();

const EMAIL_NOTIFICATION_KEYS: (keyof IUserEmailNotificationSettings)[] = [
  "property_change",
  "state_change",
  "issue_completed",
  "comment",
  "mention",
  "due_date_reminder_email",
];

export const NotificationsProfileSettingsForm = observer(function NotificationsProfileSettingsForm(props: Props) {
  const { data } = props;
  // translation
  const { t } = useTranslation();
  // form data
  const { control, reset, setValue } = useForm<IUserEmailNotificationSettings>({
    defaultValues: {
      ...data,
    },
  });

  const formQueueRef = useRef<Promise<void>>(Promise.resolve());
  const latestSeqRef = useRef<Partial<Record<keyof IUserEmailNotificationSettings, number>>>({});
  const completedSeqRef = useRef<Partial<Record<keyof IUserEmailNotificationSettings, number>>>({});
  const confirmedRef = useRef<IUserEmailNotificationSettings>({ ...data });

  const handleSettingChange = (key: keyof IUserEmailNotificationSettings, value: boolean) => {
    const seq = (latestSeqRef.current[key] ?? 0) + 1;
    latestSeqRef.current[key] = seq;

    const prev = formQueueRef.current;
    const run = async () => {
      await prev.catch(() => undefined);
      try {
        const updated = await userService.updateCurrentUserEmailNotificationSettings({
          [key]: value,
        });
        for (const fieldKey of EMAIL_NOTIFICATION_KEYS) {
          if (typeof updated?.[fieldKey] === "boolean") {
            confirmedRef.current[fieldKey] = updated[fieldKey];
          } else if (fieldKey === key) {
            confirmedRef.current[fieldKey] = value;
          }
        }
        completedSeqRef.current[key] = seq;

        if (latestSeqRef.current[key] === seq) {
          for (const fieldKey of EMAIL_NOTIFICATION_KEYS) {
            if ((latestSeqRef.current[fieldKey] ?? 0) === (completedSeqRef.current[fieldKey] ?? 0)) {
              setValue(fieldKey, Boolean(confirmedRef.current[fieldKey]));
            }
          }
          setToast({
            title: t("success"),
            type: "success",
            message: t("email_notification_setting_updated_successfully"),
          });
        }
      } catch (_error) {
        completedSeqRef.current[key] = seq;
        if (latestSeqRef.current[key] === seq) {
          setValue(key, Boolean(confirmedRef.current[key]));
          setToast({
            title: t("error"),
            type: "error",
            message: t("failed_to_update_email_notification_setting"),
          });
        }
      }
    };

    const next = run();
    formQueueRef.current = next;
    return next;
  };

  useEffect(() => {
    confirmedRef.current = { ...data };
    const hasPending = EMAIL_NOTIFICATION_KEYS.some(
      (fieldKey) => (latestSeqRef.current[fieldKey] ?? 0) !== (completedSeqRef.current[fieldKey] ?? 0)
    );
    if (!hasPending) {
      reset(data);
    }
  }, [reset, data]);

  return (
    <div className="flex flex-col gap-y-1">
      <SettingsControlItem
        title={t("property_changes")}
        description={t("property_changes_description")}
        control={
          <Controller
            control={control}
            name="property_change"
            render={({ field: { value, onChange } }) => (
              <Switch
                size="sm"
                checked={value}
                onCheckedChange={(newValue) => {
                  onChange(newValue);
                  void handleSettingChange("property_change", newValue);
                }}
                aria-label={t("property_changes")}
              />
            )}
          />
        }
      />
      <SettingsControlItem
        title={t("state_change")}
        description={t("state_change_description")}
        control={
          <Controller
            control={control}
            name="state_change"
            render={({ field: { value, onChange } }) => (
              <Switch
                size="sm"
                checked={value}
                onCheckedChange={(newValue) => {
                  onChange(newValue);
                  void handleSettingChange("state_change", newValue);
                }}
                aria-label={t("state_change")}
              />
            )}
          />
        }
      />
      <div className="border-l-3 border-subtle-1 pl-3">
        <SettingsControlItem
          title={t("issue_completed")}
          description={t("issue_completed_description")}
          control={
            <Controller
              control={control}
              name="issue_completed"
              render={({ field: { value, onChange } }) => (
                <Switch
                  size="sm"
                  checked={value}
                  onCheckedChange={(newValue) => {
                    onChange(newValue);
                    void handleSettingChange("issue_completed", newValue);
                  }}
                  aria-label={t("issue_completed")}
                />
              )}
            />
          }
        />
      </div>
      <SettingsControlItem
        title={t("comments")}
        description={t("comments_description")}
        control={
          <Controller
            control={control}
            name="comment"
            render={({ field: { value, onChange } }) => (
              <Switch
                size="sm"
                checked={value}
                onCheckedChange={(newValue) => {
                  onChange(newValue);
                  void handleSettingChange("comment", newValue);
                }}
                aria-label={t("comments")}
              />
            )}
          />
        }
      />
      <SettingsControlItem
        title={t("mentions")}
        description={t("mentions_description")}
        control={
          <Controller
            control={control}
            name="mention"
            render={({ field: { value, onChange } }) => (
              <Switch
                size="sm"
                checked={value}
                onCheckedChange={(newValue) => {
                  onChange(newValue);
                  void handleSettingChange("mention", newValue);
                }}
                aria-label={t("mentions")}
              />
            )}
          />
        }
      />
      <SettingsControlItem
        title={t("automations.due_date_reminder_email.title")}
        description={t("automations.due_date_reminder_email.description")}
        control={
          <Controller
            control={control}
            name="due_date_reminder_email"
            render={({ field: { value, onChange } }) => (
              <Switch
                size="sm"
                checked={Boolean(value)}
                onCheckedChange={(newValue) => {
                  onChange(newValue);
                  void handleSettingChange("due_date_reminder_email", newValue);
                }}
                aria-label={t("automations.due_date_reminder_email.title")}
              />
            )}
          />
        }
      />
    </div>
  );
});
