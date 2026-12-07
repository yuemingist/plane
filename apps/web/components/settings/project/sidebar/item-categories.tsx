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
  GROUPED_PROJECT_SETTINGS,
  PROJECT_SETTINGS_CATEGORIES,
  PROJECT_SETTINGS_CATEGORY_LABELS,
} from "@plane/constants";
// components
import {
  SettingsSidebarSearchableCategories,
  type TSettingsSearchableCategory,
} from "@/components/settings/sidebar/searchable-categories";
// hooks
import { useUserPermissions } from "@/hooks/store/user";
// local imports
import { PROJECT_SETTINGS_ICONS } from "./item-icon";

type Props = {
  projectId: string;
};

export const ProjectSettingsSidebarItemCategories = observer(function ProjectSettingsSidebarItemCategories(
  props: Props
) {
  const { projectId } = props;
  // params
  const { workspaceSlug } = useParams();
  const pathname = usePathname();
  // store hooks
  const { allowPermissions, allowDirectProjectPermissions } = useUserPermissions();

  const accessibleCategories: TSettingsSearchableCategory[] = PROJECT_SETTINGS_CATEGORIES.map((category) => {
    const categoryItems = GROUPED_PROJECT_SETTINGS[category];
    const accessibleItems = categoryItems.filter((item) =>
      item.directAccessOnly
        ? allowDirectProjectPermissions(item.access, workspaceSlug, projectId)
        : allowPermissions(item.access, EUserPermissionsLevel.PROJECT, workspaceSlug, projectId)
    );

    return {
      category,
      label: PROJECT_SETTINGS_CATEGORY_LABELS[category],
      items: accessibleItems.map((item) => {
        const isItemActive =
          item.href === ""
            ? pathname === `/${workspaceSlug}/settings/projects/${projectId}${item.href}/`
            : new RegExp(`^/${workspaceSlug}/settings/projects/${projectId}${item.href}/`).test(pathname);

        return {
          key: item.key,
          i18n_label: item.i18n_label,
          as: "link" as const,
          href: `/${workspaceSlug}/settings/projects/${projectId}${item.href}/`,
          isActive: isItemActive,
          icon: PROJECT_SETTINGS_ICONS[item.key],
        };
      }),
    };
  }).filter((category) => category.items.length > 0);

  return (
    <SettingsSidebarSearchableCategories
      categories={accessibleCategories}
      scope="project"
      resetKey={`${workspaceSlug ?? ""}:${projectId}`}
      contentClassName="pb-5"
    />
  );
});
