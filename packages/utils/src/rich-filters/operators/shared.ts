/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { TAllAvailableOperatorsForDisplay, TSupportedOperators } from "@plane/types";
import { COLLECTION_OPERATOR, EQUALITY_OPERATOR, EXTENDED_NEGATED_OPERATORS } from "@plane/types";

/**
 * Result type for operator conversion
 */
export type TOperatorForPayload = {
  operator: TSupportedOperators;
  isNegation: boolean;
};

/**
 * Converts a display operator to the format needed for supported by filter expression condition.
 * @param displayOperator - The operator from the UI
 * @returns Object with supported operator and negation flag
 */
export const getOperatorForPayload = (displayOperator: TAllAvailableOperatorsForDisplay): TOperatorForPayload => {
  switch (displayOperator) {
    case EXTENDED_NEGATED_OPERATORS.NOT_EXACT:
      return { operator: EQUALITY_OPERATOR.EXACT, isNegation: true };
    case EXTENDED_NEGATED_OPERATORS.NOT_IN:
      return { operator: COLLECTION_OPERATOR.IN, isNegation: true };
    default:
      return { operator: displayOperator, isNegation: false };
  }
};

/**
 * Maps a positive display/supported operator to its negated display equivalent when supported.
 */
export const getNegatedDisplayOperator = (
  operator: TAllAvailableOperatorsForDisplay
): TAllAvailableOperatorsForDisplay | undefined => {
  switch (operator) {
    case EQUALITY_OPERATOR.EXACT:
      return EXTENDED_NEGATED_OPERATORS.NOT_EXACT;
    case COLLECTION_OPERATOR.IN:
      return EXTENDED_NEGATED_OPERATORS.NOT_IN;
    default:
      return undefined;
  }
};
