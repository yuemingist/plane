/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import { PageHead } from "@/components/core/page-title";
import { ProjectTimeLogsView } from "@/components/time-logs/project-time-logs";
import { useProject } from "@/hooks/store/use-project";
import { useTranslation } from "@plane/i18n";
import type { Route } from "./+types/page";

function ProjectTimeLogsPage({ params }: Pick<Route.ComponentProps, "params">) {
  const { workspaceSlug, projectId } = params;
  const { t } = useTranslation();
  const { getPartialProjectById, currentProjectDetails } = useProject();

  const project = currentProjectDetails?.id === projectId ? currentProjectDetails : getPartialProjectById(projectId);
  const pageTitle = project?.name ? `${project.name} - ${t("project_time_logs.title")}` : undefined;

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

  return (
    <>
      <PageHead title={pageTitle} />
      <ProjectTimeLogsView workspaceSlug={workspaceSlug} projectId={projectId} />
    </>
  );
}

export default observer(ProjectTimeLogsPage);
