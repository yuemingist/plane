/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { observer } from "mobx-react";
import { useParams } from "next/navigation";
import useSWR, { useSWRConfig } from "swr";
import { InboxOutline, TickOutline } from "@makeplane/propel/icons";
import { Button } from "@makeplane/propel/components/button";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TPageSubscriptionResponse } from "@plane/types";
import { extractWikiApiError, workspaceWikiService } from "@/services/wiki/workspace-wiki.service";
import type { TPageInstance } from "@/store/pages/base-page";

type Props = {
  page: TPageInstance;
};

export const PageSubscriptionControl = observer(function PageSubscriptionControl({ page }: Props) {
  const { workspaceSlug } = useParams();
  const slug = workspaceSlug?.toString() ?? "";
  const { t } = useTranslation();
  const { mutate } = useSWRConfig();
  const [busy, setBusy] = useState(false);

  const canRead = page.capabilities?.can_read ?? page.canCurrentUserAccessPage;
  const canSubscribe = page.capabilities?.can_subscribe ?? Boolean(canRead && !page.archived_at);
  const pageId = page.id;

  const swrKey = slug && pageId && canRead ? ["PAGE_SUBSCRIPTION", slug, pageId] : null;
  const { data } = useSWR<TPageSubscriptionResponse>(swrKey, () =>
    workspaceWikiService.getPageSubscription(slug, pageId!)
  );

  const isSubscribed = Boolean(data?.subscribed);
  const isArchived = Boolean(page.archived_at);

  // Archived pages may still be unsubscribed from, but cannot opt into new subscriptions
  const isButtonVisible = Boolean(slug && pageId && canRead && (isSubscribed || (canSubscribe && !isArchived)));
  if (!isButtonVisible) return null;

  const handleToggle = async () => {
    if (!slug || !pageId || busy) return;
    if (!isSubscribed && isArchived) return;
    setBusy(true);
    try {
      const next = isSubscribed
        ? await workspaceWikiService.unsubscribeFromPage(slug, pageId)
        : await workspaceWikiService.subscribeToPage(slug, pageId);
      await mutate(["PAGE_SUBSCRIPTION", slug, pageId], next ?? { subscribed: !isSubscribed }, false);
      await mutate(
        (key) => Array.isArray(key) && key[0] === "PAGE_SUBSCRIBERS" && key[1] === slug && key[2] === pageId
      );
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
      setBusy(false);
    }
  };

  return (
    <Button
      type="button"
      variant={isSubscribed ? "primary" : "secondary"}
      size="sm"
      stretch="auto"
      disabled={busy}
      icon={isSubscribed ? <TickOutline className="size-3.5" /> : <InboxOutline className="size-3.5" />}
      label={t(isSubscribed ? "wiki_notifications.subscribed_button" : "wiki_notifications.subscribe_button")}
      onClick={() => void handleToggle()}
    />
  );
});
