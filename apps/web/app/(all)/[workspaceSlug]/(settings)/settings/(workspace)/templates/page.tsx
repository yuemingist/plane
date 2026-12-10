/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import { EUserPermissions, EUserPermissionsLevel } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import { NotAuthorizedView } from "@/components/auth-screens/not-authorized-view";
import { PageHead } from "@/components/core/page-title";
import { SettingsContentWrapper } from "@/components/settings/content-wrapper";
import { SettingsHeading } from "@/components/settings/heading";
import { WorkspaceTemplatesSettings } from "@/components/settings/templates/workspace-templates-settings";
import { useUserPermissions } from "@/hooks/store/user";
import { useWorkspace } from "@/hooks/store/use-workspace";
import type { Route } from "./+types/page";
import { WorkspaceTemplatesSettingsHeader } from "./header";

function WorkspaceTemplatesSettingsPage({ params }: Route.ComponentProps) {
  const { workspaceSlug } = params;
  const { t } = useTranslation();
  const { currentWorkspace } = useWorkspace();
  const { workspaceUserInfo, allowPermissions } = useUserPermissions();

  const pageTitle = currentWorkspace?.name ? `${currentWorkspace.name} - ${t("templates.settings.title")}` : undefined;
  const canViewTemplates = allowPermissions(
    [EUserPermissions.ADMIN, EUserPermissions.MEMBER],
    EUserPermissionsLevel.WORKSPACE,
    workspaceSlug
  );

  if (workspaceUserInfo && !canViewTemplates) {
    return <NotAuthorizedView section="settings" className="h-auto" />;
  }

  return (
    <SettingsContentWrapper header={<WorkspaceTemplatesSettingsHeader />}>
      <PageHead title={pageTitle} />
      <div className="flex flex-col gap-6">
        <SettingsHeading title={t("templates.settings.title")} description={t("templates.settings.description")} />
        <WorkspaceTemplatesSettings workspaceSlug={workspaceSlug} />
      </div>
    </SettingsContentWrapper>
  );
}

export default observer(WorkspaceTemplatesSettingsPage);
