/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useRef } from "react";
import { observer } from "mobx-react";
// plane imports
import type { TNotificationTab, TNotificationViewMode } from "@plane/constants";
import {
  ENotificationTab,
  ENotificationViewMode,
  NOTIFICATION_TABS,
  NOTIFICATION_VIEW_MODE_OPTIONS,
} from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import { Icon } from "@makeplane/propel/components/icon";
import { IconButton } from "@makeplane/propel/components/icon-button";
import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "@makeplane/propel/components/menu";
import { RestoreOutline, SettingsOutline, TickOutline } from "@makeplane/propel/icons";
import { setToast } from "@plane/blocks/toast";
// hooks
import { useWorkspaceNotifications } from "@/hooks/store/notifications";
import { useUserProfile } from "@/hooks/store/user";
import { usePlatformOS } from "@/hooks/use-platform-os";

type TNotificationDefaultViewMenuProps = {
  workspaceSlug: string;
};

export const NotificationDefaultViewMenu = observer(function NotificationDefaultViewMenu(
  props: TNotificationDefaultViewMenuProps
) {
  const { workspaceSlug } = props;
  const { t } = useTranslation();
  const { isMobile } = usePlatformOS();
  const { data: userProfile, updateUserProfile } = useUserProfile();
  const workspaceNotificationsStore = useWorkspaceNotifications();
  const { defaultView, isSavingDefaultView, setDefaultTabPreference, saveCurrentAsDefaultView, resetDefaultView } =
    workspaceNotificationsStore;
  const latestWorkspaceSlugRef = useRef(workspaceSlug);
  latestWorkspaceSlugRef.current = workspaceSlug;
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const captureContext = () => ({
    workspaceSlug,
    inboxSessionSeq: workspaceNotificationsStore.inboxSessionSeq,
  });

  const isContextStillActive = (started: { workspaceSlug: string; inboxSessionSeq: number | undefined }): boolean =>
    isMountedRef.current &&
    latestWorkspaceSlugRef.current === started.workspaceSlug &&
    (workspaceNotificationsStore.activeWorkspaceSlug === undefined ||
      workspaceNotificationsStore.activeWorkspaceSlug === started.workspaceSlug) &&
    workspaceNotificationsStore.inboxSessionSeq === started.inboxSessionSeq;

  const savedDefaultTab = defaultView?.default_tab ?? ENotificationTab.ALL;
  const currentViewMode: TNotificationViewMode =
    userProfile?.notification_view_mode === ENotificationViewMode.COMPACT
      ? ENotificationViewMode.COMPACT
      : ENotificationViewMode.FULL;

  const handleDefaultTabChange = async (value: string) => {
    const started = captureContext();
    const nextTab = value === ENotificationTab.MENTIONS ? ENotificationTab.MENTIONS : ENotificationTab.ALL;
    try {
      const updated = await setDefaultTabPreference(started.workspaceSlug, nextTab as TNotificationTab);
      if (!updated || !isContextStillActive(started)) return;
      setToast({
        type: "success",
        title: t("common.success"),
        message: t("notification.default_view.toasts.saved"),
      });
    } catch {
      if (!isContextStillActive(started)) return;
      setToast({
        type: "error",
        title: t("common.error.label"),
        message: t("notification.default_view.toasts.save_error"),
      });
    }
  };

  const handleViewModeChange = async (value: string) => {
    const started = captureContext();
    const nextMode: TNotificationViewMode =
      value === ENotificationViewMode.COMPACT ? ENotificationViewMode.COMPACT : ENotificationViewMode.FULL;
    try {
      await updateUserProfile({ notification_view_mode: nextMode });
      if (!isContextStillActive(started)) return;
      setToast({
        type: "success",
        title: t("common.success"),
        message: t("notification.default_view.toasts.density_updated"),
      });
    } catch {
      if (!isContextStillActive(started)) return;
      setToast({
        type: "error",
        title: t("common.error.label"),
        message: t("notification.default_view.toasts.density_error"),
      });
    }
  };

  const handleSaveCurrentAsDefault = async () => {
    const started = captureContext();
    try {
      const updated = await saveCurrentAsDefaultView(started.workspaceSlug);
      if (!updated || !isContextStillActive(started)) return;
      setToast({
        type: "success",
        title: t("common.success"),
        message: t("notification.default_view.toasts.saved"),
      });
    } catch {
      if (!isContextStillActive(started)) return;
      setToast({
        type: "error",
        title: t("common.error.label"),
        message: t("notification.default_view.toasts.save_error"),
      });
    }
  };

  const handleResetDefaultView = async () => {
    const started = captureContext();
    try {
      const reset = await resetDefaultView(started.workspaceSlug);
      if (!reset || !isContextStillActive(started)) return;
      if (currentViewMode !== ENotificationViewMode.FULL) {
        await updateUserProfile({ notification_view_mode: ENotificationViewMode.FULL });
        if (!isContextStillActive(started)) return;
      }
      setToast({
        type: "success",
        title: t("common.success"),
        message: t("notification.default_view.toasts.reset"),
      });
    } catch {
      if (!isContextStillActive(started)) return;
      setToast({
        type: "error",
        title: t("common.error.label"),
        message: t("notification.default_view.toasts.reset_error"),
      });
    }
  };

  return (
    <Menu>
      <MenuTrigger
        render={
          <IconButton
            size="sm"
            variant="ghost"
            icon={<Icon icon={SettingsOutline} />}
            loading={isSavingDefaultView}
            aria-label={t("notification.default_view.label")}
            showTooltip={!isMobile}
          />
        }
      />
      <MenuContent side="bottom" align="end">
        <MenuGroup>
          <MenuLabel>{t("notification.default_view.default_tab")}</MenuLabel>
          <MenuRadioGroup value={savedDefaultTab} onValueChange={(value: string) => void handleDefaultTabChange(value)}>
            {NOTIFICATION_TABS.map((tab) => (
              <MenuRadioItem key={tab.value} value={tab.value} label={t(tab.i18n_label)} />
            ))}
          </MenuRadioGroup>
        </MenuGroup>

        <MenuSeparator />

        <MenuGroup>
          <MenuLabel>{t("notification.default_view.density.label")}</MenuLabel>
          <MenuRadioGroup value={currentViewMode} onValueChange={(value: string) => void handleViewModeChange(value)}>
            {NOTIFICATION_VIEW_MODE_OPTIONS.map((mode) => (
              <MenuRadioItem key={mode.value} value={mode.value} label={t(mode.i18n_label)} />
            ))}
          </MenuRadioGroup>
        </MenuGroup>

        <MenuSeparator />

        <MenuItem
          icon={<Icon icon={TickOutline} />}
          label={t("notification.default_view.save_current")}
          disabled={isSavingDefaultView}
          onClick={() => {
            void handleSaveCurrentAsDefault();
          }}
        />
        <MenuItem
          icon={<Icon icon={RestoreOutline} />}
          label={t("notification.default_view.reset_default")}
          disabled={isSavingDefaultView}
          onClick={() => {
            void handleResetDefaultView();
          }}
        />
      </MenuContent>
    </Menu>
  );
});
