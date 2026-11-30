/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { TFilterValue } from "../expression";
import type {
  TDateFilterFieldConfig,
  TDateRangeFilterFieldConfig,
  TSingleSelectFilterFieldConfig,
  TMultiSelectFilterFieldConfig,
  TNumberFilterFieldConfig,
  TTextFilterFieldConfig,
} from "../field-types";
import type {
  CORE_COLLECTION_OPERATOR,
  CORE_COMPARISON_OPERATOR,
  CORE_EQUALITY_OPERATOR,
  CORE_SCALAR_OPERATORS,
} from "../operators";

// ----------------------------- EXACT Operator -----------------------------
export type TCoreExactOperatorConfigs =
  | TSingleSelectFilterFieldConfig<TFilterValue>
  | TDateFilterFieldConfig<TFilterValue>;

// ----------------------------- IN Operator -----------------------------
export type TCoreInOperatorConfigs = TMultiSelectFilterFieldConfig<TFilterValue>;

// ----------------------------- RANGE Operator -----------------------------
export type TCoreRangeOperatorConfigs = TDateRangeFilterFieldConfig<TFilterValue>;

export type TCoreScalarOperatorConfigs = {
  [CORE_SCALAR_OPERATORS.CONTAINS]: TTextFilterFieldConfig;
  [CORE_SCALAR_OPERATORS.EQ]: TNumberFilterFieldConfig;
  [CORE_SCALAR_OPERATORS.GT]: TNumberFilterFieldConfig;
  [CORE_SCALAR_OPERATORS.LT]: TNumberFilterFieldConfig;
};

// ----------------------------- Core Operator Specific Configs -----------------------------
export type TCoreOperatorSpecificConfigs = {
  [CORE_EQUALITY_OPERATOR.EXACT]: TCoreExactOperatorConfigs;
  [CORE_COLLECTION_OPERATOR.IN]: TCoreInOperatorConfigs;
  [CORE_COMPARISON_OPERATOR.RANGE]: TCoreRangeOperatorConfigs;
} & TCoreScalarOperatorConfigs;
