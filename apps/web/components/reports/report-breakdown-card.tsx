/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useMemo, useState } from "react";
import useSWR from "swr";
import { Button } from "@makeplane/propel/components/button";
import { useTranslation } from "@plane/i18n";
import type { TReportAxis, TReportFilterParams } from "@plane/types";
import { reportBreakdownPath, workspaceReportService } from "@/services/workspace-report.service";
import {
  REPORT_AXES,
  buildBreakdownChartPoints,
  buildBreakdownMatrix,
  formatReportBucketLabel,
  toBreakdownDrilldownKey,
} from "./chart-data";
import { ReportChart } from "./report-chart";
import type { TDrilldownSelection } from "./report-work-items-drawer";

type Props = {
  workspaceSlug: string;
  filters: TReportFilterParams;
  onSelectBucket: (selection: TDrilldownSelection) => void;
};

const fieldClass = "rounded-md border border-subtle bg-surface-1 px-2 py-1.5 text-primary";

function isQueryTooLargeError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { response?: { data?: { code?: string } }; code?: string };
  return candidate.response?.data?.code === "query_too_large" || candidate.code === "query_too_large";
}

export function ReportBreakdownCard({ workspaceSlug, filters, onSelectBucket }: Props) {
  const { t } = useTranslation();
  const [groupBy, setGroupBy] = useState<TReportAxis>("project");
  const [groupBy2, setGroupBy2] = useState<TReportAxis | "">("");
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [cursorHistory, setCursorHistory] = useState<(string | undefined)[]>([]);

  const filterKey = JSON.stringify(filters);

  useEffect(() => {
    setCursor(undefined);
    setCursorHistory([]);
  }, [groupBy, groupBy2, filterKey]);

  const { data, error, mutate } = useSWR(
    [reportBreakdownPath(workspaceSlug), groupBy, groupBy2, filterKey, cursor ?? ""],
    () =>
      workspaceReportService.getBreakdown(workspaceSlug, {
        ...filters,
        group_by: groupBy,
        ...(groupBy2 ? { group_by2: groupBy2 } : {}),
        per_page: 25,
        ...(cursor ? { cursor } : {}),
      })
  );

  const axisLabel = (axis: TReportAxis) => t(`workspace_reports.axes.${axis}`);
  const secondaryAxes = useMemo(() => REPORT_AXES.filter((axis) => axis !== groupBy), [groupBy]);

  const chartPoints = useMemo(() => {
    if (!data || data.group_by2) return [];
    return buildBreakdownChartPoints(data.results, data.group_by, t);
  }, [data, t]);

  const matrix = useMemo(() => {
    if (!data || !data.group_by2) return null;
    return buildBreakdownMatrix(data.results);
  }, [data]);

  return (
    <section className="flex min-w-0 flex-col gap-4 rounded-lg border border-subtle bg-surface-1 p-4 lg:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-body-md-semibold">{t("workspace_reports.breakdown_title")}</h2>
          {data && (
            <span className="text-body-sm-regular text-tertiary">
              {t("workspace_reports.total_work_items", { count: data.total_count })}
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3 text-body-sm-regular">
          <label className="flex items-center gap-2">
            <span className="text-secondary">{t("workspace_reports.group_by")}</span>
            <select
              className={fieldClass}
              aria-label={t("workspace_reports.group_by")}
              value={groupBy}
              onChange={(event) => {
                const nextAxis = event.target.value as TReportAxis;
                setGroupBy(nextAxis);
                if (groupBy2 === nextAxis) setGroupBy2("");
              }}
            >
              {REPORT_AXES.map((axis) => (
                <option key={axis} value={axis}>
                  {axisLabel(axis)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2">
            <span className="text-secondary">{t("workspace_reports.group_by2")}</span>
            <select
              className={fieldClass}
              aria-label={t("workspace_reports.group_by2")}
              value={groupBy2}
              onChange={(event) => setGroupBy2((event.target.value || "") as TReportAxis | "")}
            >
              <option value="">{t("common.none")}</option>
              {secondaryAxes.map((axis) => (
                <option key={axis} value={axis}>
                  {axisLabel(axis)}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {error ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-body-sm-regular">
          <span>
            {isQueryTooLargeError(error) ? t("workspace_reports.query_too_large") : t("common.something_went_wrong")}
          </span>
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
        <div className="h-56 animate-pulse rounded-md bg-layer-1" aria-hidden="true" />
      ) : data.results.length === 0 ? (
        <div className="grid min-h-40 place-items-center rounded-md border border-dashed border-subtle p-4 text-center text-body-sm-regular text-tertiary">
          {t("workspace_reports.no_data")}
        </div>
      ) : data.group_by2 && matrix ? (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-body-sm-regular">
            <thead>
              <tr className="border-b border-subtle text-tertiary">
                <th className="py-2 pr-4 font-medium">
                  {axisLabel(data.group_by)} \ {axisLabel(data.group_by2)}
                </th>
                {matrix.cols.map((col) => (
                  <th key={col.key} className="px-3 py-2 text-right font-medium">
                    {formatReportBucketLabel(data.group_by2!, col.bucket, t)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-subtle">
              {matrix.rows.map((row) => {
                const rowLabel = formatReportBucketLabel(data.group_by, row.bucket, t);
                return (
                  <tr key={row.key}>
                    <td className="py-2 pr-4 font-medium text-primary">{rowLabel}</td>
                    {matrix.cols.map((col) => {
                      const count = matrix.getCount(row.key, col.key);
                      const colLabel = formatReportBucketLabel(data.group_by2!, col.bucket, t);
                      return (
                        <td key={col.key} className="px-3 py-2 text-right">
                          {count > 0 ? (
                            <button
                              type="button"
                              className="rounded px-2 py-0.5 font-medium text-accent-primary hover:bg-layer-1 hover:underline"
                              onClick={() =>
                                onSelectBucket({
                                  group_by: data.group_by,
                                  bucket: row.key,
                                  bucketLabel: rowLabel,
                                  group_by2: data.group_by2!,
                                  bucket2: col.key,
                                  bucket2Label: colLabel,
                                })
                              }
                            >
                              {count}
                            </button>
                          ) : (
                            <span className="text-tertiary">0</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <ReportChart
            data={chartPoints}
            horizontal
            onPointClick={(point) =>
              onSelectBucket({
                group_by: data.group_by,
                bucket: point.id,
                bucketLabel: point.label,
              })
            }
          />
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-body-sm-regular">
              <thead>
                <tr className="border-b border-subtle text-tertiary">
                  <th className="py-2 pr-4 font-medium">{axisLabel(data.group_by)}</th>
                  <th className="py-2 text-right font-medium">{t("workspace_reports.item_count")}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-subtle">
                {data.results.map((item) => {
                  const key = toBreakdownDrilldownKey(item.bucket);
                  const label = formatReportBucketLabel(data.group_by, item.bucket, t);
                  return (
                    <tr key={key}>
                      <td className="py-2 pr-4 text-primary">{label}</td>
                      <td className="py-2 text-right">
                        <button
                          type="button"
                          className="rounded px-2 py-0.5 font-medium text-accent-primary hover:bg-layer-1 hover:underline"
                          onClick={() =>
                            onSelectBucket({
                              group_by: data.group_by,
                              bucket: key,
                              bucketLabel: label,
                            })
                          }
                        >
                          {item.count}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {data && (cursorHistory.length > 0 || data.next_cursor) && (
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
    </section>
  );
}
