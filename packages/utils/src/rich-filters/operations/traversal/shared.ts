/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

// plane imports
import type {
  TAllAvailableOperatorsForDisplay,
  TFilterExpression,
  TFilterProperty,
  TSupportedOperators,
} from "@plane/types";
import { getNegatedDisplayOperator } from "../../operators/shared";
import { isConditionNode, isGroupNode, isNotGroupNode } from "../../types/core";
import { getGroupChildren } from "../../types/shared";

const hasNotAncestor = <P extends TFilterProperty>(
  node: TFilterExpression<P>,
  targetId: string,
  insideNot: boolean = false
): boolean => {
  if (isConditionNode(node)) {
    return node.id === targetId && insideNot;
  }
  if (isGroupNode(node)) {
    const nextInsideNot = insideNot || isNotGroupNode(node);
    return getGroupChildren(node).some((child) => hasNotAncestor(child, targetId, nextInsideNot));
  }
  return false;
};

/**
 * Helper function to get the display operator for a condition.
 * This checks for NOT group context and applies negation if needed.
 * @param operator - The original operator
 * @param expression - The filter expression
 * @param conditionId - The ID of the condition
 * @returns The display operator (possibly negated)
 */
export const getDisplayOperator = <P extends TFilterProperty>(
  operator: TSupportedOperators,
  expression: TFilterExpression<P>,
  conditionId: string
): TAllAvailableOperatorsForDisplay => {
  if (hasNotAncestor(expression, conditionId)) {
    return getNegatedDisplayOperator(operator) ?? operator;
  }
  return operator;
};
