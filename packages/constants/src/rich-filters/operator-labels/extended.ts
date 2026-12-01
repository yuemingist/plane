/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { TExtendedSupportedOperators, TNegatedDisplayOperators } from "@plane/types";
import { EXTENDED_NEGATED_OPERATORS } from "@plane/types";

/**
 * Extended operator labels
 */
export const EXTENDED_OPERATOR_LABELS_MAP: Record<TExtendedSupportedOperators, string> = {} as const;

/**
 * Extended date-specific operator labels
 */
export const EXTENDED_DATE_OPERATOR_LABELS_MAP: Record<TExtendedSupportedOperators, string> = {} as const;

/**
 * Negated operator labels for all operators
 */
export const NEGATED_OPERATOR_LABELS_MAP: Record<TNegatedDisplayOperators, string> = {
  [EXTENDED_NEGATED_OPERATORS.NOT_EXACT]: "is not",
  [EXTENDED_NEGATED_OPERATORS.NOT_IN]: "is not any of",
} as const;

/**
 * Translation keys for negated operator labels
 */
export const NEGATED_OPERATOR_LABEL_I18N_KEYS_MAP: Record<TNegatedDisplayOperators, string> = {
  [EXTENDED_NEGATED_OPERATORS.NOT_EXACT]: "rich_filters.operators.is_not",
  [EXTENDED_NEGATED_OPERATORS.NOT_IN]: "rich_filters.operators.is_not_any_of",
} as const;

/**
 * Negated date operator labels for all date operators
 */
export const NEGATED_DATE_OPERATOR_LABELS_MAP: Record<never, string> = {} as const;
