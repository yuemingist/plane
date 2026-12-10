/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
// plane imports
import type { TNotificationViewMode } from "@plane/constants";
import { ENotificationLoader, ENotificationQueryParamType, ENotificationViewMode } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
// components
import { NotificationItem } from "@/components/workspace-notifications/sidebar/notification-card/item";
// hooks
import { useWorkspaceNotifications } from "@/hooks/store/notifications";
import { useUserProfile } from "@/hooks/store/user";

type TNotificationCardListRoot = {
  workspaceSlug: string;
  workspaceId: string;
};

export const NotificationCardListRoot = observer(function NotificationCardListRoot(props: TNotificationCardListRoot) {
  const { workspaceSlug, workspaceId } = props;
  // hooks
  const {
    loader,
    paginationInfo,
    paginationOwner,
    activeListSessionId,
    getNotifications,
    notificationIdsByWorkspaceId,
  } = useWorkspaceNotifications();
  const { data: userProfile } = useUserProfile();
  const notificationIds = notificationIdsByWorkspaceId(workspaceId);
  const { t } = useTranslation();
  const viewMode: TNotificationViewMode =
    userProfile?.notification_view_mode === ENotificationViewMode.COMPACT
      ? ENotificationViewMode.COMPACT
      : ENotificationViewMode.FULL;

  const getNextNotifications = async (
    targetWorkspaceSlug: string,
    expectedCursor?: string,
    expectedSessionId?: number
  ) => {
    try {
      await getNotifications(
        targetWorkspaceSlug,
        ENotificationLoader.PAGINATION_LOADER,
        ENotificationQueryParamType.NEXT,
        expectedCursor,
        expectedSessionId
      );
    } catch (error) {
      console.error(error);
    }
  };

  if (!workspaceSlug || !workspaceId || !notificationIds) return <></>;
  const nextCursor = paginationInfo?.next_cursor;
  const listSessionId = activeListSessionId;
  const canLoadMoreNext = Boolean(
    paginationInfo?.next_page_results &&
    nextCursor &&
    paginationOwner &&
    paginationOwner.workspaceSlug === workspaceSlug &&
    paginationOwner.nextCursor === nextCursor &&
    paginationOwner.listSessionId === listSessionId
  );
  return (
    <>
      {notificationIds.map((notificationId: string) => (
        <NotificationItem
          key={notificationId}
          workspaceSlug={workspaceSlug}
          notificationId={notificationId}
          viewMode={viewMode}
        />
      ))}

      {/* fetch next page notifications */}
      {canLoadMoreNext && (
        <>
          {loader === ENotificationLoader.PAGINATION_LOADER ? (
            <div className="flex items-center justify-center py-4 text-body-xs-medium">
              <div className="text-accent-secondary">{t("loading")}...</div>
            </div>
          ) : (
            <div className="flex items-center justify-center py-4 text-body-xs-medium">
              <button
                type="button"
                disabled={Boolean(loader)}
                className="cursor-pointer text-accent-secondary transition-colors hover:text-accent-primary disabled:cursor-not-allowed disabled:opacity-50"
                onClick={() => {
                  void getNextNotifications(workspaceSlug, nextCursor, listSessionId);
                }}
              >
                {t("load_more")}
              </button>
            </div>
          )}
        </>
      )}
    </>
  );
});
