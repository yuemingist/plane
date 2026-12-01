/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { sortBy } from "lodash-es";
import type { IIssueProperty, TIssueOrderByOptions, TIssuePropertyType } from "@plane/types";

export const MANUAL_ORDER_BY: TIssueOrderByOptions = "sort_order";
export const CUSTOM_PROPERTY_ORDER_PREFIX = "customproperty_";

export const SORTABLE_CUSTOM_PROPERTY_TYPES: ReadonlySet<TIssuePropertyType> = new Set(["text", "decimal", "date"]);

export const getOrderByField = (orderBy: TIssueOrderByOptions): string =>
  orderBy.startsWith("-") ? orderBy.slice(1) : orderBy;

export const isDescendingOrderBy = (orderBy: TIssueOrderByOptions): boolean => orderBy.startsWith("-");

export const buildCustomPropertyOrderKey = (
  propertyId: string,
  direction: "asc" | "desc" = "asc"
): TIssueOrderByOptions =>
  (direction === "desc"
    ? `-${CUSTOM_PROPERTY_ORDER_PREFIX}${propertyId}`
    : `${CUSTOM_PROPERTY_ORDER_PREFIX}${propertyId}`) as TIssueOrderByOptions;

export const isCustomPropertyOrderBy = (orderBy: string | undefined): boolean =>
  Boolean(orderBy && getOrderByField(orderBy as TIssueOrderByOptions).startsWith(CUSTOM_PROPERTY_ORDER_PREFIX));

export const getCustomPropertyIdFromOrderBy = (orderBy: string | undefined): string | null => {
  if (!orderBy) return null;
  const field = getOrderByField(orderBy as TIssueOrderByOptions);
  return field.startsWith(CUSTOM_PROPERTY_ORDER_PREFIX) ? field.slice(CUSTOM_PROPERTY_ORDER_PREFIX.length) : null;
};

export const isSortableBoundProperty = (property: IIssueProperty): boolean =>
  property.is_active &&
  SORTABLE_CUSTOM_PROPERTY_TYPES.has(property.property_type) &&
  (property.issue_type_bindings_count > 0 || (property.issue_type_bindings?.length ?? 0) > 0);

export const getSortableBoundProperties = (properties: IIssueProperty[] | undefined): IIssueProperty[] => {
  if (!properties || properties.length === 0) return [];
  return sortBy(properties.filter(isSortableBoundProperty), [(p) => p.sort_order, (p) => p.name.toLowerCase()]);
};

export const resolveOrderByFieldChange = (
  currentOrderBy: TIssueOrderByOptions | undefined,
  nextField: string,
  allowedFields: Set<string>
): TIssueOrderByOptions | null => {
  if (!allowedFields.has(nextField)) return null;
  const activeOrderBy = currentOrderBy ?? "-created_at";
  const isManual = activeOrderBy === MANUAL_ORDER_BY;
  const isDescending = isDescendingOrderBy(activeOrderBy);

  if (nextField === MANUAL_ORDER_BY || isManual) {
    return nextField as TIssueOrderByOptions;
  }
  return (isDescending ? `-${nextField}` : nextField) as TIssueOrderByOptions;
};

export const resolveOrderByDirectionChange = (activeField: string, direction: "asc" | "desc"): TIssueOrderByOptions =>
  (direction === "desc" ? `-${activeField}` : activeField) as TIssueOrderByOptions;
