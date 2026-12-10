/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import { SelectField } from "@makeplane/propel/components/select-field";
import { useTranslation } from "@plane/i18n";
import { SettingsControlItem } from "@/components/settings/control-item";
import { useUserProfile } from "@/hooks/store/user";
import {
  fromCalendarWeekendsOptionValue,
  toCalendarWeekendsOptionValue,
  type TCalendarWeekendsPreferenceValue,
} from "@/lib/preferences/calendar";
import { useProfilePreferenceUpdate } from "./use-profile-preference-update";

export const CalendarShowWeekendsPreference = observer(function CalendarShowWeekendsPreference() {
  const { t } = useTranslation();
  const { data: userProfile } = useUserProfile();
  const { commitPreferenceUpdate } = useProfilePreferenceUpdate();

  const title = t("account_settings.preferences.calendar_show_weekends.title");
  const description = t("account_settings.preferences.calendar_show_weekends.description");
  const currentValue = toCalendarWeekendsOptionValue(userProfile?.calendar_show_weekends);

  const options: { value: TCalendarWeekendsPreferenceValue; label: string }[] = [
    {
      value: "follow_view",
      label: t("account_settings.preferences.calendar_show_weekends.options.follow_view"),
    },
    {
      value: "always_show",
      label: t("account_settings.preferences.calendar_show_weekends.options.always_show"),
    },
    {
      value: "always_hide",
      label: t("account_settings.preferences.calendar_show_weekends.options.always_hide"),
    },
  ];

  const handleChange = (value: TCalendarWeekendsPreferenceValue) => {
    void commitPreferenceUpdate(
      { calendar_show_weekends: fromCalendarWeekendsOptionValue(value) },
      {
        successMessage: t("account_settings.preferences.calendar_show_weekends.updated"),
        errorMessage: t("account_settings.preferences.calendar_show_weekends.update_failed"),
      }
    );
  };

  return (
    <SettingsControlItem
      title={title}
      description={description}
      control={
        <SelectField<TCalendarWeekendsPreferenceValue>
          aria-label={title}
          size="md"
          width="fit"
          options={options}
          value={currentValue}
          onValueChange={(value) => {
            if (value !== null) handleChange(value);
          }}
        />
      }
    />
  );
});
