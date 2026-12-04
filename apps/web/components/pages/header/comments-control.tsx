/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import { useRouter, useSearchParams } from "next/navigation";
import { ChatOutline } from "@makeplane/propel/icons";
import { Icon } from "@makeplane/propel/components/icon";
import { IconButton } from "@makeplane/propel/components/icon-button";
import { Tooltip } from "@makeplane/propel/components/tooltip";
import { useTranslation } from "@plane/i18n";
import { useQueryParams } from "@/hooks/use-query-params";
import { PAGE_NAVIGATION_PANE_TABS_QUERY_PARAM, PAGE_NAVIGATION_PANE_VERSION_QUERY_PARAM } from "../navigation-pane";

export const PageCommentsControl = observer(function PageCommentsControl() {
  const { t } = useTranslation();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { updateQueryParams } = useQueryParams();

  const isCommentsOpen = searchParams.get(PAGE_NAVIGATION_PANE_TABS_QUERY_PARAM) === "comments";

  const toggleComments = () => {
    const nextRoute = isCommentsOpen
      ? updateQueryParams({
          paramsToRemove: [PAGE_NAVIGATION_PANE_TABS_QUERY_PARAM, PAGE_NAVIGATION_PANE_VERSION_QUERY_PARAM],
        })
      : updateQueryParams({
          paramsToAdd: { [PAGE_NAVIGATION_PANE_TABS_QUERY_PARAM]: "comments" },
          paramsToRemove: [PAGE_NAVIGATION_PANE_VERSION_QUERY_PARAM],
        });
    router.push(nextRoute);
  };

  return (
    <Tooltip label={t("page_navigation_pane.tabs.comments.label")} side="bottom">
      <IconButton
        type="button"
        variant={isCommentsOpen ? "secondary" : "ghost"}
        size="md"
        aria-label={t("page_navigation_pane.tabs.comments.label")}
        aria-pressed={isCommentsOpen}
        icon={<Icon icon={ChatOutline} />}
        onClick={toggleComments}
      />
    </Tooltip>
  );
});
