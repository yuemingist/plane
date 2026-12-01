/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { TFilterValue } from "../expression";
import type { TSupportedOperators } from "../operators";
import type { TBaseFilterFieldConfig } from "./shared";

/**
 * Extended filter types
 */
export const EXTENDED_FILTER_FIELD_TYPE = {
  WORK_ITEM_SELECT: "work_item_select",
} as const;

export type TWorkItemSelectFilterFieldConfig<V extends TFilterValue = TFilterValue> = TBaseFilterFieldConfig & {
  type: typeof EXTENDED_FILTER_FIELD_TYPE.WORK_ITEM_SELECT;
  defaultValue?: V[];
  singleValueOperator: TSupportedOperators;
  maxSelections?: number;
  workspaceSlug?: string;
  projectId?: string;
  projectIds?: string[];
  workspaceLevelToggle?: boolean;
};

// -------- UNION TYPES --------

/**
 * All extended filter configurations
 */
export type TExtendedFilterFieldConfigs<V extends TFilterValue = TFilterValue> = TWorkItemSelectFilterFieldConfig<V>;
