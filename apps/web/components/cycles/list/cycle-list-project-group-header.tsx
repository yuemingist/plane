/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import React from "react";
import { observer } from "mobx-react";
import { Logo } from "@plane/blocks/emoji-icon-picker";
import { ChevronRightOutline } from "@makeplane/propel/icons";
// icons
import { Row } from "@plane/blocks/layout";
// helpers
import type { IProjectDetails } from "@plane/types";
import { cn } from "@plane/utils";
import { useProject } from "@/hooks/store/use-project";

type Props = {
  projectId: string;
  projectDetail?: IProjectDetails;
  count?: number;
  showCount?: boolean;
  isExpanded?: boolean;
};

export const CycleListProjectGroupHeader = observer(function CycleListProjectGroupHeader(props: Props) {
  const { projectId, projectDetail, count, showCount = false, isExpanded = false } = props;
  // store hooks
  const { getProjectById } = useProject();
  // derived values
  const project = getProjectById(projectId) ?? projectDetail;

  if (!project) return null;
  const projectName = project.name ?? project.identifier ?? project.id;

  return (
    <Row className="flex flex-shrink-0 items-center gap-2 py-2.5">
      <ChevronRightOutline
        className={cn("h-4 w-4 text-tertiary duration-300", {
          "rotate-90": isExpanded,
        })}
      />
      <div className="flex size-4 flex-shrink-0 items-center justify-center overflow-hidden">
        <Logo logo={project.logo_props ?? undefined} size={16} />
      </div>
      <div className="relative flex w-full flex-row items-center gap-1 overflow-hidden">
        <div className="line-clamp-1 inline-block truncate font-medium text-primary">{projectName}</div>
        {showCount && <div className="pl-2 text-body-xs-medium text-tertiary">{`${count ?? "0"}`}</div>}
      </div>
    </Row>
  );
});
