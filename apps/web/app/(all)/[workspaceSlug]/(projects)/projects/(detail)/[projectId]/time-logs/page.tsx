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
import { ProjectTimeLogsView } from "@/components/time-logs/project-time-logs";
import { useProject } from "@/hooks/store/use-project";
import { useUserPermissions } from "@/hooks/store/user";
import { useAppRouter } from "@/hooks/use-app-router";
import type { Route } from "./+types/page";

function ProjectTimeLogsPage({ params }: Pick<Route.ComponentProps, "params">) {
  const { workspaceSlug, projectId } = params;
  const { t } = useTranslation();
  const router = useAppRouter();
  const { getPartialProjectById, currentProjectDetails } = useProject();
  const { allowPermissions } = useUserPermissions();

  const project = currentProjectDetails?.id === projectId ? currentProjectDetails : getPartialProjectById(projectId);
  const pageTitle = project?.name ? `${project.name} - ${t("project_time_logs.title")}` : undefined;
  const hasAdminPermission = allowPermissions(
    [EUserProjectRoles.ADMIN],
    EUserPermissionsLevel.PROJECT,
    workspaceSlug,
    projectId
  );

  if (!project) {
    return (
      <>
        <PageHead title={pageTitle} />
        <div className="mx-auto flex w-full max-w-screen-2xl flex-col gap-4 px-page-x py-6" role="status">
          <div className="h-56 animate-pulse rounded-lg border border-subtle bg-layer-1" aria-hidden="true" />
          <div className="h-64 animate-pulse rounded-lg border border-subtle bg-layer-1" aria-hidden="true" />
        </div>
      </>
    );
  }

  if (!project.is_time_tracking_enabled) {
    return (
      <>
        <PageHead title={pageTitle} />
        <div className="flex h-full w-full items-center justify-center">
          <DetailedEmptyState
            title={t("project_time_logs.disabled_title")}
            description={t("project_time_logs.disabled_description")}
            primaryButton={{
              text: t("project_time_logs.open_settings"),
              onClick: () => router.push(`/${workspaceSlug}/settings/projects/${projectId}/features/time-tracking`),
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
      <ProjectTimeLogsView workspaceSlug={workspaceSlug} projectId={projectId} />
    </>
  );
}

export default observer(ProjectTimeLogsPage);
