/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useEffect, useState } from "react";
import { observer } from "mobx-react";
import { Link } from "react-router";
import { CalendarOutline } from "@makeplane/propel/icons";
import { Badge } from "@makeplane/propel/components/badge";
import { Button } from "@makeplane/propel/components/button";
import { TextAreaField } from "@makeplane/propel/components/text-area-field";
import { SegmentedProgress } from "@plane/blocks/progress";
import { setToast } from "@plane/blocks/toast";
import { EUserPermissions, EUserPermissionsLevel } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import type { IProjectOverviewResponse } from "@plane/types";
import { calculateTimeAgo, renderFormattedDate } from "@plane/utils";
import { CoverImage } from "@/components/common/cover-image";
import { buildProgressSegmentsFromCounts, getMilestoneProgressSummary } from "@/components/milestones/milestones-utils";
import { useProject } from "@/hooks/store/use-project";
import { useUserPermissions } from "@/hooks/store/user";
import { ProjectService } from "@/services/project/project.service";

const projectService = new ProjectService();

export type ProjectOverviewViewProps = {
  workspaceSlug: string;
  projectId: string;
};

export const ProjectOverviewView = observer(function ProjectOverviewView(props: ProjectOverviewViewProps) {
  const { workspaceSlug, projectId } = props;
  const { t, currentLocale } = useTranslation();
  const { updateProject } = useProject();
  const { allowPermissions } = useUserPermissions();

  const [overview, setOverview] = useState<IProjectOverviewResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [hasError, setHasError] = useState(false);

  const [isEditingDescription, setIsEditingDescription] = useState(false);
  const [draftDescription, setDraftDescription] = useState("");
  const [isSavingDescription, setIsSavingDescription] = useState(false);

  const canEditProject = allowPermissions(
    [EUserPermissions.ADMIN],
    EUserPermissionsLevel.PROJECT,
    workspaceSlug,
    projectId
  );

  const loadOverview = useCallback(async () => {
    if (!workspaceSlug || !projectId) return;
    setIsLoading(true);
    setHasError(false);
    try {
      const response = await projectService.getProjectOverview(workspaceSlug, projectId, 10);
      setOverview(response);
      setDraftDescription(response.project.description ?? "");
    } catch {
      setHasError(true);
    } finally {
      setIsLoading(false);
    }
  }, [workspaceSlug, projectId]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const handleSaveDescription = async () => {
    if (!overview || !canEditProject || isSavingDescription) return;
    setIsSavingDescription(true);
    const trimmedDescription = draftDescription.trim();
    try {
      await updateProject(workspaceSlug, projectId, {
        description: trimmedDescription,
      });
      setOverview((prev) =>
        prev
          ? {
              ...prev,
              project: {
                ...prev.project,
                description: trimmedDescription,
              },
            }
          : prev
      );
      setIsEditingDescription(false);
      setToast({
        type: "success",
        title: t("common.success"),
        message: t("project_overview.description_updated"),
      });
    } catch {
      setToast({
        type: "error",
        title: t("common.error.label"),
        message: t("project_overview.description_update_failed"),
      });
    } finally {
      setIsSavingDescription(false);
    }
  };

  if (isLoading && !overview) {
    return (
      <div
        data-testid="project-overview-skeleton"
        className="mx-auto flex w-full max-w-5xl flex-col gap-5 px-page-x py-6"
        role="status"
      >
        <div className="h-44 animate-pulse rounded-lg border border-subtle bg-layer-1" aria-hidden="true" />
        <div className="h-32 animate-pulse rounded-lg border border-subtle bg-layer-1" aria-hidden="true" />
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="h-52 animate-pulse rounded-lg border border-subtle bg-layer-1" aria-hidden="true" />
          <div className="h-52 animate-pulse rounded-lg border border-subtle bg-layer-1" aria-hidden="true" />
        </div>
      </div>
    );
  }

  if (hasError || !overview) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-body-sm-medium text-secondary">{t("common.error.message")}</p>
        <Button
          size="md"
          variant="secondary"
          stretch="auto"
          label={t("common.retry")}
          onClick={() => void loadOverview()}
        />
      </div>
    );
  }

  const { project, progress, recent_updates, upcoming_issues } = overview;
  const summary = getMilestoneProgressSummary(progress);
  const progressSegments = buildProgressSegmentsFromCounts(progress, (stateGroup) =>
    t(`workspace_projects.state.${stateGroup}`)
  );
  const coverSrc = (project.cover_image_url || project.cover_image) ?? undefined;

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-page-x py-6">
      <div className="overflow-hidden rounded-xl border border-subtle bg-surface-1">
        <CoverImage src={coverSrc} alt={project.name} showDefaultWhenEmpty className="h-44 w-full object-cover" />
        <div className="flex flex-col gap-3 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              {project.identifier && <Badge variant="brand" size="sm" label={project.identifier} />}
              <h1 className="text-h4-semibold text-primary">{project.name}</h1>
            </div>
            {canEditProject && !isEditingDescription && (
              <Button
                variant="secondary"
                size="sm"
                stretch="auto"
                label={t("project_overview.edit_description")}
                onClick={() => {
                  setDraftDescription(project.description ?? "");
                  setIsEditingDescription(true);
                }}
              />
            )}
          </div>

          {isEditingDescription && canEditProject ? (
            <div className="space-y-3" data-testid="project-overview-description-editor">
              <TextAreaField
                id="project-overview-description"
                size="lg"
                aria-label={t("project_overview.description_label")}
                placeholder={t("project_overview.description_placeholder")}
                value={draftDescription}
                onChange={(e) => setDraftDescription(e.target.value)}
              />
              <div className="flex items-center justify-end gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  stretch="auto"
                  label={t("common.cancel")}
                  disabled={isSavingDescription}
                  onClick={() => setIsEditingDescription(false)}
                />
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  stretch="auto"
                  label={t("common.save")}
                  loading={isSavingDescription}
                  disabled={isSavingDescription}
                  onClick={() => void handleSaveDescription()}
                />
              </div>
            </div>
          ) : (
            <p className="text-body-sm-regular text-secondary" data-testid="project-overview-description">
              {project.description?.trim() ? project.description : t("project_overview.no_description")}
            </p>
          )}
        </div>
      </div>

      <section
        data-testid="project-overview-progress"
        className="flex flex-col gap-4 rounded-xl border border-subtle bg-surface-1 p-5"
      >
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-body-sm-semibold text-primary">{t("project_overview.progress_title")}</h2>
          <span className="text-body-xs-medium text-tertiary tabular-nums">
            {summary.completedIssues}/{summary.activeScope} ({summary.percentage}%)
          </span>
        </div>

        <SegmentedProgress size="lg" data={progressSegments} aria-label={t("project_overview.progress_title")} />

        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          {[
            { key: "total", label: t("common.total"), count: summary.totalIssues },
            { key: "completed", label: t("workspace_projects.state.completed"), count: progress.completed_issues },
            { key: "started", label: t("workspace_projects.state.started"), count: progress.started_issues },
            { key: "unstarted", label: t("workspace_projects.state.unstarted"), count: progress.unstarted_issues },
            { key: "backlog", label: t("workspace_projects.state.backlog"), count: progress.backlog_issues },
          ].map((stat) => (
            <div key={stat.key} className="rounded-md border border-subtle bg-layer-1 px-3 py-2">
              <div className="text-caption-sm-regular text-tertiary">{stat.label}</div>
              <div className="text-body-md-semibold text-primary tabular-nums">{stat.count}</div>
            </div>
          ))}
        </div>
      </section>

      <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
        <section
          data-testid="project-overview-recent-updates"
          className="flex flex-col gap-3 rounded-xl border border-subtle bg-surface-1 p-5"
        >
          <h2 className="text-body-sm-semibold text-primary">{t("project_overview.recent_updates_title")}</h2>
          {recent_updates.length === 0 ? (
            <p className="text-body-xs-regular text-tertiary">{t("project_overview.recent_updates_empty")}</p>
          ) : (
            <ul className="divide-y divide-subtle">
              {recent_updates.map((event) => (
                <li key={event.id} className="flex items-start justify-between gap-3 py-2.5">
                  <div className="min-w-0 space-y-0.5">
                    <Link
                      to={`/${workspaceSlug}/projects/${projectId}/issues/${event.issue_id}`}
                      className="line-clamp-1 text-body-xs-medium text-primary hover:underline"
                    >
                      {project.identifier}-{event.sequence_id} {event.issue_name}
                    </Link>
                    <p className="text-caption-sm-regular text-tertiary">
                      {event.actor?.display_name ?? t("common.unknown")} · {event.verb ?? event.field ?? "updated"}
                    </p>
                  </div>
                  <span className="shrink-0 text-caption-sm-regular whitespace-nowrap text-tertiary">
                    {calculateTimeAgo(event.created_at, currentLocale)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section
          data-testid="project-overview-upcoming"
          className="flex flex-col gap-3 rounded-xl border border-subtle bg-surface-1 p-5"
        >
          <h2 className="text-body-sm-semibold text-primary">{t("project_overview.upcoming_title")}</h2>
          {upcoming_issues.length === 0 ? (
            <p className="text-body-xs-regular text-tertiary">{t("project_overview.upcoming_empty")}</p>
          ) : (
            <ul className="divide-y divide-subtle">
              {upcoming_issues.map((issue) => (
                <li key={issue.id} className="flex items-center justify-between gap-3 py-2.5">
                  <div className="min-w-0 space-y-0.5">
                    <Link
                      to={`/${workspaceSlug}/projects/${projectId}/issues/${issue.id}`}
                      className="line-clamp-1 text-body-xs-medium text-primary hover:underline"
                    >
                      {project.identifier}-{issue.sequence_id} {issue.name}
                    </Link>
                    <div className="flex items-center gap-2 text-caption-sm-regular text-tertiary">
                      {issue.state_group && <span>{issue.state_group}</span>}
                      {issue.priority && <span>{issue.priority}</span>}
                    </div>
                  </div>
                  {issue.target_date && (
                    <span className="flex shrink-0 items-center gap-1 text-caption-sm-regular whitespace-nowrap text-tertiary">
                      <CalendarOutline className="size-3.5" />
                      {renderFormattedDate(issue.target_date) || issue.target_date}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
});
