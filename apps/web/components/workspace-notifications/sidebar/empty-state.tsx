/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
// plane imports
import { ENotificationTab } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import { EmptyStateCompact } from "@plane/blocks/empty-state";

type TNotificationEmptyStateProps = {
  currentNotificationTab: ENotificationTab;
  hasActiveSearchOrFilters?: boolean;
  onClearSearchAndFilters?: () => void;
};

export const NotificationEmptyState = observer(function NotificationEmptyState({
  currentNotificationTab,
  hasActiveSearchOrFilters = false,
  onClearSearchAndFilters,
}: TNotificationEmptyStateProps) {
  // plane imports
  const { t } = useTranslation();

  if (hasActiveSearchOrFilters) {
    return (
      <EmptyStateCompact
        assetKey="search"
        assetClassName="size-24"
        title={t("notification.empty_state.search.title")}
        description={t("notification.empty_state.search.description")}
        actions={
          onClearSearchAndFilters
            ? [
                {
                  label: t("notification.empty_state.search.clear_action"),
                  onClick: onClearSearchAndFilters,
                  variant: "secondary",
                },
              ]
            : undefined
        }
        className="max-w-none px-5"
      />
    );
  }

  return (
    <>
      <EmptyStateCompact
        assetKey="inbox"
        assetClassName="size-24"
        title={
          currentNotificationTab === ENotificationTab.ALL
            ? t("workspace_empty_state.inbox_sidebar_all.title")
            : t("workspace_empty_state.inbox_sidebar_mentions.title")
        }
        className="max-w-none px-5"
      />
    </>
  );
});
