/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
// plane imports
import { ENotificationOrderBy, NOTIFICATION_ORDER_BY_OPTIONS } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import type { TNotificationInboxOrderBy } from "@plane/types";
import { Icon } from "@makeplane/propel/components/icon";
import { IconButton } from "@makeplane/propel/components/icon-button";
import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "@makeplane/propel/components/menu";
import { Tooltip } from "@makeplane/propel/components/tooltip";
import { SortAscendingOutline, SortDescendingOutline } from "@makeplane/propel/icons";
// hooks
import { useWorkspaceNotifications } from "@/hooks/store/notifications";
import { usePlatformOS } from "@/hooks/use-platform-os";

export const NotificationOrderBy = observer(function NotificationOrderBy() {
  const { isMobile } = usePlatformOS();
  const { t } = useTranslation();
  const { orderBy, setOrderBy } = useWorkspaceNotifications();

  const isNonDefaultOrder = orderBy !== ENotificationOrderBy.NEWEST_FIRST;
  const SortIcon = orderBy === ENotificationOrderBy.OLDEST_FIRST ? SortAscendingOutline : SortDescendingOutline;

  return (
    <Menu>
      <div className="relative inline-flex">
        <Tooltip label={t("notification.order_by.label")} side="bottom" disabled={isMobile}>
          <MenuTrigger
            render={
              <IconButton
                size="sm"
                variant="secondary"
                icon={<Icon icon={SortIcon} />}
                aria-label={t("notification.order_by.label")}
              />
            }
          />
        </Tooltip>
        {isNonDefaultOrder && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute -top-0.5 -right-0.5 size-2 rounded-full bg-accent-primary"
          />
        )}
      </div>
      <MenuContent side="bottom" align="end">
        <MenuGroup>
          <MenuLabel>{t("notification.order_by.label")}</MenuLabel>
          <MenuRadioGroup
            value={orderBy}
            onValueChange={(value: string) => setOrderBy(value as TNotificationInboxOrderBy)}
          >
            {NOTIFICATION_ORDER_BY_OPTIONS.map((option) => (
              <MenuRadioItem key={option.value} value={option.value} label={t(option.i18n_label)} />
            ))}
          </MenuRadioGroup>
        </MenuGroup>
      </MenuContent>
    </Menu>
  );
});
