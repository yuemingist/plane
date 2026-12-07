/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import { FilterOutline } from "@makeplane/propel/icons";
// plane imports
import type { ENotificationFilterType } from "@plane/constants";
import { ENotificationEntityFilter, FILTER_TYPE_OPTIONS } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import { Icon } from "@makeplane/propel/components/icon";
import { IconButton } from "@makeplane/propel/components/icon-button";
import { Menu, MenuCheckboxItem, MenuContent, MenuTrigger } from "@makeplane/propel/components/menu";
import { Tooltip } from "@makeplane/propel/components/tooltip";
// hooks
import { useWorkspaceNotifications } from "@/hooks/store/notifications";
import { usePlatformOS } from "@/hooks/use-platform-os";

export const NotificationFilter = observer(function NotificationFilter() {
  // hooks
  const { isMobile } = usePlatformOS();
  const { t } = useTranslation();
  const { filters, updateFilters } = useWorkspaceNotifications();

  const handleFilterTypeChange = (filterType: ENotificationFilterType, filterValue: boolean) =>
    updateFilters("type", {
      ...filters.type,
      [filterType]: filterValue,
    });

  return (
    // A toggle list: checkbox rows keep the menu open, as the legacy popover did.
    <Menu>
      <Tooltip label={t("notification.options.filters")} side="bottom" disabled={isMobile}>
        <MenuTrigger
          render={
            <IconButton
              size="sm"
              variant="secondary"
              icon={<Icon icon={FilterOutline} />}
              aria-label={t("notification.options.filters")}
            />
          }
        />
      </Tooltip>
      <MenuContent side="bottom" align="end">
        <MenuCheckboxItem
          label={t("wiki_notifications.filter_pages")}
          checked={filters?.entity === ENotificationEntityFilter.PAGE}
          onCheckedChange={(checked) =>
            updateFilters("entity", checked ? ENotificationEntityFilter.PAGE : ENotificationEntityFilter.ALL)
          }
        />
        <MenuCheckboxItem
          label={t("common.work_items")}
          checked={filters?.entity === ENotificationEntityFilter.ISSUE}
          onCheckedChange={(checked) =>
            updateFilters("entity", checked ? ENotificationEntityFilter.ISSUE : ENotificationEntityFilter.ALL)
          }
        />
        {FILTER_TYPE_OPTIONS.map((filter) => (
          <MenuCheckboxItem
            key={filter.value}
            label={t(filter.i18n_label)}
            checked={filters?.type?.[filter.value] || false}
            onCheckedChange={(checked) => handleFilterTypeChange(filter.value, checked)}
          />
        ))}
      </MenuContent>
    </Menu>
  );
});
