/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { observer } from "mobx-react";
import { useParams } from "react-router";
import { MilestoneOutline } from "@makeplane/propel/icons";
import { Button } from "@makeplane/propel/components/button";
import { Breadcrumbs } from "@plane/blocks/breadcrumb";
import { Header } from "@plane/blocks/layout";
import { EUserPermissions, EUserPermissionsLevel } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import { CommonProjectBreadcrumbs } from "@/components/breadcrumbs/common";
import { useProjectCrumbProps } from "@/components/breadcrumbs/use-project-crumb-props";
import { BreadcrumbLink } from "@/components/common/breadcrumb-link";
import { MilestoneModal } from "@/components/milestones/milestone-modal";
import { useProject } from "@/hooks/store/use-project";
import { useUserPermissions } from "@/hooks/store/user";

export const ProjectMilestonesHeader = observer(function ProjectMilestonesHeader() {
  const { workspaceSlug = "", projectId = "" } = useParams();
  const projectCrumb = useProjectCrumbProps(workspaceSlug.toString(), projectId.toString());
  const { loader } = useProject();
  const { allowPermissions } = useUserPermissions();
  const { t } = useTranslation();
  const [createOpen, setCreateOpen] = useState(false);

  const isEditingAllowed = allowPermissions(
    [EUserPermissions.ADMIN, EUserPermissions.MEMBER],
    EUserPermissionsLevel.PROJECT,
    workspaceSlug,
    projectId
  );

  return (
    <>
      <MilestoneModal
        isOpen={createOpen}
        onClose={() => setCreateOpen(false)}
        workspaceSlug={workspaceSlug}
        projectId={projectId}
      />
      <Header>
        <Header.LeftItem>
          <Breadcrumbs isLoading={loader === "init-loader"}>
            <CommonProjectBreadcrumbs workspaceSlug={workspaceSlug} projectId={projectId} {...projectCrumb} />
            <Breadcrumbs.Item
              component={
                <BreadcrumbLink
                  label={t("sidebar.milestones")}
                  href={`/${workspaceSlug}/projects/${projectId}/milestones`}
                  icon={<MilestoneOutline className="h-4 w-4 text-tertiary" />}
                  isLast
                />
              }
              isLast
            />
          </Breadcrumbs>
        </Header.LeftItem>
        {isEditingAllowed && (
          <Header.RightItem>
            <Button
              variant="primary"
              size="md"
              stretch="auto"
              label={t("project_milestones.create")}
              onClick={() => setCreateOpen(true)}
            />
          </Header.RightItem>
        )}
      </Header>
    </>
  );
});
