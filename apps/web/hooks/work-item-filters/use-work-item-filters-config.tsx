/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

/* oxlint-disable no-shadow -- 本文件沿用上游 project/projectId 命名，shadow 为同类误报 */

import { useCallback, useMemo } from "react";
import useSWR from "swr";
import {
  AtOutline,
  BlockingOutline,
  CalendarOutline,
  CloseCircleOutline,
  CyclesOutline,
  DueDateOutline,
  EpicOutline,
  LabelsOutline,
  MembersOutline,
  ModuleOutline,
  ParentOutline,
  PriorityOutline,
  ProjectsOutline,
  RelatesToOutline,
  StartDateOutline,
  StateOutline,
  UserOutline,
} from "@makeplane/propel/icons";
// plane imports
import { Avatar } from "@makeplane/propel/components/avatar";
import { Logo } from "@plane/blocks/emoji-icon-picker";
import { CycleGroupIcon, PriorityIcon, StateGroupIcon } from "@plane/blocks/icons";
import { useTranslation } from "@plane/i18n";
import type {
  ICycle,
  IState,
  IIssueType,
  IUserLite,
  TFilterConfig,
  IIssueLabel,
  IModule,
  IProject,
  IWorkflow,
  TWorkItemFilterProperty,
} from "@plane/types";

import {
  getAssigneeFilterConfig,
  getCreatedAtFilterConfig,
  getCreatedByFilterConfig,
  getCycleFilterConfig,
  getCustomPropertyFilterConfig,
  getFileURL,
  getIssueTypeFilterConfig,
  getLabelFilterConfig,
  getMentionFilterConfig,
  getModuleFilterConfig,
  getParentTypeFilterConfig,
  getPriorityFilterConfig,
  getProjectFilterConfig,
  getRelationFilterConfig,
  getStartDateFilterConfig,
  getStateFilterConfig,
  getStateGroupFilterConfig,
  getSubscriberFilterConfig,
  getTargetDateFilterConfig,
  getUpdatedAtFilterConfig,
  getWorkflowFilterConfig,
  isLoaderReady,
} from "@plane/utils";
// services
import { WorkflowService } from "@/services/workflow.service";
// store hooks
import { useCycle } from "@/hooks/store/use-cycle";
import { useIssueType } from "@/hooks/store/use-issue-type";
import { useLabel } from "@/hooks/store/use-label";
import { useMember } from "@/hooks/store/use-member";
import { useModule } from "@/hooks/store/use-module";
import { useProject } from "@/hooks/store/use-project";
import { useProjectState } from "@/hooks/store/use-project-state";
// plane web imports
import { useFiltersOperatorConfigs } from "@/hooks/rich-filters/use-filters-operator-configs";
import { useProjectCustomProperties } from "@/hooks/use-project-custom-properties";
// components
import { TypeIcon } from "@/components/settings/projects/work-item-types/type-icon";

export type TWorkItemFiltersEntityProps = {
  workspaceSlug: string;
  cycleIds?: string[];
  labelIds?: string[];
  memberIds?: string[];
  moduleIds?: string[];
  projectId?: string;
  projectIds?: string[];
  stateIds?: string[];
};

// referentially stable empty list for the pre-fetch state (see projectIssueTypes below)
const EMPTY_PROJECT_ISSUE_TYPES: IIssueType[] = [];
const EMPTY_WORKFLOWS: IWorkflow[] = [];
const workflowService = new WorkflowService();

export type TUseWorkItemFiltersConfigProps = {
  allowedFilters: TWorkItemFilterProperty[];
} & TWorkItemFiltersEntityProps;

export type TWorkItemFiltersConfig = {
  areAllConfigsInitialized: boolean;
  configs: TFilterConfig<TWorkItemFilterProperty>[];
  configMap: {
    [key in TWorkItemFilterProperty]?: TFilterConfig<TWorkItemFilterProperty>;
  };
  isFilterEnabled: (key: TWorkItemFilterProperty) => boolean;
  members: IUserLite[];
};

export const useWorkItemFiltersConfig = (props: TUseWorkItemFiltersConfigProps): TWorkItemFiltersConfig => {
  const { allowedFilters, cycleIds, labelIds, memberIds, moduleIds, projectId, projectIds, stateIds, workspaceSlug } =
    props;
  // store hooks
  const { loader: projectLoader, getProjectById } = useProject();
  // 段 4 属性贯穿：项目已启用自定义属性 → 动态筛选 config
  const { properties } = useProjectCustomProperties(workspaceSlug, projectId);
  const { getCycleById } = useCycle();
  const { getLabelById } = useLabel();
  const { getModuleById } = useModule();
  const { getStateById } = useProjectState();
  const { getTypesByProjectId } = useIssueType();
  const { getUserDetails } = useMember();
  // plane hooks
  const { t, currentLocale } = useTranslation();
  // derived values
  const operatorConfigs = useFiltersOperatorConfigs({ workspaceSlug });
  const filtersToShow = useMemo(() => new Set(allowedFilters), [allowedFilters]);
  const project = useMemo(() => getProjectById(projectId), [projectId, getProjectById]);
  // Read the type list directly instead of via useMemo: the previous memo depended only on
  // stable references (method + projectId), so it computed once before the type list arrived
  // and the type configs stayed disabled forever — Type / Parent type never appeared in the
  // filter menu (BUG-08 follow-up). `getTypesByProjectId` is a reactive computedFn read tracked
  // by the enclosing observer, and it returns a stable reference until the store changes; the
  // module-level fallback keeps the empty state referentially stable as well.
  const projectIssueTypes = getTypesByProjectId(projectId) ?? EMPTY_PROJECT_ISSUE_TYPES;
  const members: IUserLite[] | undefined = useMemo(
    () =>
      memberIds
        ? (memberIds.map((memberId) => getUserDetails(memberId)).filter((member) => member) as IUserLite[])
        : undefined,
    [memberIds, getUserDetails]
  );
  const workItemStates: IState[] | undefined = useMemo(
    () =>
      stateIds ? (stateIds.map((stateId) => getStateById(stateId)).filter((state) => state) as IState[]) : undefined,
    [stateIds, getStateById]
  );
  const workItemLabels: IIssueLabel[] | undefined = useMemo(
    () =>
      labelIds
        ? (labelIds.map((labelId) => getLabelById(labelId)).filter((label) => label) as IIssueLabel[])
        : undefined,
    [labelIds, getLabelById]
  );
  const cycles = useMemo(
    () => (cycleIds ? (cycleIds.map((cycleId) => getCycleById(cycleId)).filter((cycle) => cycle) as ICycle[]) : []),
    [cycleIds, getCycleById]
  );
  const modules = useMemo(
    () =>
      moduleIds ? (moduleIds.map((moduleId) => getModuleById(moduleId)).filter((module) => module) as IModule[]) : [],
    [moduleIds, getModuleById]
  );
  const projects = useMemo(
    () =>
      projectIds ? (projectIds.map((id) => getProjectById(id)).filter((projectItem) => projectItem) as IProject[]) : [],
    [projectIds, getProjectById]
  );
  const areAllConfigsInitialized = useMemo(() => isLoaderReady(projectLoader), [projectLoader]);

  // translated filter labels; plain strings, so the configs below only rebuild when the language changes
  const filterLabels = {
    state_group: t("common.state_group"),
    state_id: t("common.state"),
    label_id: t("common.label"),
    cycle_id: t("common.cycle"),
    module_id: t("common.module"),
    assignee_id: t("common.assignees"),
    mention_id: t("mentions"),
    created_by_id: t("common.created_by"),
    subscriber_id: t("rich_filters.properties.subscriber"),
    priority: t("common.priority"),
    start_date: t("start_date"),
    target_date: t("target_date"),
    created_at: t("common.created_at"),
    updated_at: t("common.updated_at"),
    project_id: t("common.projects"),
    type_id: t("work_item_types.settings.properties.list.type_column"),
    parent__type_id: `${t("common.parent")}${currentLocale?.startsWith("zh") ? "" : " "}${t(
      "work_item_types.settings.properties.list.type_column"
    )}`,
    blocking: t("rich_filters.properties.blocking"),
    blocked_by: t("rich_filters.properties.blocked_by"),
    relates_to: t("rich_filters.properties.relates_to"),
    parent_id: t("rich_filters.properties.parent_id"),
    workflow_id: t("rich_filters.properties.workflow_id"),
  };

  /**
   * Checks if a filter is enabled based on the filters to show.
   * @param key - The filter key.
   * @param level - The level of the filter.
   * @returns True if the filter is enabled, false otherwise.
   */
  const isFilterEnabled = useCallback((key: TWorkItemFilterProperty) => filtersToShow.has(key), [filtersToShow]);

  const workflowTargetProjectIds = useMemo(
    () => (projectId ? [projectId] : (projectIds ?? [])),
    [projectId, projectIds]
  );
  const { data: fetchedWorkflows } = useSWR<IWorkflow[]>(
    isFilterEnabled("workflow_id") && workspaceSlug && workflowTargetProjectIds.length > 0
      ? `FILTER_WORKFLOWS_${workspaceSlug}_${workflowTargetProjectIds.join(",")}`
      : null,
    async () => {
      const results = await Promise.all(
        workflowTargetProjectIds.map((targetProjectId) =>
          workflowService.getWorkflows(workspaceSlug, targetProjectId).catch(() => EMPTY_WORKFLOWS)
        )
      );
      return results.flat();
    },
    { revalidateIfStale: false, revalidateOnFocus: false }
  );
  const activeWorkflows = useMemo(
    () => (fetchedWorkflows ?? EMPTY_WORKFLOWS).filter((workflow) => workflow.is_active),
    [fetchedWorkflows]
  );

  // state group filter config
  const stateGroupFilterConfig = useMemo(
    () =>
      getStateGroupFilterConfig<TWorkItemFilterProperty>("state_group")({
        label: filterLabels.state_group,
        isEnabled: isFilterEnabled("state_group"),
        filterIcon: StateOutline,
        getOptionIcon: (stateGroupKey) => <StateGroupIcon stateGroup={stateGroupKey} />,
        ...operatorConfigs,
      }),
    [isFilterEnabled, operatorConfigs, filterLabels.state_group]
  );

  // state filter config
  const stateFilterConfig = useMemo(
    () =>
      getStateFilterConfig<TWorkItemFilterProperty>("state_id")({
        label: filterLabels.state_id,
        isEnabled: isFilterEnabled("state_id") && workItemStates !== undefined,
        filterIcon: StateOutline,
        getOptionIcon: (state) => <StateGroupIcon stateGroup={state.group} color={state.color} />,
        states: workItemStates ?? [],
        ...operatorConfigs,
      }),
    [isFilterEnabled, workItemStates, operatorConfigs, filterLabels.state_id]
  );

  // label filter config
  const labelFilterConfig = useMemo(
    () =>
      getLabelFilterConfig<TWorkItemFilterProperty>("label_id")({
        label: filterLabels.label_id,
        isEnabled: isFilterEnabled("label_id") && workItemLabels !== undefined,
        filterIcon: LabelsOutline,
        labels: workItemLabels ?? [],
        getOptionIcon: (color) => (
          <span className="flex size-2.5 flex-shrink-0 rounded-full" style={{ backgroundColor: color }} />
        ),
        ...operatorConfigs,
      }),
    [isFilterEnabled, workItemLabels, operatorConfigs, filterLabels.label_id]
  );

  const hasCycleView = projectId
    ? project?.cycle_view === true
    : projects.some((p) => p.cycle_view === true) || cycles.length > 0;

  // cycle filter config
  const cycleFilterConfig = useMemo(
    () =>
      getCycleFilterConfig<TWorkItemFilterProperty>("cycle_id")({
        label: filterLabels.cycle_id,
        isEnabled: isFilterEnabled("cycle_id") && hasCycleView && cycles !== undefined,
        filterIcon: CyclesOutline,
        getOptionIcon: (cycleGroup) => <CycleGroupIcon cycleGroup={cycleGroup} className="h-3.5 w-3.5 flex-shrink-0" />,
        cycles: cycles ?? [],
        ...operatorConfigs,
      }),
    [isFilterEnabled, hasCycleView, cycles, operatorConfigs, filterLabels.cycle_id]
  );

  const hasModuleView = projectId
    ? project?.module_view === true
    : projects.some((p) => p.module_view === true) || modules.length > 0;

  // module filter config
  const moduleFilterConfig = useMemo(
    () =>
      getModuleFilterConfig<TWorkItemFilterProperty>("module_id")({
        label: filterLabels.module_id,
        isEnabled: isFilterEnabled("module_id") && hasModuleView && modules !== undefined,
        filterIcon: ModuleOutline,
        getOptionIcon: () => <ModuleOutline className="h-3 w-3 flex-shrink-0" />,
        modules: modules ?? [],
        ...operatorConfigs,
      }),
    [isFilterEnabled, hasModuleView, modules, operatorConfigs, filterLabels.module_id]
  );

  // assignee filter config
  const assigneeFilterConfig = useMemo(
    () =>
      getAssigneeFilterConfig<TWorkItemFilterProperty>("assignee_id")({
        label: filterLabels.assignee_id,
        isEnabled: isFilterEnabled("assignee_id") && members !== undefined,
        filterIcon: MembersOutline,
        members: members ?? [],
        getOptionIcon: (memberDetails) => (
          <Avatar
            alt={memberDetails.display_name}
            fallback={memberDetails.display_name?.[0]?.toUpperCase()}
            src={getFileURL(memberDetails.avatar_url)}
            size="2xs"
          />
        ),
        ...operatorConfigs,
      }),
    [isFilterEnabled, members, operatorConfigs, filterLabels.assignee_id]
  );

  // mention filter config
  const mentionFilterConfig = useMemo(
    () =>
      getMentionFilterConfig<TWorkItemFilterProperty>("mention_id")({
        label: filterLabels.mention_id,
        isEnabled: isFilterEnabled("mention_id") && members !== undefined,
        filterIcon: AtOutline,
        members: members ?? [],
        getOptionIcon: (memberDetails) => (
          <Avatar
            alt={memberDetails.display_name}
            fallback={memberDetails.display_name?.[0]?.toUpperCase()}
            src={getFileURL(memberDetails.avatar_url)}
            size="2xs"
          />
        ),
        ...operatorConfigs,
      }),
    [isFilterEnabled, members, operatorConfigs, filterLabels.mention_id]
  );

  // created by filter config
  const createdByFilterConfig = useMemo(
    () =>
      getCreatedByFilterConfig<TWorkItemFilterProperty>("created_by_id")({
        label: filterLabels.created_by_id,
        isEnabled: isFilterEnabled("created_by_id") && members !== undefined,
        filterIcon: UserOutline,
        members: members ?? [],
        getOptionIcon: (memberDetails) => (
          <Avatar
            alt={memberDetails.display_name}
            fallback={memberDetails.display_name?.[0]?.toUpperCase()}
            src={getFileURL(memberDetails.avatar_url)}
            size="2xs"
          />
        ),
        ...operatorConfigs,
      }),
    [isFilterEnabled, members, operatorConfigs, filterLabels.created_by_id]
  );

  // subscriber filter config
  const subscriberFilterConfig = useMemo(
    () =>
      getSubscriberFilterConfig<TWorkItemFilterProperty>("subscriber_id")({
        label: filterLabels.subscriber_id,
        isEnabled: isFilterEnabled("subscriber_id") && members !== undefined,
        filterIcon: MembersOutline,
        members: members ?? [],
        getOptionIcon: (memberDetails) => (
          <Avatar
            alt={memberDetails.display_name}
            fallback={memberDetails.display_name?.[0]?.toUpperCase()}
            src={getFileURL(memberDetails.avatar_url)}
            size="2xs"
          />
        ),
        ...operatorConfigs,
      }),
    [isFilterEnabled, members, operatorConfigs, filterLabels.subscriber_id]
  );

  // priority filter config
  const priorityFilterConfig = useMemo(
    () =>
      getPriorityFilterConfig<TWorkItemFilterProperty>("priority")({
        label: filterLabels.priority,
        isEnabled: isFilterEnabled("priority"),
        filterIcon: PriorityOutline,
        getOptionIcon: (priority) => <PriorityIcon priority={priority} />,
        ...operatorConfigs,
      }),
    [isFilterEnabled, operatorConfigs, filterLabels.priority]
  );

  // start date filter config
  const startDateFilterConfig = useMemo(
    () =>
      getStartDateFilterConfig<TWorkItemFilterProperty>("start_date")({
        label: filterLabels.start_date,
        isEnabled: true,
        filterIcon: StartDateOutline,
        ...operatorConfigs,
      }),
    [operatorConfigs, filterLabels.start_date]
  );

  // target date filter config
  const targetDateFilterConfig = useMemo(
    () =>
      getTargetDateFilterConfig<TWorkItemFilterProperty>("target_date")({
        label: filterLabels.target_date,
        isEnabled: true,
        filterIcon: DueDateOutline,
        ...operatorConfigs,
      }),
    [operatorConfigs, filterLabels.target_date]
  );

  // created at filter config
  const createdAtFilterConfig = useMemo(
    () =>
      getCreatedAtFilterConfig<TWorkItemFilterProperty>("created_at")({
        label: filterLabels.created_at,
        isEnabled: true,
        filterIcon: CalendarOutline,
        ...operatorConfigs,
      }),
    [operatorConfigs, filterLabels.created_at]
  );

  // updated at filter config
  const updatedAtFilterConfig = useMemo(
    () =>
      getUpdatedAtFilterConfig<TWorkItemFilterProperty>("updated_at")({
        label: filterLabels.updated_at,
        isEnabled: true,
        filterIcon: CalendarOutline,
        ...operatorConfigs,
      }),
    [operatorConfigs, filterLabels.updated_at]
  );

  // project filter config
  const projectFilterConfig = useMemo(
    () =>
      getProjectFilterConfig<TWorkItemFilterProperty>("project_id")({
        label: filterLabels.project_id,
        isEnabled: isFilterEnabled("project_id") && projects !== undefined,
        filterIcon: ProjectsOutline,
        projects: projects,
        getOptionIcon: (projectItem) => <Logo logo={projectItem.logo_props} size={12} />,
        ...operatorConfigs,
      }),
    [isFilterEnabled, projects, operatorConfigs, filterLabels.project_id]
  );

  // issue type filter config (1b-4): values = the project's work item types
  const issueTypeFilterConfig = useMemo(
    () =>
      getIssueTypeFilterConfig<TWorkItemFilterProperty>("type_id")({
        label: filterLabels.type_id,
        isEnabled: isFilterEnabled("type_id") && projectIssueTypes.length > 0,
        filterIcon: EpicOutline,
        issueTypes: projectIssueTypes,
        getOptionIcon: (issueType) => <TypeIcon issueType={issueType} size={14} />,
        ...operatorConfigs,
      }),
    [isFilterEnabled, projectIssueTypes, operatorConfigs, filterLabels.type_id]
  );

  // parent type filter config (1b-4): relationship filter over the parent's type
  const parentTypeFilterConfig = useMemo(
    () =>
      getParentTypeFilterConfig<TWorkItemFilterProperty>("parent__type_id")({
        label: filterLabels.parent__type_id,
        isEnabled: isFilterEnabled("parent__type_id") && projectIssueTypes.length > 0,
        filterIcon: ParentOutline,
        issueTypes: projectIssueTypes,
        getOptionIcon: (issueType) => <TypeIcon issueType={issueType} size={14} />,
        ...operatorConfigs,
      }),
    [isFilterEnabled, projectIssueTypes, operatorConfigs, filterLabels.parent__type_id]
  );

  const relationOperatorConfigs = useMemo(
    () => ({
      ...operatorConfigs,
      allowNegative: true,
    }),
    [operatorConfigs]
  );

  const canUseWorkItemSearch = Boolean(workspaceSlug) && (Boolean(projectId) || (projectIds?.length ?? 0) > 0);

  const blockingFilterConfig = useMemo(
    () =>
      getRelationFilterConfig<TWorkItemFilterProperty>("blocking")({
        defaultLabel: "Blocking",
        label: filterLabels.blocking,
        isEnabled: isFilterEnabled("blocking") && canUseWorkItemSearch,
        filterIcon: CloseCircleOutline,
        workspaceSlug,
        projectId,
        projectIds,
        ...relationOperatorConfigs,
      }),
    [
      isFilterEnabled,
      canUseWorkItemSearch,
      workspaceSlug,
      projectId,
      projectIds,
      relationOperatorConfigs,
      filterLabels.blocking,
    ]
  );

  const blockedByFilterConfig = useMemo(
    () =>
      getRelationFilterConfig<TWorkItemFilterProperty>("blocked_by")({
        defaultLabel: "Blocked by",
        label: filterLabels.blocked_by,
        isEnabled: isFilterEnabled("blocked_by") && canUseWorkItemSearch,
        filterIcon: BlockingOutline,
        workspaceSlug,
        projectId,
        projectIds,
        ...relationOperatorConfigs,
      }),
    [
      isFilterEnabled,
      canUseWorkItemSearch,
      workspaceSlug,
      projectId,
      projectIds,
      relationOperatorConfigs,
      filterLabels.blocked_by,
    ]
  );

  const relatesToFilterConfig = useMemo(
    () =>
      getRelationFilterConfig<TWorkItemFilterProperty>("relates_to")({
        defaultLabel: "Relates to",
        label: filterLabels.relates_to,
        isEnabled: isFilterEnabled("relates_to") && canUseWorkItemSearch,
        filterIcon: RelatesToOutline,
        workspaceSlug,
        projectId,
        projectIds,
        ...relationOperatorConfigs,
      }),
    [
      isFilterEnabled,
      canUseWorkItemSearch,
      workspaceSlug,
      projectId,
      projectIds,
      relationOperatorConfigs,
      filterLabels.relates_to,
    ]
  );

  const parentIdFilterConfig = useMemo(
    () =>
      getRelationFilterConfig<TWorkItemFilterProperty>("parent_id")({
        defaultLabel: "Parent work item",
        label: filterLabels.parent_id,
        isEnabled: isFilterEnabled("parent_id") && canUseWorkItemSearch,
        filterIcon: ParentOutline,
        workspaceSlug,
        projectId,
        projectIds,
        ...relationOperatorConfigs,
      }),
    [
      isFilterEnabled,
      canUseWorkItemSearch,
      workspaceSlug,
      projectId,
      projectIds,
      relationOperatorConfigs,
      filterLabels.parent_id,
    ]
  );

  const workflowFilterConfig = useMemo(
    () =>
      getWorkflowFilterConfig<TWorkItemFilterProperty>("workflow_id")({
        label: filterLabels.workflow_id,
        isEnabled: isFilterEnabled("workflow_id") && activeWorkflows.length > 0,
        filterIcon: StateOutline,
        workflows: activeWorkflows,
        getWorkflowLabel: (workflow) => {
          if (projectId) return workflow.name;
          const workflowProject = getProjectById(workflow.project);
          return workflowProject?.identifier ? `${workflowProject.identifier} · ${workflow.name}` : workflow.name;
        },
        ...relationOperatorConfigs,
      }),
    [isFilterEnabled, activeWorkflows, projectId, getProjectById, relationOperatorConfigs, filterLabels.workflow_id]
  );

  // 段 4 属性贯穿：项目已启用的自定义属性逐个生成动态 config（键=customproperty_<id>）。
  // 文本和数值使用输入框；其他支持的属性保留原有选择控件。
  const activeProperties = properties.filter((property) => property.is_active);
  const customPropertyFilterIcon = (propertyType: string) => {
    switch (propertyType) {
      case "option":
        return LabelsOutline;
      case "member":
        return MembersOutline;
      case "date":
        return DueDateOutline;
      default:
        return EpicOutline;
    }
  };
  const customPropertyFilterConfigs = useMemo(
    () =>
      activeProperties.map((property) =>
        getCustomPropertyFilterConfig<TWorkItemFilterProperty>(`customproperty_${property.id}`)({
          isEnabled: true,
          property,
          propertyDisplayName: property.name,
          filterIcon: customPropertyFilterIcon(property.property_type),
          members: members ?? [],
          ...operatorConfigs,
        })
      ),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- operatorConfigs/members 为稳定引用，属性清单变化时重算
    [activeProperties, members, operatorConfigs]
  );

  return {
    areAllConfigsInitialized,
    configs: [
      stateFilterConfig,
      stateGroupFilterConfig,
      assigneeFilterConfig,
      priorityFilterConfig,
      projectFilterConfig,
      mentionFilterConfig,
      labelFilterConfig,
      cycleFilterConfig,
      moduleFilterConfig,
      issueTypeFilterConfig,
      parentTypeFilterConfig,
      blockingFilterConfig,
      blockedByFilterConfig,
      relatesToFilterConfig,
      parentIdFilterConfig,
      workflowFilterConfig,
      ...customPropertyFilterConfigs,
      startDateFilterConfig,
      targetDateFilterConfig,
      createdAtFilterConfig,
      updatedAtFilterConfig,
      createdByFilterConfig,
      subscriberFilterConfig,
    ],
    configMap: {
      project_id: projectFilterConfig,
      state_group: stateGroupFilterConfig,
      state_id: stateFilterConfig,
      label_id: labelFilterConfig,
      cycle_id: cycleFilterConfig,
      module_id: moduleFilterConfig,
      assignee_id: assigneeFilterConfig,
      mention_id: mentionFilterConfig,
      created_by_id: createdByFilterConfig,
      subscriber_id: subscriberFilterConfig,
      priority: priorityFilterConfig,
      type_id: issueTypeFilterConfig,
      parent__type_id: parentTypeFilterConfig,
      blocking: blockingFilterConfig,
      blocked_by: blockedByFilterConfig,
      relates_to: relatesToFilterConfig,
      parent_id: parentIdFilterConfig,
      workflow_id: workflowFilterConfig,
      start_date: startDateFilterConfig,
      target_date: targetDateFilterConfig,
      created_at: createdAtFilterConfig,
      updated_at: updatedAtFilterConfig,
    },
    isFilterEnabled,
    members: members ?? [],
  };
};
