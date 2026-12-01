/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import { EUserPermissionsLevel } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import { EUserProjectRoles } from "@plane/types";
import { PageHead } from "@/components/core/page-title";
import { DetailedEmptyState } from "@/components/empty-state/detailed-empty-state-root";
import { ProjectWikiView } from "@/components/wiki/project-wiki-view";
import { useProject } from "@/hooks/store/use-project";
import { useUserPermissions } from "@/hooks/store/user";
import { useAppRouter } from "@/hooks/use-app-router";
import type { Route } from "./+types/page";

function ProjectWikiPage({ params }: Pick<Route.ComponentProps, "params">) {
  const { workspaceSlug, projectId } = params;
  const { t } = useTranslation();
  const router = useAppRouter();
  const { getPartialProjectById, currentProjectDetails } = useProject();
  const { allowPermissions } = useUserPermissions();

  const project = currentProjectDetails?.id === projectId ? currentProjectDetails : getPartialProjectById(projectId);
  const pageTitle = project?.name ? `${project.name} - ${t("wiki.project_tree.title")}` : undefined;
  const hasAdminPermission = allowPermissions(
    [EUserProjectRoles.ADMIN],
    EUserPermissionsLevel.PROJECT,
    workspaceSlug,
    projectId
  );

  if (project?.page_view === false) {
    return (
      <>
        <PageHead title={pageTitle} />
        <div className="flex h-full w-full items-center justify-center">
          <DetailedEmptyState
            title={t("disabled_project.empty_state.page.title")}
            description={t("disabled_project.empty_state.page.description")}
            primaryButton={{
              text: t("disabled_project.empty_state.page.primary_button.text"),
              onClick: () => router.push(`/${workspaceSlug}/settings/projects/${projectId}/features`),
              disabled: !hasAdminPermission,
            }}
          />
        </div>
      </>
    );
  }

  return (
    <>
      <PageHead title={pageTitle} />
      <ProjectWikiView workspaceSlug={workspaceSlug} projectId={projectId} />
    </>
  );
}

export default observer(ProjectWikiPage);
