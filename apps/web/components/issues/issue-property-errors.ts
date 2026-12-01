/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { IIssueProperty } from "@plane/types";

export type TRequiredPropertiesError = {
  message: string;
  propertyIds: string[];
  propertyNames: string[];
};

export function isPropertyRequired(property: Pick<IIssueProperty, "is_required" | "settings">): boolean {
  return Boolean(property.is_required || property.settings?.is_required);
}

export function parseRequiredPropertiesError(error: unknown): TRequiredPropertiesError | null {
  if (!error || typeof error !== "object") return null;
  const payload = ((error as { response?: { data?: unknown } })?.response?.data ?? error) as {
    error?: unknown;
    message?: unknown;
    detail?: unknown;
    properties?: unknown;
  };
  if (!payload || typeof payload !== "object") return null;

  const rawMessage =
    typeof payload.error === "string"
      ? payload.error
      : typeof payload.message === "string"
        ? payload.message
        : typeof payload.detail === "string"
          ? payload.detail
          : "";

  const rawProperties = Array.isArray(payload.properties) ? payload.properties : [];
  const isMissingRequiredMessage = rawMessage.toLowerCase().includes("required properties missing");
  if (!isMissingRequiredMessage && rawProperties.length === 0) return null;

  const propertyIds: string[] = [];
  const propertyNames: string[] = [];

  for (const item of rawProperties) {
    if (typeof item === "string" && item.trim()) {
      propertyIds.push(item);
      propertyNames.push(item);
    } else if (item && typeof item === "object") {
      const record = item as { id?: unknown; name?: unknown };
      if (typeof record.id === "string" && record.id.trim()) {
        propertyIds.push(record.id);
        propertyNames.push(typeof record.name === "string" && record.name.trim() ? record.name : record.id);
      } else if (typeof record.name === "string" && record.name.trim()) {
        propertyNames.push(record.name);
      }
    }
  }

  return {
    message: rawMessage || "Required properties missing",
    propertyIds,
    propertyNames,
  };
}

export function buildPropertyErrorMap(propertyIds: string[], message: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const id of propertyIds) {
    result[id] = message;
  }
  return result;
}

export function formatRequiredPropertiesAlert(
  propertyIds: string[],
  boundProperties: IIssueProperty[],
  fallbackNames: string[],
  heading: string
): string {
  const byId = new Map(boundProperties.map((property) => [property.id, property.name]));
  const labels =
    propertyIds.length > 0 ? propertyIds.map((id, index) => byId.get(id) ?? fallbackNames[index] ?? id) : fallbackNames;
  return labels.length > 0 ? `${heading}: ${labels.join(", ")}` : heading;
}
