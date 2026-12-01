/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import { useParams } from "react-router";
import { useTranslation } from "@plane/i18n";
import { PageHead } from "@/components/core/page-title";
import { ProjectOverviewView } from "@/components/project/overview/project-overview-view";
import { useProject } from "@/hooks/store/use-project";

function ProjectOverviewPage() {
  const { workspaceSlug = "", projectId = "" } = useParams();
  const { t } = useTranslation();
  const { getPartialProjectById, currentProjectDetails } = useProject();

  const project = currentProjectDetails?.id === projectId ? currentProjectDetails : getPartialProjectById(projectId);
  const pageTitle = project?.name ? `${project.name} - ${t("project_overview.title")}` : undefined;

  return (
    <>
      <PageHead title={pageTitle} />
      <ProjectOverviewView workspaceSlug={workspaceSlug} projectId={projectId} />
    </>
  );
}

export default observer(ProjectOverviewPage);
