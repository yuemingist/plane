/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { APIService } from "@/services/api.service";

export class ExportDownloadError extends Error {
  status?: number;
  code?: string;

  constructor(message: string, status?: number, code?: string) {
    super(message);
    this.name = "ExportDownloadError";
    this.status = status;
    this.code = code;
  }
}

export function extractFilenameFromContentDisposition(headerValue: string | undefined): string | undefined {
  if (!headerValue) return undefined;
  const utf8Match = /filename\*=UTF-8''([^;\s]+)/i.exec(headerValue);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].replaceAll('"', ""));
    } catch {
      return utf8Match[1].replaceAll('"', "");
    }
  }
  const quotedMatch = /filename="([^"]+)"/i.exec(headerValue);
  if (quotedMatch?.[1]) return quotedMatch[1];
  const bareMatch = /filename=([^;\s]+)/i.exec(headerValue);
  return bareMatch?.[1];
}

export async function triggerAuthenticatedExportDownload(
  service: Pick<APIService, "get">,
  url: string,
  fallbackFilename: string
): Promise<void> {
  try {
    const response = await service.get(url, {}, { responseType: "blob" });
    const blob = response.data instanceof Blob ? response.data : new Blob([response.data], { type: "application/zip" });
    const disposition =
      typeof response.headers?.["content-disposition"] === "string"
        ? response.headers["content-disposition"]
        : undefined;
    const filename = extractFilenameFromContentDisposition(disposition) ?? fallbackFilename;
    const objectUrl = window.URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    window.URL.revokeObjectURL(objectUrl);
    document.body.removeChild(link);
  } catch (error: unknown) {
    const candidate = error as {
      status?: number;
      response?: { status?: number; data?: unknown };
    };
    const status = candidate?.response?.status ?? candidate?.status;
    let code: string | undefined;
    let message = "Failed to download export";
    const data = candidate?.response?.data;
    if (data instanceof Blob && typeof data.text === "function") {
      try {
        const text = await data.text();
        const parsed = JSON.parse(text) as { code?: string; message?: string; detail?: string };
        code = parsed.code;
        message = parsed.message ?? parsed.detail ?? message;
      } catch {
        // Keep generic message if blob is not JSON
      }
    } else if (data && typeof data === "object") {
      const parsed = data as { code?: string; message?: string; detail?: string };
      code = parsed.code;
      message = parsed.message ?? parsed.detail ?? message;
    }
    throw new ExportDownloadError(message, status, code);
  }
}
