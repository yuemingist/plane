/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import { useProject } from "@/hooks/store/use-project";
import { TimeLogsExplorer } from "./time-logs-explorer";

type Props = {
  workspaceSlug: string;
  projectId: string;
};

export const ProjectTimeLogsView = observer(function ProjectTimeLogsView({ workspaceSlug, projectId }: Props) {
  const { getPartialProjectById, currentProjectDetails } = useProject();
  const project = currentProjectDetails?.id === projectId ? currentProjectDetails : getPartialProjectById(projectId);
  const isTimeTrackingEnabled = Boolean(project?.is_time_tracking_enabled);

  return (
    <div className="mx-auto flex w-full max-w-screen-2xl flex-col gap-5 px-page-x py-6 text-primary">
      <TimeLogsExplorer
        workspaceSlug={workspaceSlug}
        projectId={projectId}
        isTimeTrackingEnabled={isTimeTrackingEnabled}
      />
    </div>
  );
});
