/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useMemo } from "react";
import { Badge } from "@makeplane/propel/components/badge";
import { Button } from "@makeplane/propel/components/button";
import { useTranslation } from "@plane/i18n";
import type {
  T2DTableWidgetData,
  TCustomDashboardWidget,
  TCustomDashboardWorkItemTableColumn,
  TReportIssueRow,
  TWorkItemTableWidgetData,
} from "@plane/types";
import { generateWorkItemLink } from "@plane/utils";
import { useMember } from "@/hooks/store/use-member";
import { useAppRouter } from "@/hooks/use-app-router";
import { DEFAULT_WORK_ITEM_TABLE_COLUMNS, localizeDashboardBucket } from "../dashboard-helpers";

type TwoDTableWidget = Extract<TCustomDashboardWidget, { type: "2d_table" }>;
type WorkItemTableWidget = Extract<TCustomDashboardWidget, { type: "work_item_table" }>;

const cellKey = (rowKey: string | null, colKey: string | null) => `${rowKey ?? "__null__"}::${colKey ?? "__null__"}`;

export function TwoDTableWidgetView({ widget, data }: { widget: TwoDTableWidget; data: T2DTableWidgetData }) {
  const { t } = useTranslation();

  const cellValueMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const cell of data.cells) {
      map.set(cellKey(cell.row_key, cell.column_key), cell.value);
    }
    return map;
  }, [data.cells]);

  if (data.rows.length === 0 || data.columns.length === 0) {
    return (
      <div className="grid min-h-40 place-items-center text-body-xs-regular text-tertiary">
        {t("workspace_reports.no_data")}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between text-caption-sm-regular text-tertiary">
        <span>
          {t("custom_dashboards.total_label")}: <strong className="text-primary">{data.total_value}</strong>
        </span>
        {data.truncated && <span>{t("custom_dashboards.truncated_notice")}</span>}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-body-xs-regular">
          <thead>
            <tr className="border-b border-subtle text-tertiary">
              <th className="py-1.5 pr-3 font-medium">
                {t(`workspace_reports.axes.${widget.config.rows_by}`)} /{" "}
                {t(`workspace_reports.axes.${widget.config.columns_by}`)}
              </th>
              {data.columns.map((col) => (
                <th key={col.bucket.key ?? "__null__"} className="px-2 py-1.5 text-right font-medium">
                  {localizeDashboardBucket(widget.config.columns_by, col.bucket, t)}
                </th>
              ))}
              <th className="py-1.5 pl-2 text-right font-medium">{t("custom_dashboards.total_label")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-subtle">
            {data.rows.map((row) => (
              <tr key={row.bucket.key ?? "__null__"}>
                <td className="py-1.5 pr-3 font-medium text-primary">
                  {localizeDashboardBucket(widget.config.rows_by, row.bucket, t)}
                </td>
                {data.columns.map((col) => {
                  const val = cellValueMap.get(cellKey(row.bucket.key, col.bucket.key)) ?? 0;
                  return (
                    <td key={col.bucket.key ?? "__null__"} className="px-2 py-1.5 text-right text-primary tabular-nums">
                      {val}
                    </td>
                  );
                })}
                <td className="py-1.5 pl-2 text-right font-medium text-tertiary tabular-nums">{row.value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function WorkItemTableWidgetView({
  workspaceSlug,
  widget,
  data,
  hasPrevPage,
  onNextPage,
  onPrevPage,
}: {
  workspaceSlug: string;
  widget: WorkItemTableWidget;
  data: TWorkItemTableWidgetData;
  hasPrevPage: boolean;
  onNextPage: (cursor: string) => void;
  onPrevPage: () => void;
}) {
  const { t, currentLocale } = useTranslation();
  const router = useAppRouter();
  const { getUserDetails } = useMember();

  const columns: TCustomDashboardWorkItemTableColumn[] =
    widget.config.columns && widget.config.columns.length > 0 ? widget.config.columns : DEFAULT_WORK_ITEM_TABLE_COLUMNS;

  const dateFormatter = useMemo(() => new Intl.DateTimeFormat(currentLocale, { dateStyle: "medium" }), [currentLocale]);

  const openWorkItem = (row: TReportIssueRow) => {
    const lastDash = row.identifier.lastIndexOf("-");
    const href =
      lastDash > 0
        ? generateWorkItemLink({
            workspaceSlug,
            projectId: row.project_id,
            issueId: row.id,
            projectIdentifier: row.identifier.slice(0, lastDash),
            sequenceId: row.identifier.slice(lastDash + 1),
          })
        : `/${workspaceSlug}/projects/${row.project_id}/issues/${row.id}/`;
    router.push(href);
  };

  const renderCell = (row: TReportIssueRow, column: TCustomDashboardWorkItemTableColumn) => {
    switch (column) {
      case "project":
        return row.project_name;
      case "state":
        return row.state_name ?? t("common.none");
      case "state_group":
        return row.state_group === "unassigned" ? t("common.none") : t(`workspace_projects.state.${row.state_group}`);
      case "priority":
        return row.priority === "none" ? t("common.none") : t(`issue.priority.${row.priority}`);
      case "assignees":
        if (row.assignee_ids.length === 0) return t("custom_dashboards.unassigned_bucket");
        return row.assignee_ids.map((id) => getUserDetails(id)?.display_name || id).join(", ");
      case "created_at":
        return dateFormatter.format(new Date(row.created_at));
      case "target_date":
        return row.target_date ? dateFormatter.format(new Date(row.target_date)) : "—";
    }
  };

  if (data.results.length === 0) {
    return (
      <div className="grid min-h-40 place-items-center text-body-xs-regular text-tertiary">
        {t("workspace_reports.no_data")}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-body-xs-regular">
          <thead>
            <tr className="border-b border-subtle text-tertiary">
              <th className="py-1.5 pr-3 font-medium">{t("custom_dashboards.columns.work_item")}</th>
              {columns.map((column) => (
                <th key={column} className="px-2 py-1.5 font-medium">
                  {t(`custom_dashboards.table_columns.${column}`)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-subtle">
            {data.results.map((row) => (
              <tr key={row.id}>
                <td className="py-2 pr-3">
                  <div className="flex items-center gap-1.5">
                    <a
                      href={`/${workspaceSlug}/browse/${row.identifier}/`}
                      className="font-medium text-accent-primary hover:underline"
                      onClick={(event) => {
                        event.preventDefault();
                        openWorkItem(row);
                      }}
                    >
                      {row.identifier} {row.name}
                    </a>
                    {row.archived_at && <Badge size="sm" variant="neutral" label={t("workspace_reports.archived")} />}
                  </div>
                </td>
                {columns.map((column) => (
                  <td key={column} className="px-2 py-2 text-secondary">
                    {renderCell(row, column)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {(hasPrevPage || data.next_cursor) && (
        <div className="flex items-center justify-end gap-2">
          <Button
            variant="secondary"
            type="button"
            size="sm"
            stretch="auto"
            disabled={!hasPrevPage}
            onClick={onPrevPage}
            label={t("custom_dashboards.actions.previous")}
          />
          <Button
            variant="secondary"
            type="button"
            size="sm"
            stretch="auto"
            disabled={!data.next_cursor}
            onClick={() => data.next_cursor && onNextPage(data.next_cursor)}
            label={t("next")}
          />
        </div>
      )}
    </div>
  );
}
