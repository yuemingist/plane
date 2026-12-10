/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
// plane imports
import { useTranslation } from "@plane/i18n";
import { Icon } from "@makeplane/propel/components/icon";
import { IconButton } from "@makeplane/propel/components/icon-button";
import { Tooltip } from "@makeplane/propel/components/tooltip";
import { SearchOutline } from "@makeplane/propel/icons";
// hooks
import { useWorkspaceNotifications } from "@/hooks/store/notifications";
import { usePlatformOS } from "@/hooks/use-platform-os";
// local imports
import { NotificationFilter } from "../../filters/menu";
import { NotificationHeaderMenuOption } from "./menu-option";
import { NotificationOrderBy } from "./order-by";

export const NotificationSidebarHeaderOptions = observer(function NotificationSidebarHeaderOptions() {
  const { isMobile } = usePlatformOS();
  const { t } = useTranslation();
  const { isSearchInputOpen, searchQuery, setSearchInputOpen } = useWorkspaceNotifications();
  const isSearchActive = isSearchInputOpen || searchQuery.trim().length > 0;

  return (
    <div className="relative flex h-8 shrink-0 items-center justify-center gap-1 text-body-xs-medium">
      {/* notification search toggle */}
      <div className="relative inline-flex">
        <Tooltip label={t("notification.search.label")} side="bottom" disabled={isMobile}>
          <IconButton
            size="sm"
            variant={isSearchActive ? "primary" : "secondary"}
            icon={<Icon icon={SearchOutline} />}
            aria-label={t("notification.search.label")}
            aria-expanded={isSearchActive}
            onClick={() => setSearchInputOpen(!isSearchInputOpen)}
          />
        </Tooltip>
      </div>

      {/* notification filters */}
      <NotificationFilter />

      {/* notification order by */}
      <NotificationOrderBy />

      {/* notification menu options */}
      <NotificationHeaderMenuOption />
    </div>
  );
});
