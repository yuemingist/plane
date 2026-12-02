/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { Avatar } from "@makeplane/propel/components/avatar";
import { Badge } from "@makeplane/propel/components/badge";
import { Button } from "@makeplane/propel/components/button";
import { Icon } from "@makeplane/propel/components/icon";
import { DownloadOutline } from "@makeplane/propel/icons";
import { useTranslation } from "@plane/i18n";
import type { IExportData } from "@plane/types";
import { getFileURL, renderFormattedDate } from "@plane/utils";
import type { DataTableColumn } from "@/components/common/data-table";
import {
  canDownloadExport,
  formatExportProviderLabel,
  getExportBadgeVariant,
  getExportErrorMessage,
  isExportPendingStatus,
  isExportWithinExpiryWindow,
} from "./export-utils";

type RowData = IExportData;

type UseExportColumnsOptions = {
  downloadingId?: string | null;
  onDownload: (rowData: RowData) => void;
};

export const useExportColumns = ({
  downloadingId,
  onDownload,
}: UseExportColumnsOptions): DataTableColumn<RowData>[] => {
  const { t } = useTranslation();

  return [
    {
      key: "Exported By",
      content: "Exported By",
      tdRender: (rowData: RowData) => {
        const { avatar_url, display_name } = rowData.initiated_by_detail;
        return (
          <div className="flex items-center gap-x-2">
            <Avatar
              size="2xs"
              src={avatar_url && avatar_url.trim() !== "" ? getFileURL(avatar_url) : undefined}
              alt={display_name || "?"}
              fallback={<span className="capitalize">{(display_name || "?")[0]}</span>}
            />
            <div>{display_name}</div>
          </div>
        );
      },
    },
    {
      key: "Exported On",
      content: "Exported On",
      tdRender: (rowData: RowData) => <span>{renderFormattedDate(rowData.created_at)}</span>,
    },
    {
      key: "Exported projects",
      content: "Exported projects",
      tdRender: (rowData: RowData) => <div className="text-body-xs-regular">{rowData.project.length} project(s)</div>,
    },
    {
      key: "Format",
      content: "Format",
      tdRender: (rowData: RowData) => (
        <span className="text-body-xs-regular">{formatExportProviderLabel(rowData.provider)}</span>
      ),
    },
    {
      key: "Status",
      content: "Status",
      tdRender: (rowData: RowData) => {
        const errorText = rowData.status === "failed" ? getExportErrorMessage(rowData.error_code, t) : undefined;
        return (
          <div className="flex flex-col gap-1">
            <Badge
              size="sm"
              variant={getExportBadgeVariant(rowData.status)}
              render={<span className="capitalize" />}
              label={rowData.status}
            />
            {errorText && <span className="text-caption-sm-regular text-danger-primary">{errorText}</span>}
          </div>
        );
      },
    },
    {
      key: "Download",
      content: "Download",
      tdRender: (rowData: RowData) => {
        if (isExportPendingStatus(rowData.status) || rowData.status === "failed") {
          return <span>-</span>;
        }
        if (rowData.status === "expired" || !isExportWithinExpiryWindow(rowData.created_at)) {
          return (
            <div className="text-caption-sm-regular text-danger-primary">
              {t("workspace_settings.settings.exports.expired")}
            </div>
          );
        }
        if (!canDownloadExport(rowData)) {
          return (
            <div className="text-caption-sm-regular text-tertiary">
              {t("workspace_settings.settings.exports.reexport_required")}
            </div>
          );
        }
        return (
          <div className="flex flex-col">
            <Button
              variant="primary"
              size="md"
              stretch="auto"
              loading={downloadingId === rowData.id}
              disabled={downloadingId === rowData.id}
              icon={<Icon icon={DownloadOutline} />}
              label={t("workspace_settings.settings.exports.download")}
              onClick={() => onDownload(rowData)}
            />
          </div>
        );
      },
    },
  ];
};
