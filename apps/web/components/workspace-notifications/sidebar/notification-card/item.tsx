/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { observer } from "mobx-react";
import { ClockOutline, DocumentationOutline } from "@makeplane/propel/icons";
// plane imports
import type { TNotificationViewMode } from "@plane/constants";
import { ENotificationViewMode } from "@plane/constants";
import { Avatar } from "@makeplane/propel/components/avatar";
import { Badge } from "@makeplane/propel/components/badge";
import { setToast } from "@plane/blocks/toast";
import { Row } from "@plane/blocks/layout";
import { useTranslation } from "@plane/i18n";
import { cn, calculateTimeAgo, renderFormattedDate, renderFormattedTime, getFileURL } from "@plane/utils";
// hooks
import { useWorkspaceNotifications } from "@/hooks/store/notifications";
import { useNotification } from "@/hooks/store/notifications/use-notification";
import { useIssueDetail } from "@/hooks/store/use-issue-detail";
import { useWorkspace } from "@/hooks/store/use-workspace";
import { useAppRouter } from "@/hooks/use-app-router";
// services
import { extractWikiApiError, workspaceWikiService } from "@/services/wiki/workspace-wiki.service";
// local imports
import { NotificationContent } from "./content";
import { NotificationOption } from "./options";

type TNotificationItem = {
  workspaceSlug: string;
  notificationId: string;
  viewMode?: TNotificationViewMode;
};

function getPageNotificationKindKey(kind: string | undefined): string {
  switch (kind) {
    case "page.edited":
      return "wiki_notifications.kinds.edited";
    case "page.comment_changed":
      return "wiki_notifications.kinds.comment_changed";
    case "page.collaborator_changed":
      return "wiki_notifications.kinds.collaborator_changed";
    case "page.access_granted":
      return "wiki_notifications.kinds.access_granted";
    default:
      return "wiki_notifications.kinds.updated";
  }
}

export const NotificationItem = observer(function NotificationItem(props: TNotificationItem) {
  const { workspaceSlug, notificationId, viewMode = ENotificationViewMode.FULL } = props;
  const isCompact = viewMode === ENotificationViewMode.COMPACT;
  // hooks
  const router = useAppRouter();
  const { t, currentLocale } = useTranslation();
  const { currentSelectedNotificationId, setCurrentSelectedNotificationId } = useWorkspaceNotifications();
  const { asJson: notification, markNotificationAsRead } = useNotification(notificationId);
  const { getIsIssuePeeked, setPeekIssue } = useIssueDetail();
  const { getWorkspaceBySlug } = useWorkspace();
  // states
  const [isSnoozeStateModalOpen, setIsSnoozeStateModalOpen] = useState(false);
  const [customSnoozeModal, setCustomSnoozeModal] = useState(false);

  // derived values
  const isPageNotification = notification?.entity_name === "page";
  const isDueDateReminder =
    !isPageNotification &&
    (Boolean(notification?.sender?.startsWith("in_app:due_date_reminder:")) ||
      Boolean(notification?.data?.reminder?.kind));
  const pageId = notification?.entity_identifier || notification?.data?.page?.id || undefined;
  const projectId = notification?.project || undefined;
  const issueId = notification?.data?.issue?.id || undefined;
  const isUnread = notification.read_at === null;
  const workspace = getWorkspaceBySlug(workspaceSlug);

  const notificationField = notification?.data?.issue_activity?.field || undefined;
  const notificationTriggeredBy = notification.triggered_by_details || undefined;

  const handlePageNotificationClick = async () => {
    if (!workspaceSlug || !pageId || isSnoozeStateModalOpen || customSnoozeModal) return;
    setCurrentSelectedNotificationId(notificationId);
    if (notification.read_at === null) {
      try {
        await markNotificationAsRead(workspaceSlug);
      } catch (error) {
        console.error(error);
      }
    }
    try {
      await workspaceWikiService.fetchPageDetail(workspaceSlug, pageId);
      router.push(`/${workspaceSlug}/wiki/${pageId}`);
    } catch (error) {
      const parsed = extractWikiApiError(error);
      if (parsed.status === 404 || parsed.status === 403 || parsed.code === "page_access_revoked") {
        setToast({
          type: "error",
          title: t("common.error.label"),
          message: t("wiki_acl.access_revoked_description"),
        });
        return;
      }
      router.push(`/${workspaceSlug}/wiki/${pageId}`);
    }
  };

  const handleNotificationIssuePeekOverview = async () => {
    if (isPageNotification) {
      await handlePageNotificationClick();
      return;
    }
    if (workspaceSlug && projectId && issueId && !isSnoozeStateModalOpen && !customSnoozeModal) {
      setPeekIssue(undefined);
      setCurrentSelectedNotificationId(notificationId);

      // make the notification as read
      if (notification.read_at === null) {
        try {
          await markNotificationAsRead(workspaceSlug);
        } catch (error) {
          console.error(error);
        }
      }

      if (notification?.is_inbox_issue === false) {
        if (!getIsIssuePeeked(issueId)) {
          setPeekIssue({ workspaceSlug, projectId, issueId });
        }
      }
    }
  };

  if (!workspaceSlug || !notificationId || !notification?.id || !workspace?.id) return <></>;
  if (isPageNotification) {
    if (!pageId) return <></>;
  } else if (isDueDateReminder) {
    if (!projectId || !issueId) return <></>;
  } else if (!notificationField || !projectId) {
    return <></>;
  }

  const reminderKind = notification?.data?.reminder?.kind;
  const reminderLeadDays = notification?.data?.reminder?.lead_days;
  const renderDueDateReminderText = () => {
    if (reminderKind === "due_today") return t("automations.due_date_reminder_card.due_today");
    if (reminderKind === "overdue") return t("automations.due_date_reminder_card.overdue");
    if (reminderKind === "due_soon") {
      if (typeof reminderLeadDays === "number" && Number.isInteger(reminderLeadDays) && reminderLeadDays >= 1) {
        if (reminderLeadDays === 1) return t("automations.due_date_reminder_card.due_tomorrow");
        return t("automations.due_date_reminder_card.due_soon", { days: reminderLeadDays });
      }
      return t("automations.due_date_reminder_card.generic");
    }
    return t("automations.due_date_reminder_card.generic");
  };

  const pageActivityTime = notification?.data?.latest_at || notification.created_at;
  const aggregateCount = notification?.data?.count ?? 0;
  const pageDisplayTitle = notification?.data?.page?.name || notification?.title || t("wiki_collections.list.untitled");

  return (
    <Row
      className={cn(
        "group relative flex cursor-pointer items-center gap-2 border-b border-subtle transition-all",
        isCompact ? "py-2" : "py-4",
        {
          "bg-layer-1/30": currentSelectedNotificationId === notification?.id,
        }
      )}
      onClick={handleNotificationIssuePeekOverview}
    >
      {isUnread && (
        <div className="absolute top-[50%] left-2 h-1.5 w-1.5 flex-shrink-0 rounded-full bg-accent-primary" />
      )}

      <div className="relative flex w-full gap-2">
        <div
          className={cn(
            "relative flex flex-shrink-0 items-center justify-center rounded-full bg-layer-1",
            isCompact ? "h-8 w-8" : "h-12 w-12"
          )}
        >
          {notificationTriggeredBy ? (
            <Avatar
              alt={notificationTriggeredBy.display_name || notificationTriggeredBy?.first_name}
              fallback={(notificationTriggeredBy.display_name ||
                notificationTriggeredBy?.first_name)?.[0]?.toUpperCase()}
              src={getFileURL(notificationTriggeredBy.avatar_url)}
              size={isCompact ? "md" : "xl"}
            />
          ) : isDueDateReminder ? (
            <ClockOutline className="size-5 text-secondary" />
          ) : (
            isPageNotification && <DocumentationOutline className="size-5 text-secondary" />
          )}
        </div>

        <div className={cn("w-full", isCompact ? "space-y-0.5" : "space-y-1")}>
          <div className="relative flex h-8 items-center gap-3">
            <div
              className={cn(
                "-mt-2 line-clamp-1 w-full truncate overflow-hidden break-all whitespace-normal",
                isUnread ? "text-body-xs-semibold text-primary" : "text-body-xs-regular text-secondary"
              )}
            >
              {isPageNotification ? (
                <div className="flex items-center gap-1.5">
                  <span className="truncate">{t(getPageNotificationKindKey(notification?.data?.kind))}</span>
                  {aggregateCount > 1 && (
                    <Badge
                      size="sm"
                      variant="neutral"
                      label={t("wiki_notifications.aggregate_count", { count: aggregateCount })}
                    />
                  )}
                </div>
              ) : isDueDateReminder ? (
                <span className="truncate">{renderDueDateReminderText()}</span>
              ) : (
                <NotificationContent
                  notification={notification}
                  workspaceId={workspace.id}
                  workspaceSlug={workspaceSlug}
                  projectId={projectId!}
                  isUnread={isUnread}
                />
              )}
            </div>
            <NotificationOption
              workspaceSlug={workspaceSlug}
              notificationId={notification?.id}
              isSnoozeStateModalOpen={isSnoozeStateModalOpen}
              setIsSnoozeStateModalOpen={setIsSnoozeStateModalOpen}
              customSnoozeModal={customSnoozeModal}
              setCustomSnoozeModal={setCustomSnoozeModal}
            />
          </div>

          <div className="relative flex items-center gap-3 text-caption-sm-regular text-secondary">
            <div className="line-clamp-1 w-full truncate overflow-hidden break-words whitespace-normal">
              {isPageNotification ? (
                <span>{pageDisplayTitle}</span>
              ) : (
                <>
                  {notification?.data?.issue?.identifier}-{notification?.data?.issue?.sequence_id}&nbsp;
                  {notification?.data?.issue?.name}
                </>
              )}
            </div>
            <div className="flex-shrink-0">
              {notification?.snoozed_till ? (
                <p className="flex flex-shrink-0 items-center justify-end gap-x-1 text-tertiary">
                  <ClockOutline className="h-4 w-4" />
                  <span>
                    {t("common.till_time", {
                      date: renderFormattedDate(notification.snoozed_till, undefined, currentLocale) ?? "",
                      time: renderFormattedTime(notification.snoozed_till, "12-hour"),
                    })}
                  </span>
                </p>
              ) : (
                <p className="mt-auto flex-shrink-0 text-tertiary">
                  {(isPageNotification ? pageActivityTime : notification.created_at) &&
                    calculateTimeAgo((isPageNotification ? pageActivityTime : notification.created_at)!, currentLocale)}
                </p>
              )}
            </div>
          </div>
        </div>
      </div>
    </Row>
  );
});
