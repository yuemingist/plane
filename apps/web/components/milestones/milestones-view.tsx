/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { observer } from "mobx-react";
import {
  CalendarOutline,
  DeleteOutline,
  EditOutline,
  MilestoneDone,
  MilestoneInProgress,
  MilestoneNotStarted,
} from "@makeplane/propel/icons";
import { Badge } from "@makeplane/propel/components/badge";
import { IconButton } from "@makeplane/propel/components/icon-button";
import { EmptyStateDetailed } from "@plane/blocks/empty-state";
import { SegmentedProgress } from "@plane/blocks/progress";
import { EUserPermissions, EUserPermissionsLevel } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import type { IMilestone, TMilestoneStatus } from "@plane/types";
import { CycleModuleListLayoutLoader } from "@/components/ui/loader/cycle-module-list-loader";
import { useMilestone } from "@/hooks/store/use-milestone";
import { useUserPermissions } from "@/hooks/store/user";
import { DeleteMilestoneModal } from "./delete-milestone-modal";
import { MilestoneModal } from "./milestone-modal";
import {
  MILESTONE_STATUS_ORDER,
  buildProgressSegmentsFromCounts,
  getMilestoneProgressSummary,
  groupMilestonesByStatus,
} from "./milestones-utils";

export type MilestonesViewProps = {
  workspaceSlug: string;
  projectId: string;
  createModalOpen?: boolean;
  onCreateModalClose?: () => void;
  onOpenCreateModal?: () => void;
};

const renderStatusIcon = (status: TMilestoneStatus) => {
  switch (status) {
    case "active":
      return <MilestoneInProgress className="size-4 shrink-0" />;
    case "completed":
      return <MilestoneDone className="size-4 shrink-0" />;
    case "planned":
    default:
      return <MilestoneNotStarted className="size-4 shrink-0" />;
  }
};

export const MilestonesView = observer(function MilestonesView(props: MilestonesViewProps) {
  const { workspaceSlug, projectId, createModalOpen = false, onCreateModalClose, onOpenCreateModal } = props;
  const { t } = useTranslation();
  const { allowPermissions } = useUserPermissions();
  const { fetchMilestones, getProjectMilestones, loader } = useMilestone();

  const [editingMilestone, setEditingMilestone] = useState<IMilestone | null>(null);
  const [deletingMilestone, setDeletingMilestone] = useState<IMilestone | null>(null);
  const [internalCreateOpen, setInternalCreateOpen] = useState(false);

  const isEditingAllowed = allowPermissions(
    [EUserPermissions.ADMIN, EUserPermissions.MEMBER],
    EUserPermissionsLevel.PROJECT,
    workspaceSlug,
    projectId
  );

  useEffect(() => {
    if (!workspaceSlug || !projectId) return;
    void fetchMilestones(workspaceSlug, projectId).catch(() => {});
  }, [workspaceSlug, projectId, fetchMilestones]);

  const milestones = getProjectMilestones(projectId);
  const isCreateOrEditOpen = createModalOpen || internalCreateOpen || Boolean(editingMilestone);

  const handleCloseModal = () => {
    setEditingMilestone(null);
    setInternalCreateOpen(false);
    onCreateModalClose?.();
  };

  if (loader && milestones === null) {
    return (
      <div data-testid="milestones-loading-skeleton" className="h-full w-full">
        <CycleModuleListLayoutLoader />
      </div>
    );
  }

  if (milestones !== null && milestones.length === 0) {
    return (
      <>
        <MilestoneModal
          isOpen={isCreateOrEditOpen}
          onClose={handleCloseModal}
          workspaceSlug={workspaceSlug}
          projectId={projectId}
          milestone={editingMilestone}
        />
        <div className="h-full place-items-center" data-testid="milestones-empty-state">
          <EmptyStateDetailed
            assetKey="cycle"
            title={t("project_milestones.empty_title")}
            description={t("project_milestones.empty_description")}
            actions={
              isEditingAllowed
                ? [
                    {
                      label: t("project_milestones.create"),
                      onClick: () => {
                        if (onOpenCreateModal) onOpenCreateModal();
                        else setInternalCreateOpen(true);
                      },
                      variant: "primary",
                    },
                  ]
                : undefined
            }
          />
        </div>
      </>
    );
  }

  const grouped = groupMilestonesByStatus(milestones ?? []);

  return (
    <>
      <MilestoneModal
        isOpen={isCreateOrEditOpen}
        onClose={handleCloseModal}
        workspaceSlug={workspaceSlug}
        projectId={projectId}
        milestone={editingMilestone}
      />
      <DeleteMilestoneModal
        isOpen={Boolean(deletingMilestone)}
        onClose={() => setDeletingMilestone(null)}
        workspaceSlug={workspaceSlug}
        projectId={projectId}
        milestone={deletingMilestone}
      />

      <div className="flex flex-col gap-6 p-page-x py-5">
        {MILESTONE_STATUS_ORDER.map((statusKey) => {
          const items = grouped[statusKey];
          return (
            <section key={statusKey} data-testid={`milestone-group-${statusKey}`} className="flex flex-col gap-2.5">
              <div className="flex items-center justify-between border-b border-subtle pb-2">
                <div className="flex items-center gap-2">
                  {renderStatusIcon(statusKey)}
                  <h2 className="text-body-sm-semibold text-primary">{t(`project_milestones.status.${statusKey}`)}</h2>
                  <Badge variant="neutral" size="xs" label={String(items.length)} />
                </div>
              </div>

              {items.length === 0 ? (
                <p className="py-2 text-caption-sm-regular text-tertiary">{t("common.no_items_in_this_group")}</p>
              ) : (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {items.map((item) => {
                    const summary = getMilestoneProgressSummary(item.progress);
                    const segments = buildProgressSegmentsFromCounts(item.progress, (stateGroup) =>
                      t(`workspace_projects.state.${stateGroup}`)
                    );
                    const dateRangeLabel =
                      item.start_date || item.target_date
                        ? `${item.start_date ?? "—"} → ${item.target_date ?? "—"}`
                        : null;

                    return (
                      <div
                        key={item.id}
                        data-testid={`milestone-card-${item.id}`}
                        className="flex flex-col justify-between gap-3 rounded-lg border border-subtle bg-surface-1 p-4"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 space-y-1">
                            <div className="flex items-center gap-2">
                              {renderStatusIcon(item.status)}
                              <h3 className="truncate text-body-sm-semibold text-primary">{item.name}</h3>
                            </div>
                            {item.description && (
                              <p className="line-clamp-2 text-body-xs-regular text-tertiary">{item.description}</p>
                            )}
                          </div>

                          {isEditingAllowed && (
                            <div className="flex shrink-0 items-center gap-1">
                              <IconButton
                                variant="ghost"
                                size="xs"
                                aria-label={`${t("project_milestones.edit")} ${item.name}`}
                                icon={<EditOutline className="size-3.5" />}
                                onClick={() => setEditingMilestone(item)}
                              />
                              <IconButton
                                variant="ghost"
                                size="xs"
                                aria-label={`${t("project_milestones.delete")} ${item.name}`}
                                icon={<DeleteOutline className="size-3.5 text-danger-primary" />}
                                onClick={() => setDeletingMilestone(item)}
                              />
                            </div>
                          )}
                        </div>

                        <div className="flex flex-col gap-2">
                          <div className="flex items-center justify-between gap-2 text-caption-sm-regular text-tertiary">
                            <div className="flex items-center gap-1.5">
                              {dateRangeLabel && (
                                <>
                                  <CalendarOutline className="size-3.5" />
                                  <span>{dateRangeLabel}</span>
                                </>
                              )}
                            </div>
                            <span className="tabular-nums">
                              {t("project_milestones.linked_count", { count: summary.totalIssues })}
                            </span>
                          </div>

                          <div className="flex items-center gap-2.5">
                            <SegmentedProgress
                              size="sm"
                              data={segments}
                              aria-label={`${item.name} ${t("project_milestones.status.label")}`}
                              className="flex-1"
                            />
                            <span className="text-caption-sm-medium text-tertiary tabular-nums">
                              {summary.completedIssues}/{summary.activeScope} ({summary.percentage}%)
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          );
        })}
      </div>
    </>
  );
});
