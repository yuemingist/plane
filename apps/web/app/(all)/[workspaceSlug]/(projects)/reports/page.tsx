/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import { AnalyticsOutline } from "@makeplane/propel/icons";
import { Breadcrumbs } from "@plane/blocks/breadcrumb";
import { Header } from "@plane/blocks/layout";
import { useTranslation } from "@plane/i18n";
import { BreadcrumbLink } from "@/components/common/breadcrumb-link";
import { AppHeader } from "@/components/core/app-header";
import { ContentWrapper } from "@/components/core/content-wrapper";
import { PageHead } from "@/components/core/page-title";
import { ReportDashboard } from "@/components/reports/report-dashboard";
import { useProject } from "@/hooks/store/use-project";
import type { Route } from "./+types/page";

function ReportsPage({ params: { workspaceSlug } }: Pick<Route.ComponentProps, "params">) {
  const { t } = useTranslation();
  const { workspaceProjectIds, getPartialProjectById } = useProject();
  const projects = (workspaceProjectIds ?? [])
    .map((id) => getPartialProjectById(id))
    .filter((project) => project !== undefined);
  const title = t("workspace_reports.title");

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
                    <BreadcrumbLink label={title} icon={<AnalyticsOutline className="size-4 text-tertiary" />} />
                  }
                />
              </Breadcrumbs>
            </Header.LeftItem>
          </Header>
        }
      />
      <ContentWrapper>
        <ReportDashboard key={workspaceSlug} workspaceSlug={workspaceSlug} projects={projects} />
      </ContentWrapper>
    </>
  );
}

export default observer(ReportsPage);
