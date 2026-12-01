/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { Collapsible } from "@base-ui/react/collapsible";
import { observer } from "mobx-react";
// plane imports
import { Button } from "@makeplane/propel/components/button";
import { EmptyStateDetailed } from "@plane/blocks/empty-state";
import { ContentWrapper, ERowVariant } from "@plane/blocks/layout";
import { SegmentedProgress } from "@plane/blocks/progress";
import { useTranslation } from "@plane/i18n";
// components
import { ListLayout } from "@/components/core/list";
import { CyclePeekOverview } from "@/components/cycles/cycle-peek-overview";
import { CycleListProjectGroupHeader } from "@/components/cycles/list/cycle-list-project-group-header";
import { CyclesListItem } from "@/components/cycles/list/cycles-list-item";
import { CycleModuleListLayoutLoader } from "@/components/ui/loader/cycle-module-list-loader";
// hooks
import { useCycle } from "@/hooks/store/use-cycle";
// local imports
import {
  buildActiveCycleProgressSegments,
  getActiveCycleProgressSummary,
  groupActiveCyclesByProject,
} from "./active-cycles-utils";

export type WorkspaceActiveCyclesViewProps = {
  workspaceSlug: string;
};

export const WorkspaceActiveCyclesView = observer(function WorkspaceActiveCyclesView(
  props: WorkspaceActiveCyclesViewProps
) {
  const { workspaceSlug } = props;
  const { t } = useTranslation();
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({});
  const {
    fetchWorkspaceActiveCycles,
    getWorkspaceActiveCycleIds,
    getWorkspaceActiveCycles,
    workspaceActiveCyclesLoader,
    workspaceActiveCyclesError,
  } = useCycle();

  useEffect(() => {
    if (!workspaceSlug) return;
    void fetchWorkspaceActiveCycles(workspaceSlug).catch(() => {});
  }, [workspaceSlug, fetchWorkspaceActiveCycles]);

  const activeCycleIds = getWorkspaceActiveCycleIds(workspaceSlug);
  const activeCycles = getWorkspaceActiveCycles(workspaceSlug);

  if (workspaceActiveCyclesLoader && activeCycleIds === null) {
    return (
      <div data-testid="workspace-active-cycles-skeleton" className="h-full w-full">
        <CycleModuleListLayoutLoader />
      </div>
    );
  }

  if (workspaceActiveCyclesError && activeCycles.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-body-sm-medium text-secondary">{t("common.error.message")}</p>
        <Button
          size="md"
          variant="secondary"
          stretch="auto"
          label={t("common.retry")}
          onClick={() => {
            void fetchWorkspaceActiveCycles(workspaceSlug).catch(() => {});
          }}
        />
      </div>
    );
  }

  if (activeCycleIds !== null && activeCycles.length === 0) {
    return (
      <div className="h-full place-items-center" data-testid="workspace-active-cycles-empty">
        <EmptyStateDetailed
          assetKey="cycle"
          title={t("workspace_empty_state.active_cycles.title")}
          description={t("workspace_empty_state.active_cycles.description")}
        />
      </div>
    );
  }

  const projectGroups = groupActiveCyclesByProject(activeCycles);

  if (projectGroups.length === 0) {
    return (
      <div data-testid="workspace-active-cycles-skeleton" className="h-full w-full">
        <CycleModuleListLayoutLoader />
      </div>
    );
  }

  return (
    <ContentWrapper variant={ERowVariant.HUGGING} className="flex-row">
      <ListLayout>
        {projectGroups.map((group) => {
          const isExpanded = expandedProjects[group.projectId] ?? true;

          return (
            <Collapsible.Root
              key={group.projectId}
              open={isExpanded}
              onOpenChange={(open) =>
                setExpandedProjects((prev) => ({
                  ...prev,
                  [group.projectId]: open,
                }))
              }
              className="flex flex-shrink-0 flex-col"
            >
              <Collapsible.Trigger className="sticky top-0 z-[2] w-full flex-shrink-0 cursor-pointer border-b border-subtle bg-layer-1">
                <CycleListProjectGroupHeader
                  projectId={group.projectId}
                  projectDetail={group.projectDetail}
                  count={group.cycles.length}
                  showCount
                  isExpanded={isExpanded}
                />
              </Collapsible.Trigger>
              <Collapsible.Panel>
                {group.cycles.map((cycle) => {
                  const summary = getActiveCycleProgressSummary(cycle);
                  const progressSegments = buildActiveCycleProgressSegments(cycle, (stateGroup) =>
                    t(`workspace_projects.state.${stateGroup}`)
                  );

                  return (
                    <div
                      key={cycle.id}
                      data-testid={`active-cycle-card-${cycle.id}`}
                      className="border-b border-subtle"
                    >
                      <CyclesListItem
                        cycleId={cycle.id}
                        workspaceSlug={workspaceSlug}
                        projectId={group.projectId}
                        className="border-b-0"
                      />
                      <div className="flex items-center gap-3 px-5 pb-3 pl-11">
                        <SegmentedProgress
                          size="sm"
                          data={progressSegments}
                          aria-label={`${cycle.name} ${t("project_cycles.active_cycle.progress")}`}
                          className="max-w-xs flex-1"
                        />
                        <span className="text-caption-sm-medium whitespace-nowrap text-tertiary tabular-nums">
                          {summary.completedIssues}/{summary.activeScope} ({summary.percentage}%)
                        </span>
                      </div>
                    </div>
                  );
                })}
              </Collapsible.Panel>
            </Collapsible.Root>
          );
        })}
      </ListLayout>
      <CyclePeekOverview workspaceSlug={workspaceSlug} />
    </ContentWrapper>
  );
});
