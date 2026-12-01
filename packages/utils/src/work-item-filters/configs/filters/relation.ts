/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

// plane imports
import type { IWorkflow, TFilterProperty, TSupportedOperators } from "@plane/types";
import { COLLECTION_OPERATOR, EQUALITY_OPERATOR, FILTER_FIELD_TYPE } from "@plane/types";
// local imports
import type { IFilterIconConfig, TCreateFilterConfig, TCreateFilterConfigParams } from "../../../rich-filters";
import {
  createFilterConfig,
  createFilterFieldConfig,
  createOperatorConfigEntry,
  getMultiSelectConfig,
} from "../../../rich-filters";

export const RELATION_FILTER_MAX_VALUES = 50;

export type TCreateRelationFilterParams = TCreateFilterConfigParams &
  IFilterIconConfig & {
    defaultLabel: string;
    workspaceSlug: string;
    projectId?: string;
    projectIds?: string[];
    workspaceLevelToggle?: boolean;
    maxSelections?: number;
  };

/**
 * Builds filter configuration for work item relation & parent_id filters
 * (`blocking`, `blocked_by`, `relates_to`, `parent_id`).
 * Supports single-UUID (`exact` when 1 selected), multi-UUID (`in` for 2–50 items),
 * and NOT-wrapped exclusion (`is not` / `is not any of`).
 */
export const getRelationFilterConfig =
  <P extends TFilterProperty>(key: P): TCreateFilterConfig<P, TCreateRelationFilterParams> =>
  (params: TCreateRelationFilterParams) =>
    createFilterConfig<P>({
      id: key,
      label: params.label ?? params.defaultLabel,
      ...params,
      icon: params.filterIcon,
      supportedOperatorConfigsMap: new Map([
        createOperatorConfigEntry(COLLECTION_OPERATOR.IN, params, (updatedParams) =>
          createFilterFieldConfig<typeof FILTER_FIELD_TYPE.WORK_ITEM_SELECT, string>({
            type: FILTER_FIELD_TYPE.WORK_ITEM_SELECT,
            singleValueOperator: EQUALITY_OPERATOR.EXACT,
            maxSelections: updatedParams.maxSelections ?? RELATION_FILTER_MAX_VALUES,
            workspaceSlug: updatedParams.workspaceSlug,
            projectId: updatedParams.projectId,
            projectIds: updatedParams.projectIds,
            workspaceLevelToggle: updatedParams.workspaceLevelToggle ?? true,
            isOperatorEnabled: updatedParams.allowedOperators.has(COLLECTION_OPERATOR.IN),
            allowNegative: updatedParams.allowNegative === true,
          })
        ),
      ]),
    });

export type TCreateWorkflowFilterParams = TCreateFilterConfigParams &
  IFilterIconConfig<IWorkflow> & {
    workflows: IWorkflow[];
    getWorkflowLabel?: (workflow: IWorkflow) => string;
  };

export const getWorkflowMultiSelectConfig = (
  params: TCreateWorkflowFilterParams,
  singleValueOperator: TSupportedOperators
) => {
  const activeWorkflows = params.workflows.filter((workflow) => workflow.is_active);
  return getMultiSelectConfig<IWorkflow, string, IWorkflow>(
    {
      items: activeWorkflows,
      getId: (workflow) => workflow.id,
      getLabel: (workflow) => params.getWorkflowLabel?.(workflow) ?? workflow.name,
      getValue: (workflow) => workflow.id,
      getIconData: (workflow) => workflow,
    },
    {
      singleValueOperator,
      ...params,
    },
    {
      getOptionIcon: params.getOptionIcon,
    }
  );
};

/**
 * Builds filter configuration for `workflow_id` (active project workflows).
 */
export const getWorkflowFilterConfig =
  <P extends TFilterProperty>(key: P): TCreateFilterConfig<P, TCreateWorkflowFilterParams> =>
  (params: TCreateWorkflowFilterParams) =>
    createFilterConfig<P>({
      id: key,
      label: "Workflow",
      ...params,
      icon: params.filterIcon,
      supportedOperatorConfigsMap: new Map([
        createOperatorConfigEntry(COLLECTION_OPERATOR.IN, params, (updatedParams) =>
          getWorkflowMultiSelectConfig(updatedParams, EQUALITY_OPERATOR.EXACT)
        ),
      ]),
    });
