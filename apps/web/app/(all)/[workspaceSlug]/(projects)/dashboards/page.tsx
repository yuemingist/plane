/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import { DashboardsOutline } from "@makeplane/propel/icons";
import { Breadcrumbs } from "@plane/blocks/breadcrumb";
import { Header } from "@plane/blocks/layout";
import { EUserPermissions, EUserPermissionsLevel } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import { BreadcrumbLink } from "@/components/common/breadcrumb-link";
import { AppHeader } from "@/components/core/app-header";
import { ContentWrapper } from "@/components/core/content-wrapper";
import { PageHead } from "@/components/core/page-title";
import { DashboardsListView } from "@/components/dashboards/dashboards-list-view";
import { useUserPermissions } from "@/hooks/store/user";
import type { Route } from "./+types/page";

function DashboardsPage({ params: { workspaceSlug } }: Pick<Route.ComponentProps, "params">) {
  const { t } = useTranslation();
  const { allowPermissions } = useUserPermissions();
  const canView = allowPermissions(
    [EUserPermissions.ADMIN, EUserPermissions.MEMBER],
    EUserPermissionsLevel.WORKSPACE,
    workspaceSlug
  );
  const title = t("custom_dashboards.title");

  return (
    <>
      <PageHead title={title} />
      <AppHeader
        header={
          <Header>
            <Header.LeftItem>
              <Breadcrumbs>
                <Breadcrumbs.Item
                  component={
                    <BreadcrumbLink label={title} icon={<DashboardsOutline className="size-4 text-tertiary" />} />
                  }
                />
              </Breadcrumbs>
            </Header.LeftItem>
          </Header>
        }
      />
      <ContentWrapper>
        {canView ? (
          <DashboardsListView workspaceSlug={workspaceSlug} />
        ) : (
          <p className="px-page-x py-6 text-body-sm-regular text-tertiary">
            {t("workspace_projects.error.permission")}
          </p>
        )}
      </ContentWrapper>
    </>
  );
}

export default observer(DashboardsPage);
