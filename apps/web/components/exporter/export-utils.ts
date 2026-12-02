/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { setToast } from "@plane/blocks/toast";
import type { IExportData } from "@plane/types";
import { getDate } from "@plane/utils";
import { ExportDownloadError } from "@/helpers/export-download.helper";

export function formatExportProviderLabel(provider: string): string {
  switch (provider) {
    case "csv":
      return "CSV";
    case "xlsx":
      return "Excel";
    case "json":
      return "JSON";
    default:
      return provider.toUpperCase();
  }
}

export function isExportWithinExpiryWindow(createdAt: string): boolean {
  const currentDate = new Date();
  const expiryDate = getDate(createdAt);
  if (!expiryDate) return false;
  expiryDate.setDate(expiryDate.getDate() + 7);
  return expiryDate > currentDate;
}

export function canDownloadExport(row: Pick<IExportData, "status" | "url" | "created_at">): boolean {
  return row.status === "completed" && Boolean(row.url) && isExportWithinExpiryWindow(row.created_at);
}

export function isExportPendingStatus(status: string): boolean {
  return status === "queued" || status === "processing";
}

export function getExportBadgeVariant(status: string): "success" | "warning" | "danger" | "orange" | "neutral" {
  switch (status) {
    case "completed":
      return "success";
    case "queued":
    case "processing":
      return "warning";
    case "failed":
      return "danger";
    case "expired":
      return "orange";
    default:
      return "neutral";
  }
}

export function getExportErrorMessage(
  errorCode: string | undefined,
  t: (key: string, params?: Record<string, unknown>) => string
): string | undefined {
  if (!errorCode) return undefined;
  switch (errorCode) {
    case "scope_changed":
      return t("workspace_settings.settings.exports.errors.scope_changed");
    case "result_too_large":
      return t("workspace_settings.settings.exports.errors.result_too_large");
    default:
      return t("workspace_settings.settings.exports.errors.generic", { code: errorCode });
  }
}

export function notifyExportDownloadError(
  error: unknown,
  t: (key: string, params?: Record<string, unknown>) => string
): void {
  const status = error instanceof ExportDownloadError ? error.status : undefined;
  if (status === 409) {
    setToast({
      type: "error",
      title: t("error"),
      message: t("workspace_settings.settings.exports.download_errors.not_ready"),
    });
    return;
  }
  if (status === 410) {
    setToast({
      type: "error",
      title: t("error"),
      message: t("workspace_settings.settings.exports.download_errors.expired"),
    });
    return;
  }
  if (status === 404) {
    setToast({
      type: "error",
      title: t("error"),
      message: t("workspace_settings.settings.exports.download_errors.unavailable"),
    });
    return;
  }
  setToast({
    type: "error",
    title: t("error"),
    message: t("workspace_settings.settings.exports.download_errors.generic"),
  });
}
