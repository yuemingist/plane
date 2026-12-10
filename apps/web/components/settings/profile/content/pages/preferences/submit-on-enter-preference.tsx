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
import { getModEnterShortcutLabel } from "@/lib/preferences/comment-shortcuts";
import { useProfilePreferenceUpdate } from "./use-profile-preference-update";

export const SubmitOnEnterPreference = observer(function SubmitOnEnterPreference() {
  const { t } = useTranslation();
  const { data: userProfile } = useUserProfile();
  const { commitPreferenceUpdate } = useProfilePreferenceUpdate();

  const isEnabled = Boolean(userProfile?.submit_on_enter);
  const modEnterShortcut = getModEnterShortcutLabel();
  const title = t("account_settings.preferences.submit_on_enter.title");
  const description = t("account_settings.preferences.submit_on_enter.description", {
    shortcut: modEnterShortcut,
  });

  const handleChange = (checked: boolean) => {
    void commitPreferenceUpdate(
      { submit_on_enter: checked },
      {
        successMessage: t("account_settings.preferences.submit_on_enter.updated"),
        errorMessage: t("account_settings.preferences.submit_on_enter.update_failed"),
      }
    );
  };

  return (
    <SettingsControlItem
      title={title}
      description={description}
      control={<Switch size="sm" checked={isEnabled} onCheckedChange={handleChange} aria-label={title} />}
    />
  );
});
