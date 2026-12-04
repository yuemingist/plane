/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { observer } from "mobx-react";
import { useParams } from "next/navigation";
import useSWR, { useSWRConfig } from "swr";
import { DeleteOutline } from "@makeplane/propel/icons";
import { Avatar } from "@makeplane/propel/components/avatar";
import { Button } from "@makeplane/propel/components/button";
import { Icon } from "@makeplane/propel/components/icon";
import { IconButton } from "@makeplane/propel/components/icon-button";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TPageSubscriber, TPageSubscriptionResponse, TWikiCursorPage } from "@plane/types";
import { getFileURL } from "@plane/utils";
import { extractWikiApiError, workspaceWikiService } from "@/services/wiki/workspace-wiki.service";
import type { TPageInstance } from "@/store/pages/base-page";

type Props = {
  page: TPageInstance;
};

export const PageNavigationPaneInfoTabSubscribers = observer(function PageNavigationPaneInfoTabSubscribers({
  page,
}: Props) {
  const { workspaceSlug } = useParams();
  const slug = workspaceSlug?.toString() ?? "";
  const { t } = useTranslation();
  const { mutate } = useSWRConfig();
  const [busyId, setBusyId] = useState<string | null>(null);

  const pageId = page.id;
  const canRead = page.capabilities?.can_read ?? page.canCurrentUserAccessPage;
  const canManageSubscribers = page.capabilities?.can_share ?? page.canCurrentUserChangeAccess;
  const isArchived = Boolean(page.archived_at);

  const { data: subscription } = useSWR<TPageSubscriptionResponse>(
    slug && pageId && canRead ? ["PAGE_SUBSCRIPTION", slug, pageId] : null,
    () => workspaceWikiService.getPageSubscription(slug, pageId!)
  );

  const { data: subscribersPage, mutate: mutateSubscribers } = useSWR<TWikiCursorPage<TPageSubscriber>>(
    slug && pageId && canManageSubscribers ? ["PAGE_SUBSCRIBERS", slug, pageId] : null,
    () => workspaceWikiService.listPageSubscribers(slug, pageId!)
  );

  if (!slug || !pageId || !canRead) return null;

  const isSubscribed = Boolean(subscription?.subscribed);
  const canToggleSelf = isSubscribed || !isArchived;

  const handleToggleSelf = async () => {
    if (busyId || !canToggleSelf) return;
    setBusyId("self");
    try {
      const next = isSubscribed
        ? await workspaceWikiService.unsubscribeFromPage(slug, pageId)
        : await workspaceWikiService.subscribeToPage(slug, pageId);
      await mutate(["PAGE_SUBSCRIPTION", slug, pageId], next ?? { subscribed: !isSubscribed }, false);
      if (canManageSubscribers) {
        await mutateSubscribers();
      }
      setToast({
        type: "success",
        title: t("common.success"),
        message: t(isSubscribed ? "wiki_notifications.unsubscribed" : "wiki_notifications.subscribed"),
      });
    } catch (error) {
      setToast({
        type: "error",
        title: t("common.error.label"),
        message: extractWikiApiError(error).message || t("common.something_went_wrong"),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleRemoveSubscriber = async (userId: string) => {
    if (busyId) return;
    setBusyId(userId);
    try {
      await workspaceWikiService.removePageSubscriber(slug, pageId, userId);
      await mutateSubscribers();
      await mutate(["PAGE_SUBSCRIPTION", slug, pageId]);
      setToast({
        type: "success",
        title: t("common.success"),
        message: t("wiki_notifications.subscriber_removed"),
      });
    } catch (error) {
      setToast({
        type: "error",
        title: t("common.error.label"),
        message: extractWikiApiError(error).message || t("common.something_went_wrong"),
      });
    } finally {
      setBusyId(null);
    }
  };

  const subscribers = subscribersPage?.results ?? [];

  return (
    <div className="mt-5 space-y-3 border-t border-subtle pt-4">
      <div className="flex items-center justify-between gap-2">
        <div>
          <p className="text-body-xs-medium text-primary">{t("wiki_notifications.subscription_title")}</p>
          <p className="text-caption-sm-regular text-tertiary">{t("wiki_notifications.subscription_description")}</p>
        </div>
        {canToggleSelf && (
          <Button
            type="button"
            variant={isSubscribed ? "secondary" : "primary"}
            size="sm"
            stretch="auto"
            disabled={busyId !== null}
            label={t(isSubscribed ? "wiki_notifications.unsubscribe_button" : "wiki_notifications.subscribe_button")}
            onClick={() => void handleToggleSelf()}
          />
        )}
      </div>

      {canManageSubscribers && (
        <div className="space-y-2">
          <p className="text-caption-md-medium text-tertiary">
            {t("wiki_notifications.subscribers_list_title", { count: subscribers.length })}
          </p>
          {subscribers.length === 0 ? (
            <p className="text-caption-sm-regular text-tertiary">{t("wiki_notifications.no_subscribers")}</p>
          ) : (
            <ul className="space-y-1.5">
              {subscribers.map((subscriber) => (
                <li
                  key={subscriber.id}
                  className="flex items-center justify-between gap-2 rounded-md border border-subtle bg-layer-1 px-2.5 py-1.5"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <Avatar
                      alt={subscriber.name}
                      fallback={subscriber.name?.[0]?.toUpperCase() ?? "?"}
                      src={subscriber.avatar_url ? getFileURL(subscriber.avatar_url) : undefined}
                      size="2xs"
                    />
                    <span className="truncate text-body-xs-regular text-primary">{subscriber.name}</span>
                  </div>
                  <IconButton
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={busyId !== null}
                    aria-label={t("wiki_notifications.remove_subscriber")}
                    icon={<Icon icon={DeleteOutline} />}
                    onClick={() => void handleRemoveSubscriber(subscriber.id)}
                  />
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
});
