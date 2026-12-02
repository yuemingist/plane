/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
// ui
import { Button } from "@makeplane/propel/components/button";
import { useTranslation } from "@plane/i18n";
import type { IExportData } from "@plane/types";
// helpers
import { renderFormattedDate } from "@plane/utils";
import { ProjectExportService } from "@/services/project/project-export.service";
import {
  canDownloadExport,
  formatExportProviderLabel,
  getExportErrorMessage,
  isExportPendingStatus,
  isExportWithinExpiryWindow,
  notifyExportDownloadError,
} from "./export-utils";

const projectExportService = new ProjectExportService();

type Props = {
  service: IExportData;
  refreshing: boolean;
  onRefresh?: () => void;
};

export function SingleExport({ service, refreshing, onRefresh }: Props) {
  const { t } = useTranslation();
  const [isDownloading, setIsDownloading] = useState(false);

  const errorText = service.status === "failed" ? getExportErrorMessage(service.error_code, t) : undefined;
  const isExpired = service.status === "expired" || !isExportWithinExpiryWindow(service.created_at);
  const canDownload = canDownloadExport(service);
  const showReexportNotice = !isExportPendingStatus(service.status) && service.status === "completed" && !service.url;

  const handleDownload = async () => {
    if (!service.url || isDownloading) return;
    setIsDownloading(true);
    try {
      await projectExportService.downloadExport(service.url, `export-${service.id}.zip`);
    } catch (error) {
      notifyExportDownloadError(error, t);
      onRefresh?.();
    } finally {
      setIsDownloading(false);
    }
  };

  return (
    <div className="flex items-center justify-between gap-2 px-4 py-3">
      <div>
        <h4 className="flex items-center gap-2 text-body-xs-regular">
          <span>
            Export to <span className="font-medium">{formatExportProviderLabel(service.provider)}</span>{" "}
          </span>
          <span
            className={`rounded-sm px-2 py-0.5 text-caption-sm-regular capitalize ${
              service.status === "completed"
                ? "bg-success-subtle text-success-primary"
                : isExportPendingStatus(service.status)
                  ? "bg-yellow-500/20 text-yellow-500"
                  : service.status === "failed"
                    ? "bg-danger-subtle text-danger-primary"
                    : service.status === "expired"
                      ? "bg-orange-500/20 text-orange-500"
                      : ""
            }`}
          >
            {refreshing ? t("refreshing") : service.status}
          </span>
        </h4>
        {errorText && <p className="mt-1 text-caption-sm-regular text-danger-primary">{errorText}</p>}
        <div className="mt-2 flex items-center gap-2 text-caption-sm-regular text-secondary">
          <span>{renderFormattedDate(service.created_at)}</span>|
          <span>Exported by {service?.initiated_by_detail?.display_name}</span>
        </div>
      </div>
      {isExpired ? (
        <div className="text-caption-sm-regular text-danger-primary">
          {t("workspace_settings.settings.exports.expired")}
        </div>
      ) : canDownload ? (
        <div>
          <Button
            variant="primary"
            size="sm"
            stretch="full"
            loading={isDownloading}
            disabled={isDownloading}
            label={
              isDownloading
                ? `${t("workspace_settings.settings.exports.downloading")}...`
                : t("workspace_settings.settings.exports.download")
            }
            onClick={() => void handleDownload()}
          />
        </div>
      ) : showReexportNotice ? (
        <div className="text-caption-sm-regular text-tertiary">
          {t("workspace_settings.settings.exports.reexport_required")}
        </div>
      ) : null}
    </div>
  );
}
