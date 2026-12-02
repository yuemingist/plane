/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useMemo, useState } from "react";
import useSWR from "swr";
import { Badge } from "@makeplane/propel/components/badge";
import { Button } from "@makeplane/propel/components/button";
import {
  Drawer,
  DrawerBody,
  DrawerHeader,
  DrawerHeaderActions,
  DrawerHeaderContent,
  DrawerPanel,
  DrawerTitle,
} from "@makeplane/propel/components/drawer";
import { useTranslation } from "@plane/i18n";
import type { TReportAxis, TReportFilterParams, TReportIssueRow } from "@plane/types";
import { generateWorkItemLink } from "@plane/utils";
import { useAppRouter } from "@/hooks/use-app-router";
import { reportWorkItemsPath, workspaceReportService } from "@/services/workspace-report.service";

export type TDrilldownSelection = {
  group_by: TReportAxis;
  bucket: string;
  bucketLabel: string;
  group_by2?: TReportAxis;
  bucket2?: string;
  bucket2Label?: string;
};

type Props = {
  workspaceSlug: string;
  filters: TReportFilterParams;
  selection: TDrilldownSelection | null;
  onClose: () => void;
};

export function ReportWorkItemsDrawer({ workspaceSlug, filters, selection, onClose }: Props) {
  const { t, currentLocale } = useTranslation();
  const router = useAppRouter();
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [cursorHistory, setCursorHistory] = useState<(string | undefined)[]>([]);

  const selectionKey = selection
    ? `${selection.group_by}:${selection.bucket}:${selection.group_by2 ?? ""}:${selection.bucket2 ?? ""}`
    : "";
  const filterKey = JSON.stringify(filters);

  useEffect(() => {
    setCursor(undefined);
    setCursorHistory([]);
  }, [selectionKey, filterKey]);

  const { data, error, mutate } = useSWR(
    selection ? [reportWorkItemsPath(workspaceSlug), selectionKey, filterKey, cursor ?? ""] : null,
    () =>
      workspaceReportService.getWorkItems(workspaceSlug, {
        ...filters,
        group_by: selection!.group_by,
        bucket: selection!.bucket,
        ...(selection!.group_by2 && selection!.bucket2 !== undefined
          ? { group_by2: selection!.group_by2, bucket2: selection!.bucket2 }
          : {}),
        per_page: 25,
        ...(cursor ? { cursor } : {}),
      })
  );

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

  return (
    <Drawer
      open={selection !== null}
      modal
      swipeDirection="right"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DrawerPanel variant="overlay" side="end" size="md" backdrop>
        <DrawerHeader>
          <DrawerHeaderContent>
            <DrawerTitle>{t("workspace_reports.drilldown_title")}</DrawerTitle>
            {selection && (
              <p className="text-body-sm-regular text-tertiary">
                {selection.bucketLabel}
                {selection.bucket2Label ? ` · ${selection.bucket2Label}` : ""}
              </p>
            )}
          </DrawerHeaderContent>
          <DrawerHeaderActions side="end">
            <Button variant="ghost" type="button" size="sm" stretch="auto" label={t("close")} onClick={onClose} />
          </DrawerHeaderActions>
        </DrawerHeader>
        <DrawerBody>
          {error ? (
            <div role="alert" className="flex flex-wrap items-center gap-3">
              <span>{t("common.something_went_wrong")}</span>
              <Button
                variant="secondary"
                type="button"
                size="sm"
                stretch="auto"
                label={t("common.retry")}
                onClick={() => void mutate()}
              />
            </div>
          ) : !data ? (
            <p role="status" className="text-body-sm-regular text-tertiary">
              {t("common.loading")}
            </p>
          ) : data.results.length === 0 ? (
            <p className="text-body-sm-regular text-tertiary">{t("workspace_reports.no_data")}</p>
          ) : (
            <div className="flex flex-col gap-4">
              <ul className="divide-y divide-subtle">
                {data.results.map((row) => (
                  <li key={row.id} className="flex flex-col gap-1 py-3">
                    <div className="flex items-start justify-between gap-2">
                      <a
                        href={`/${workspaceSlug}/browse/${row.identifier}/`}
                        className="text-body-sm-medium text-accent-primary hover:underline"
                        onClick={(event) => {
                          event.preventDefault();
                          openWorkItem(row);
                        }}
                      >
                        {row.identifier} {row.name}
                      </a>
                      {row.archived_at && <Badge size="sm" variant="neutral" label={t("workspace_reports.archived")} />}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-caption-sm-regular text-tertiary">
                      <span>{row.project_name}</span>
                      {row.state_name && <span>· {row.state_name}</span>}
                      <span>· {row.priority === "none" ? t("common.none") : t(`issue.priority.${row.priority}`)}</span>
                      <span>· {dateFormatter.format(new Date(row.created_at))}</span>
                    </div>
                  </li>
                ))}
              </ul>

              {(cursorHistory.length > 0 || data.next_cursor) && (
                <div className="flex items-center justify-end gap-2 border-t border-subtle pt-3">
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
            </div>
          )}
        </DrawerBody>
      </DrawerPanel>
    </Drawer>
  );
}
