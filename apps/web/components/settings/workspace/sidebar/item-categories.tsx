/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import { usePathname } from "next/navigation";
import { useParams } from "react-router";
// plane imports
import {
  EUserPermissionsLevel,
  GROUPED_WORKSPACE_SETTINGS,
  WORKSPACE_SETTINGS_CATEGORIES,
  WORKSPACE_SETTINGS_CATEGORY_LABELS,
} from "@plane/constants";
import { joinUrlPath } from "@plane/utils";
// components
import {
  SettingsSidebarSearchableCategories,
  type TSettingsSearchableCategory,
} from "@/components/settings/sidebar/searchable-categories";
// hooks
import { useUserPermissions } from "@/hooks/store/user";
// local imports
import { WORKSPACE_SETTINGS_ICONS } from "./item-icon";

export const WorkspaceSettingsSidebarItemCategories = observer(function WorkspaceSettingsSidebarItemCategories() {
  // params
  const { workspaceSlug } = useParams();
  const pathname = usePathname();
  // store hooks
  const { allowPermissions } = useUserPermissions();

  const accessibleCategories: TSettingsSearchableCategory[] = WORKSPACE_SETTINGS_CATEGORIES.map((category) => {
    const categoryItems = GROUPED_WORKSPACE_SETTINGS[category];
    const accessibleItems = categoryItems.filter((item) =>
      allowPermissions(item.access, EUserPermissionsLevel.WORKSPACE, workspaceSlug)
    );

    return {
      category,
      label: WORKSPACE_SETTINGS_CATEGORY_LABELS[category],
      items: accessibleItems.map((item) => {
        const isItemActive =
          item.href === "/settings"
            ? pathname === `/${workspaceSlug}${item.href}/`
            : new RegExp(`^/${workspaceSlug}${item.href}/`).test(pathname);

        return {
          key: item.key,
          i18n_label: item.i18n_label,
          as: "link" as const,
          href: joinUrlPath(workspaceSlug ?? "", item.href),
          isActive: isItemActive,
          icon: WORKSPACE_SETTINGS_ICONS[item.key],
        };
      }),
    };
  }).filter((category) => category.items.length > 0);

  return (
    <SettingsSidebarSearchableCategories
      categories={accessibleCategories}
      scope="workspace"
      resetKey={workspaceSlug ?? ""}
    />
  );
});
