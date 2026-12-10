/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import { useTranslation } from "@plane/i18n";
import { PageHead } from "@/components/core/page-title";
import { AdvancedSearchRoot } from "@/components/search/advanced-search-root";
import { useWorkspace } from "@/hooks/store/use-workspace";
import type { Route } from "./+types/page";

export const meta: Route.MetaFunction = () => [{ name: "referrer", content: "no-referrer" }];

function WorkspaceSearchPage({ params }: Route.ComponentProps) {
  const { workspaceSlug } = params;
  const { t } = useTranslation();
  const { currentWorkspace } = useWorkspace();

  const pageTitle = currentWorkspace?.name
    ? t("common.advanced_search.page_label", { workspace: currentWorkspace.name })
    : t("common.advanced_search.title");

  return (
    <>
      <PageHead title={pageTitle} />
      <AdvancedSearchRoot workspaceSlug={workspaceSlug} />
    </>
  );
}

export default observer(WorkspaceSearchPage);
