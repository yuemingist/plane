/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import { Switch } from "@makeplane/propel/components/switch";
import { useTranslation } from "@plane/i18n";
import { SettingsControlItem } from "@/components/settings/control-item";
import { useUserProfile } from "@/hooks/store/user";
import { syncSmoothCursorAttribute } from "@/lib/preferences/smooth-cursor";
import { useProfilePreferenceUpdate } from "./use-profile-preference-update";

export const SmoothCursorPreference = observer(function SmoothCursorPreference() {
  const { t } = useTranslation();
  const { data: userProfile } = useUserProfile();
  const { commitPreferenceUpdate } = useProfilePreferenceUpdate();

  const isEnabled = Boolean(userProfile?.is_smooth_cursor_enabled);

  const handleChange = (checked: boolean) => {
    syncSmoothCursorAttribute(checked);
    void commitPreferenceUpdate(
      { is_smooth_cursor_enabled: checked },
      {
        successMessage: t("account_settings.preferences.smooth_cursor.updated"),
        errorMessage: t("account_settings.preferences.smooth_cursor.update_failed"),
      },
      () => {
        syncSmoothCursorAttribute(userProfile?.is_smooth_cursor_enabled);
      }
    );
  };

  return (
    <SettingsControlItem
      title={t("smooth_cursor")}
      description={t("select_the_cursor_motion_style_that_feels_right_for_you")}
      control={<Switch size="sm" checked={isEnabled} onCheckedChange={handleChange} aria-label={t("smooth_cursor")} />}
    />
  );
});
