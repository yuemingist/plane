/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useMemo, useState } from "react";
import { intersection, uniq } from "lodash-es";
import { observer } from "mobx-react";
import { Controller, useForm, useWatch } from "react-hook-form";
import useSWR from "swr";
import { InfoOutline } from "@makeplane/propel/icons";
import { EUserPermissions, EUserPermissionsLevel, EXPORTERS_LIST, WORK_ITEM_EXPORT_FILTERS } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import { Button } from "@makeplane/propel/components/button";
import {
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogHeading,
  DialogMain,
  DialogTitle,
} from "@makeplane/propel/components/dialog";
import { Select, SelectContent, SelectItem, SelectList, SelectTrigger } from "@makeplane/propel/components/select";
import { Tooltip } from "@makeplane/propel/components/tooltip";
import { setToast } from "@plane/blocks/toast";
import { EIssuesStoreType } from "@plane/types";
import type { IIssueFilters, TWorkItemFilterExpression } from "@plane/types";
import { WorkspaceLevelWorkItemFiltersHOC } from "@/components/work-item-filters/filters-hoc/workspace-level";
import { WorkItemFiltersRow } from "@/components/work-item-filters/filters-row";
// components
import { ProjectSelect } from "@/components/dropdowns/project/project-select";
// hooks
import { useCycle } from "@/hooks/store/use-cycle";
import { useLabel } from "@/hooks/store/use-label";
import { useModule } from "@/hooks/store/use-module";
import { useProject } from "@/hooks/store/use-project";
import { useProjectState } from "@/hooks/store/use-project-state";
import { useUser, useUserPermissions } from "@/hooks/store/user";
import { ProjectExportService } from "@/services/project/project-export.service";
import { formatExportProviderLabel } from "./export-utils";

type Props = {
  isOpen: boolean;
  onClose: () => void;
  workspaceSlug: string;
  provider: string | null;
  mutateServices: () => void;
};

type FormData = {
  provider: (typeof EXPORTERS_LIST)[number];
  project: string[];
  multiple: boolean;
  filters: TWorkItemFilterExpression;
};

const initialWorkItemFilters: IIssueFilters = {
  richFilters: {},
  displayFilters: {},
  displayProperties: {},
  kanbanFilters: {
    group_by: [],
    sub_group_by: [],
  },
};

const projectExportService = new ProjectExportService();

export const ExportForm = observer(function ExportForm(props: Props) {
  // props
  const { isOpen, onClose, workspaceSlug, provider: initialProvider, mutateServices } = props;
  // states
  const [exportLoading, setExportLoading] = useState(false);
  const [filterSession, setFilterSession] = useState(0);

  // store hooks
  const { allowPermissions } = useUserPermissions();
  const { data: user, canPerformAnyCreateAction, projectsWithCreatePermissions } = useUser();
  const { workspaceProjectIds, joinedProjectIds, getProjectById } = useProject();
  const { fetchWorkspaceStates, getProjectStateIds } = useProjectState();
  const { fetchWorkspaceCycles, getProjectCycleIds } = useCycle();
  const { fetchWorkspaceModules, getProjectModuleIds } = useModule();
  const { fetchWorkspaceLabels } = useLabel();
  const { t } = useTranslation();

  const resolvedDefaultProvider = useMemo(
    () => EXPORTERS_LIST.find((item) => item.provider === initialProvider) ?? EXPORTERS_LIST[0],
    [initialProvider]
  );

  // form
  const { handleSubmit, control, reset } = useForm<FormData>({
    defaultValues: {
      provider: resolvedDefaultProvider,
      project: [],
      multiple: false,
      filters: {},
    },
  });

  useEffect(() => {
    if (isOpen) {
      setFilterSession((prev) => prev + 1);
      reset({
        provider: resolvedDefaultProvider,
        project: [],
        multiple: false,
        filters: {},
      });
    }
  }, [isOpen, resolvedDefaultProvider, reset]);

  useSWR(
    isOpen && workspaceSlug ? ["EXPORT_FILTER_METADATA", workspaceSlug] : null,
    () =>
      Promise.all([
        fetchWorkspaceStates(workspaceSlug).catch(() => []),
        fetchWorkspaceCycles(workspaceSlug).catch(() => []),
        fetchWorkspaceModules(workspaceSlug).catch(() => []),
        fetchWorkspaceLabels(workspaceSlug).catch(() => []),
      ]),
    { revalidateIfStale: false, revalidateOnFocus: false }
  );

  const watchedProjects = useWatch({ control, name: "project" });
  const selectedProjects = useMemo(() => watchedProjects ?? [], [watchedProjects]);

  // derived values
  const hasProjects = workspaceProjectIds && workspaceProjectIds.length > 0;
  const isMember = allowPermissions([EUserPermissions.ADMIN, EUserPermissions.MEMBER], EUserPermissionsLevel.WORKSPACE);
  const wsProjectIdsWithCreatePermisisons = useMemo(
    () =>
      projectsWithCreatePermissions
        ? intersection(workspaceProjectIds, Object.keys(projectsWithCreatePermissions))
        : [],
    [workspaceProjectIds, projectsWithCreatePermissions]
  );
  const authorizedExportProjectIds = useMemo(
    () => uniq([...joinedProjectIds, ...wsProjectIdsWithCreatePermisisons]),
    [joinedProjectIds, wsProjectIdsWithCreatePermisisons]
  );
  const authorizedExportProjectSet = useMemo(() => new Set(authorizedExportProjectIds), [authorizedExportProjectIds]);
  const candidateProjectIds = useMemo(
    () => (selectedProjects.length > 0 ? selectedProjects : authorizedExportProjectIds),
    [selectedProjects, authorizedExportProjectIds]
  );

  const stateIds = useMemo(
    () => uniq(candidateProjectIds.flatMap((pid) => getProjectStateIds(pid) ?? [])),
    [candidateProjectIds, getProjectStateIds]
  );
  const cycleIds = useMemo(
    () =>
      uniq(
        candidateProjectIds
          .filter((pid) => getProjectById(pid)?.cycle_view)
          .flatMap((pid) => getProjectCycleIds(pid) ?? [])
      ),
    [candidateProjectIds, getProjectById, getProjectCycleIds]
  );
  const moduleIds = useMemo(
    () =>
      uniq(
        candidateProjectIds
          .filter((pid) => getProjectById(pid)?.module_view)
          .flatMap((pid) => getProjectModuleIds(pid) ?? [])
      ),
    [candidateProjectIds, getProjectById, getProjectModuleIds]
  );

  const exporterOptions = EXPORTERS_LIST.map((service) => ({
    label: t(service.i18n_title),
    value: service.provider,
  }));

  // handlers
  const handleClose = () => {
    if (exportLoading) return;
    onClose();
    reset({
      provider: resolvedDefaultProvider,
      project: [],
      multiple: false,
      filters: {},
    });
  };

  async function ExportCSVToMail(formData: FormData) {
    setExportLoading(true);
    if (workspaceSlug && user) {
      const payload = {
        provider: formData.provider.provider,
        project: formData.project,
        multiple: formData.project.length > 1,
        rich_filters: formData.filters,
      };
      try {
        await projectExportService.csvExport(workspaceSlug, payload);
        mutateServices();
        setExportLoading(false);
        onClose();
        reset({
          provider: resolvedDefaultProvider,
          project: [],
          multiple: false,
          filters: {},
        });
        setToast({
          type: "success",
          title: t("workspace_settings.settings.exports.modal.toasts.success.title"),
          message: t("workspace_settings.settings.exports.modal.toasts.success.message", {
            entity: formatExportProviderLabel(formData.provider.provider),
          }),
        });
      } catch (error: unknown) {
        setExportLoading(false);
        const errorMessage =
          error && typeof error === "object" && "message" in error && typeof error.message === "string"
            ? error.message
            : t("workspace_settings.settings.exports.modal.toasts.error.message");
        setToast({
          type: "error",
          title: t("error"),
          message: errorMessage,
        });
      }
    } else {
      setExportLoading(false);
    }
  }

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) handleClose();
      }}
    >
      <DialogContent size="lg">
        <form
          onSubmit={(e) => {
            void handleSubmit(ExportCSVToMail)(e);
          }}
          className="flex min-h-0 flex-1 flex-col"
        >
          <DialogMain>
            <DialogHeader>
              <DialogHeading>
                <DialogTitle>{t("export")}</DialogTitle>
              </DialogHeading>
            </DialogHeader>
            <DialogBody>
              <div className="flex flex-col gap-4">
                {/* Project selector */}
                <div className="flex items-center justify-between gap-4">
                  <span className="text-body-sm-medium text-primary">
                    {t("workspace_settings.settings.exports.exporting_projects")}
                  </span>
                  <div className="w-72 max-w-[60%]">
                    <Controller
                      control={control}
                      name="project"
                      disabled={!isMember && (!hasProjects || !canPerformAnyCreateAction)}
                      render={({ field: { value, onChange, disabled } }) => (
                        <ProjectSelect
                          multiple
                          projectList="all"
                          value={value ?? []}
                          onChange={onChange}
                          variant="select-ghost-md"
                          disabled={disabled}
                          filterOption={(projectId) => authorizedExportProjectSet.has(projectId)}
                          // Preserve selected ids even if their project is unloaded or removed from the available options.
                          resolveProject={(projectId) => {
                            const project = getProjectById(projectId);
                            if (!project) return { id: projectId, name: projectId };
                            return {
                              id: project.id,
                              name: project.name,
                              identifier: project.identifier,
                              logo_props: project.logo_props,
                            };
                          }}
                          placeholder="All projects"
                          // An empty selection exports every project, so it reads as a value.
                          emptyIsValue
                          className="w-fit"
                        />
                      )}
                    />
                  </div>
                </div>
                {/* Format selector */}
                <div className="flex items-center justify-between gap-4">
                  <span className="text-body-sm-medium text-primary">
                    {t("workspace_settings.settings.exports.format")}
                  </span>
                  <Controller
                    control={control}
                    name="provider"
                    disabled={!isMember && (!hasProjects || !canPerformAnyCreateAction)}
                    render={({ field: { value, onChange, disabled } }) => (
                      <div className="w-72 max-w-[60%]">
                        <Select<string>
                          items={exporterOptions}
                          value={value.provider}
                          onValueChange={(provider) => {
                            const service = EXPORTERS_LIST.find((item) => item.provider === provider);
                            if (service) onChange(service);
                          }}
                          disabled={disabled}
                        >
                          <SelectTrigger
                            size="md"
                            variant="ghost"
                            placeholder={t("workspace_settings.settings.exports.format")}
                          />
                          <SelectContent side="bottom" align="end">
                            <SelectList>
                              {exporterOptions.map((option) => (
                                <SelectItem key={option.value} value={option.value} size="md" label={option.label} />
                              ))}
                            </SelectList>
                          </SelectContent>
                        </Select>
                      </div>
                    )}
                  />
                </div>
                {/* Rich Filters */}
                <div className="w-full">
                  <div className="mb-2 flex items-center gap-2">
                    <div className="text-body-xs-medium leading-tight text-secondary">{t("common.filters")}</div>
                    <Tooltip label={t("workspace_settings.settings.exports.filters_info")} layout="stacked">
                      <button type="button" className="flex items-center justify-center">
                        <InfoOutline className="h-3.5 w-3.5 text-tertiary" />
                      </button>
                    </Tooltip>
                  </div>
                  {isOpen && (
                    <Controller
                      control={control}
                      name="filters"
                      render={({ field: { onChange } }) => (
                        <WorkspaceLevelWorkItemFiltersHOC
                          key={`${workspaceSlug}-${filterSession}`}
                          entityId={`${workspaceSlug}-${filterSession}`}
                          entityType={EIssuesStoreType.GLOBAL}
                          filtersToShowByLayout={WORK_ITEM_EXPORT_FILTERS}
                          initialWorkItemFilters={initialWorkItemFilters}
                          isTemporary
                          updateFilters={(updatedFilters) => onChange(updatedFilters)}
                          showOnMount
                          workspaceSlug={workspaceSlug}
                          projectIds={candidateProjectIds}
                          stateIds={stateIds}
                          cycleIds={cycleIds}
                          moduleIds={moduleIds}
                        >
                          {({ filter: workspaceExportWorkItemsFilter }) =>
                            workspaceExportWorkItemsFilter && (
                              <WorkItemFiltersRow filter={workspaceExportWorkItemsFilter} variant="modal" />
                            )
                          }
                        </WorkspaceLevelWorkItemFiltersHOC>
                      )}
                    />
                  )}
                </div>
              </div>
            </DialogBody>
          </DialogMain>
          <DialogActions>
            <Button
              variant="ghost"
              size="md"
              stretch="auto"
              type="button"
              disabled={exportLoading}
              onClick={handleClose}
              label={t("cancel")}
            />
            <Button
              variant="primary"
              size="md"
              stretch="auto"
              type="submit"
              loading={exportLoading}
              label={exportLoading ? `${t("workspace_settings.settings.exports.exporting")}...` : t("export")}
            />
          </DialogActions>
        </form>
      </DialogContent>
    </Dialog>
  );
});
