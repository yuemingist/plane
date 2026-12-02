/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import { EUserPermissions } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import { NotAuthorizedView } from "@/components/auth-screens/not-authorized-view";
import { PageHead } from "@/components/core/page-title";
import { SettingsContentWrapper } from "@/components/settings/content-wrapper";
import { SettingsHeading } from "@/components/settings/heading";
import { RecurringWorkItemsSettings } from "@/components/settings/projects/recurring-work-items/recurring-work-items-settings";
import { useProject } from "@/hooks/store/use-project";
import { useUserPermissions } from "@/hooks/store/user";
import type { Route } from "./+types/page";
import { RecurringWorkItemsProjectSettingsHeader } from "./header";

function ProjectRecurringWorkItemsSettingsPage({ params }: Route.ComponentProps) {
  const { workspaceSlug, projectId } = params;
  const { t } = useTranslation();
  const { currentProjectDetails } = useProject();
  const { workspaceUserInfo, allowDirectProjectPermissions } = useUserPermissions();

  const pageTitle = currentProjectDetails?.name
    ? `${currentProjectDetails.name} - ${t("project_settings.recurring_work_items.label")}`
    : t("project_settings.recurring_work_items.label");

  const canManageRecurringWorkItems = allowDirectProjectPermissions(
    [EUserPermissions.ADMIN, EUserPermissions.MEMBER],
    workspaceSlug,
    projectId
  );

  if (workspaceUserInfo && !canManageRecurringWorkItems) {
    return <NotAuthorizedView section="settings" isProjectView className="h-auto" />;
  }

  return (
    <SettingsContentWrapper header={<RecurringWorkItemsProjectSettingsHeader />}>
      <PageHead title={pageTitle} />
      <div className="flex flex-col gap-6">
        <SettingsHeading
          title={t("project_settings.recurring_work_items.heading")}
          description={t("project_settings.recurring_work_items.description")}
        />
        <RecurringWorkItemsSettings workspaceSlug={workspaceSlug} projectId={projectId} />
      </div>
    </SettingsContentWrapper>
  );
}

export default observer(ProjectRecurringWorkItemsSettingsPage);
