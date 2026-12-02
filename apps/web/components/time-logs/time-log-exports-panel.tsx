/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useEffect, useState } from "react";
import useSWR from "swr";
import { DownloadOutline, RefreshOutline } from "@makeplane/propel/icons";
import { Badge } from "@makeplane/propel/components/badge";
import { Button } from "@makeplane/propel/components/button";
import { Icon } from "@makeplane/propel/components/icon";
import { TIME_LOG_EXPORTS_LIST } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import type { IExportData } from "@plane/types";
import { renderFormattedDate } from "@plane/utils";
import {
  canDownloadExport,
  formatExportProviderLabel,
  getExportBadgeVariant,
  getExportErrorMessage,
  isExportPendingStatus,
  isExportWithinExpiryWindow,
  notifyExportDownloadError,
} from "@/components/exporter/export-utils";
import { issueTimeLogService, workspaceTimeLogExportDownloadPath } from "@/services/issue/issue-time-log.service";

type Props = {
  workspaceSlug: string;
  projectId?: string;
  refreshTrigger?: number;
};

export function TimeLogExportsPanel({ workspaceSlug, projectId, refreshTrigger }: Props) {
  const { t } = useTranslation();
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [cursorHistory, setCursorHistory] = useState<(string | undefined)[]>([]);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const swrKey = workspaceSlug
    ? [TIME_LOG_EXPORTS_LIST(workspaceSlug, projectId, cursor ?? "", "10"), refreshTrigger ?? 0]
    : null;

  const { data, error, mutate } = useSWR(swrKey, () =>
    issueTimeLogService.listExports(workspaceSlug, {
      ...(projectId ? { project_id: projectId } : {}),
      per_page: 10,
      ...(cursor ? { cursor } : {}),
    })
  );

  const handleRefresh = useCallback(async () => {
    setIsRefreshing(true);
    try {
      await mutate();
    } finally {
      setIsRefreshing(false);
    }
  }, [mutate]);

  useEffect(() => {
    const hasPending = Boolean(data?.results?.some((item) => isExportPendingStatus(item.status)));
    if (!hasPending) return;
    const interval = setInterval(() => {
      void mutate();
    }, 3000);
    return () => clearInterval(interval);
  }, [data, mutate]);

  const handleDownload = async (row: IExportData) => {
    if (!row.url || isExportPendingStatus(row.status)) return;
    setDownloadingId(row.id);
    try {
      const target = row.url || workspaceTimeLogExportDownloadPath(workspaceSlug, row.id);
      await issueTimeLogService.downloadExport(target, `time-logs-${row.id}.zip`);
    } catch (downloadError) {
      notifyExportDownloadError(downloadError, t);
      void mutate();
    } finally {
      setDownloadingId(null);
    }
  };

  if (!error && (!data || data.results.length === 0) && !cursor) {
    return null;
  }

  return (
    <section className="flex min-w-0 flex-col gap-3 rounded-lg border border-subtle bg-surface-1 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-body-md-semibold">{t("project_time_logs.export_history")}</h2>
        <Button
          type="button"
          variant="tertiary"
          size="sm"
          stretch="auto"
          icon={<Icon icon={<RefreshOutline className={isRefreshing ? "animate-spin" : ""} />} />}
          label={isRefreshing ? t("refreshing") : t("refresh_status")}
          onClick={() => void handleRefresh()}
        />
      </div>

      {error ? (
        <div role="alert" className="flex items-center gap-3 text-body-sm-regular text-danger-primary">
          <span>{t("common.something_went_wrong")}</span>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            stretch="auto"
            label={t("common.retry")}
            onClick={() => void mutate()}
          />
        </div>
      ) : !data ? (
        <div className="h-24 animate-pulse rounded-md bg-layer-1" />
      ) : (
        <>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-body-sm-regular">
              <thead>
                <tr className="border-b border-subtle text-tertiary">
                  <th className="py-2 pr-4 font-medium">{t("date")}</th>
                  <th className="py-2 pr-4 font-medium">{t("workspace_settings.settings.exports.format")}</th>
                  <th className="py-2 pr-4 font-medium">{t("workspace_settings.settings.exports.status")}</th>
                  <th className="py-2 text-right font-medium">{t("workspace_settings.settings.exports.download")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-subtle">
                {data.results.map((row) => {
                  const errorText = row.status === "failed" ? getExportErrorMessage(row.error_code, t) : undefined;
                  const expired = row.status === "expired" || !isExportWithinExpiryWindow(row.created_at);
                  const downloadable = canDownloadExport(row);
                  const reexportRequired = !isExportPendingStatus(row.status) && row.status === "completed" && !row.url;

                  return (
                    <tr key={row.id}>
                      <td className="py-2.5 pr-4 whitespace-nowrap text-secondary">
                        {renderFormattedDate(row.created_at)}
                      </td>
                      <td className="py-2.5 pr-4 whitespace-nowrap text-primary">
                        {formatExportProviderLabel(row.provider)}
                      </td>
                      <td className="py-2.5 pr-4">
                        <div className="flex flex-col gap-1">
                          <Badge
                            size="sm"
                            variant={getExportBadgeVariant(row.status)}
                            render={<span className="capitalize" />}
                            label={row.status}
                          />
                          {errorText && (
                            <span className="text-caption-sm-regular text-danger-primary">{errorText}</span>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 text-right whitespace-nowrap">
                        {isExportPendingStatus(row.status) || row.status === "failed" ? (
                          <span className="text-tertiary">-</span>
                        ) : expired ? (
                          <span className="text-caption-sm-regular text-danger-primary">
                            {t("workspace_settings.settings.exports.expired")}
                          </span>
                        ) : downloadable ? (
                          <Button
                            type="button"
                            variant="primary"
                            size="sm"
                            stretch="auto"
                            loading={downloadingId === row.id}
                            disabled={downloadingId === row.id}
                            icon={<Icon icon={DownloadOutline} />}
                            label={t("workspace_settings.settings.exports.download")}
                            onClick={() => void handleDownload(row)}
                          />
                        ) : reexportRequired ? (
                          <span className="text-caption-sm-regular text-tertiary">
                            {t("workspace_settings.settings.exports.reexport_required")}
                          </span>
                        ) : (
                          <span className="text-tertiary">-</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {(cursorHistory.length > 0 || data.next_cursor) && (
            <div className="flex items-center justify-end gap-2">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                stretch="auto"
                disabled={cursorHistory.length === 0}
                label={t("aria_labels.pagination.previous_page")}
                onClick={() => {
                  const prev = cursorHistory[cursorHistory.length - 1];
                  setCursorHistory((list) => list.slice(0, -1));
                  setCursor(prev);
                }}
              />
              <Button
                type="button"
                size="sm"
                variant="secondary"
                stretch="auto"
                disabled={!data.next_cursor}
                label={t("aria_labels.pagination.next_page")}
                onClick={() => {
                  if (!data.next_cursor) return;
                  setCursorHistory((list) => [...list, cursor]);
                  setCursor(data.next_cursor);
                }}
              />
            </div>
          )}
        </>
      )}
    </section>
  );
}
