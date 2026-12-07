/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type React from "react";
import type { IconGlyph } from "@makeplane/propel/components/icon";
import { KeyOutline, LockOutline, SettingsOutline, SubscribeOutline, UserOutline } from "@makeplane/propel/icons";
import { observer } from "mobx-react";
import { useParams } from "react-router";
// plane imports
import {
  GROUPED_PROFILE_SETTINGS,
  PROFILE_SETTINGS_CATEGORIES,
  PROFILE_SETTINGS_CATEGORY_LABELS,
} from "@plane/constants";
import type { ISvgIcons } from "@plane/blocks/icons";
import type { TProfileSettingsTabs } from "@plane/types";
// local imports
import {
  SettingsSidebarSearchableCategories,
  type TSettingsSearchableCategory,
} from "../../sidebar/searchable-categories";
import { ProfileSettingsSidebarWorkspaceOptions } from "./workspace-options";

const ICONS: Record<TProfileSettingsTabs, IconGlyph | React.FC<ISvgIcons>> = {
  general: UserOutline,
  security: LockOutline,
  preferences: SettingsOutline,
  notifications: SubscribeOutline,
  "api-tokens": KeyOutline,
};

type Props = {
  activeTab: TProfileSettingsTabs;
  updateActiveTab: (tab: TProfileSettingsTabs) => void;
};

export const ProfileSettingsSidebarItemCategories = observer(function ProfileSettingsSidebarItemCategories(
  props: Props
) {
  const { activeTab, updateActiveTab } = props;
  // params
  const { profileTabId } = useParams();

  const categories: TSettingsSearchableCategory[] = PROFILE_SETTINGS_CATEGORIES.map((category) => ({
    category,
    label: PROFILE_SETTINGS_CATEGORY_LABELS[category],
    items: GROUPED_PROFILE_SETTINGS[category].map((item) => ({
      key: item.key,
      i18n_label: item.i18n_label,
      as: "button" as const,
      onClick: () => updateActiveTab(item.key),
      isActive: activeTab === item.key,
      icon: ICONS[item.key],
    })),
  })).filter((category) => category.items.length > 0);

  return (
    <SettingsSidebarSearchableCategories
      categories={categories}
      scope="profile"
      searchContainerClassName="px-3 pt-3 pb-1.5"
      contentClassName="mt-2 divide-y-0 gap-y-4 px-3 pb-4"
      categoryClassName="py-0"
      footer={profileTabId ? <ProfileSettingsSidebarWorkspaceOptions /> : undefined}
    />
  );
});
