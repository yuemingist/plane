/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { observer } from "mobx-react";
import useSWR, { useSWRConfig } from "swr";
import { Button } from "@makeplane/propel/components/button";
import { DateRangeSelect } from "@plane/blocks/property-select";
import type { DateRangeValue } from "@plane/blocks/property-select";
import { setToast } from "@plane/blocks/toast";
import { EUserPermissions, EUserPermissionsLevel } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import type { TIssueTimeLogRow, TIssueTimeLogUpdateInput, TTimeLogGroupBy } from "@plane/types";
import { generateWorkItemLink } from "@plane/utils";
import { MemberSelect } from "@/components/dropdowns/member/member-select";
import { ReportChart } from "@/components/reports/report-chart";
import { useAppRouter } from "@/hooks/use-app-router";
import { useUser, useUserPermissions } from "@/hooks/store/user";
import { issueTimeLogService, issueTimeLogsPath } from "@/services/issue/issue-time-log.service";
import {
  aggregateSummaryBucketsToChartData,
  formatTimeLogDuration,
  getDefaultTimeLogDateRange,
  toApiTimeLogDateRange,
} from "./project-time-logs.utils";
import { TimeLogEditDialog } from "./time-log-edit-dialog";
import { TimeLogExportsPanel } from "./time-log-exports-panel";

type Props = {
  workspaceSlug: string;
  projectId?: string;
  projectIds?: string[];
  isTimeTrackingEnabled?: boolean;
  controlledDateRange?: DateRangeValue;
  hideDateFilter?: boolean;
  hideHeaderTitle?: boolean;
};

export const TimeLogsExplorer = observer(function TimeLogsExplorer({
  workspaceSlug,
  projectId,
  projectIds,
  isTimeTrackingEnabled = true,
  controlledDateRange,
  hideDateFilter = false,
  hideHeaderTitle = false,
}: Props) {
  const { t, currentLocale } = useTranslation();
  const router = useAppRouter();
  const { mutate: globalMutate } = useSWRConfig();
  const { data: currentUser } = useUser();
  const { allowPermissions } = useUserPermissions();

  const [localDateRange, setLocalDateRange] = useState<DateRangeValue>(() => getDefaultTimeLogDateRange(30));
  const [selectedMemberIds, setSelectedMemberIds] = useState<string[]>([]);
  const [grouping, setGrouping] = useState<TTimeLogGroupBy>("member");
  const [cursor, setCursor] = useState<string | undefined>(undefined);
  const [cursorHistory, setCursorHistory] = useState<(string | undefined)[]>([]);
  const [editingEntry, setEditingEntry] = useState<TIssueTimeLogRow | null>(null);
  const [isSavingEdit, setIsSavingEdit] = useState(false);
  const [exportingProvider, setExportingProvider] = useState<"csv" | "xlsx" | null>(null);
  const [exportsRefreshTrigger, setExportsRefreshTrigger] = useState(0);

  const activeDateRange = controlledDateRange ?? localDateRange;
  const { date_from, date_to } = useMemo(() => toApiTimeLogDateRange(activeDateRange), [activeDateRange]);
  const memberIdsKey = selectedMemberIds.join(",");
  const projectIdsKey = (projectIds ?? []).join(",");

  // Reset pagination whenever filters change.
  useEffect(() => {
    setCursor(undefined);
    setCursorHistory([]);
  }, [projectId, projectIdsKey, memberIdsKey, date_from, date_to]);

  const isAdmin = projectId
    ? allowPermissions([EUserPermissions.ADMIN], EUserPermissionsLevel.PROJECT, workspaceSlug, projectId)
    : false;
  const isProjectMemberOrAdmin = projectId
    ? allowPermissions(
        [EUserPermissions.ADMIN, EUserPermissions.MEMBER],
        EUserPermissionsLevel.PROJECT,
        workspaceSlug,
        projectId
      )
    : false;

  const filterParams = useMemo(
    () => ({
      ...(date_from ? { date_from } : {}),
      ...(date_to ? { date_to } : {}),
      ...(selectedMemberIds.length > 0 ? { member_ids: selectedMemberIds } : {}),
      ...(!projectId && projectIds && projectIds.length > 0 ? { project_ids: projectIds } : {}),
    }),
    [date_from, date_to, selectedMemberIds, projectId, projectIds]
  );

  const entriesKey =
    workspaceSlug && (projectId || projectId === undefined)
      ? [
          projectId ? "PROJECT_TIME_LOGS" : "WORKSPACE_TIME_LOGS",
          workspaceSlug,
          projectId ?? projectIdsKey,
          date_from ?? "",
          date_to ?? "",
          memberIdsKey,
          cursor ?? "",
        ]
      : null;

  const summaryKey = workspaceSlug
    ? [
        projectId ? "PROJECT_TIME_LOG_SUMMARY" : "WORKSPACE_TIME_LOG_SUMMARY",
        workspaceSlug,
        projectId ?? projectIdsKey,
        date_from ?? "",
        date_to ?? "",
        memberIdsKey,
        grouping,
      ]
    : null;

  const {
    data: entriesPage,
    error: entriesError,
    isLoading: isEntriesLoading,
    mutate: mutateEntries,
  } = useSWR(entriesKey, () =>
    projectId
      ? issueTimeLogService.listProjectEntries(workspaceSlug, projectId, {
          ...filterParams,
          ...(cursor ? { cursor } : {}),
        })
      : issueTimeLogService.listWorkspaceEntries(workspaceSlug, {
          ...filterParams,
          ...(cursor ? { cursor } : {}),
        })
  );

  const {
    data: summaryData,
    error: summaryError,
    isLoading: isSummaryLoading,
    mutate: mutateSummary,
  } = useSWR(summaryKey, () =>
    projectId
      ? issueTimeLogService.getProjectSummary(workspaceSlug, projectId, {
          ...filterParams,
          group_by: grouping,
        })
      : issueTimeLogService.getWorkspaceSummary(workspaceSlug, {
          ...filterParams,
          group_by: grouping,
        })
  );

  const entryDateFormatter = useMemo(
    () => new Intl.DateTimeFormat(currentLocale, { dateStyle: "medium", timeZone: "UTC" }),
    [currentLocale]
  );
  const axisDateFormatter = useMemo(
    () => new Intl.DateTimeFormat(currentLocale, { month: "short", day: "numeric", timeZone: "UTC" }),
    [currentLocale]
  );

  const formatDuration = useCallback(
    (totalMinutes: number) => formatTimeLogDuration(totalMinutes, currentLocale),
    [currentLocale]
  );

  const entries = entriesPage?.results ?? [];
  const summaryBuckets = useMemo(() => summaryData?.buckets?.results ?? [], [summaryData]);
  const totalMinutes = summaryData?.total_minutes ?? 0;
  const totalEntries = summaryData?.total_entries ?? 0;

  const dayChartData = useMemo(
    () =>
      grouping === "day"
        ? aggregateSummaryBucketsToChartData(summaryBuckets, (date) => {
            const parsed = new Date(date);
            return Number.isNaN(parsed.getTime()) ? date : axisDateFormatter.format(parsed);
          })
        : [],
    [grouping, summaryBuckets, axisDateFormatter]
  );

  const canEditEntry = useCallback(
    (entry: TIssueTimeLogRow) =>
      Boolean(
        projectId &&
        isTimeTrackingEnabled &&
        (isAdmin || (isProjectMemberOrAdmin && !!currentUser && entry.created_by === currentUser.id))
      ),
    [projectId, isTimeTrackingEnabled, isAdmin, isProjectMemberOrAdmin, currentUser]
  );

  const handleSaveEdit = async (entry: TIssueTimeLogRow, payload: TIssueTimeLogUpdateInput) => {
    setIsSavingEdit(true);
    try {
      const path = issueTimeLogsPath(workspaceSlug, entry.project_id, entry.issue_id);
      await issueTimeLogService.update(path, entry.id, payload);
      setEditingEntry(null);
      await Promise.all([
        mutateEntries(),
        mutateSummary(),
        globalMutate(path),
        globalMutate(
          (key) => Array.isArray(key) && (key[0] === "WORKSPACE_TIME_LOGS" || key[0] === "WORKSPACE_TIME_LOG_SUMMARY")
        ),
      ]);
      setToast({
        type: "success",
        title: t("success"),
        message: t("project_time_logs.edit_success"),
      });
    } finally {
      setIsSavingEdit(false);
    }
  };

  const handleQueueExport = async (provider: "csv" | "xlsx") => {
    if (exportingProvider) return;
    setExportingProvider(provider);
    try {
      const targetProjectIds = projectId ? [projectId] : projectIds && projectIds.length > 0 ? projectIds : undefined;
      await issueTimeLogService.createExport(workspaceSlug, {
        provider,
        ...(targetProjectIds ? { project_ids: targetProjectIds } : {}),
        ...(selectedMemberIds.length > 0 ? { member_ids: selectedMemberIds } : {}),
        ...(date_from ? { date_from } : {}),
        ...(date_to ? { date_to } : {}),
        locale: currentLocale?.startsWith("zh") ? "zh-CN" : "en",
      });
      setExportsRefreshTrigger((prev) => prev + 1);
      setToast({
        type: "success",
        title: t("workspace_settings.settings.exports.modal.toasts.success.title"),
        message: t("project_time_logs.export_queued", {
          format: provider === "xlsx" ? "Excel" : "CSV",
        }),
      });
    } catch (error: unknown) {
      const message =
        error && typeof error === "object" && "message" in error && typeof error.message === "string"
          ? error.message
          : t("common.something_went_wrong");
      setToast({
        type: "error",
        title: t("error"),
        message,
      });
    } finally {
      setExportingProvider(null);
    }
  };

  const hasError = Boolean(entriesError || summaryError);
  const isInitialLoading = (isEntriesLoading && !entriesPage) || (isSummaryLoading && !summaryData);
  const hasAnyColumnForProject = !projectId;
  const groupingOptions: TTimeLogGroupBy[] = projectId ? ["member", "day"] : ["member", "day", "project"];

  return (
    <div className="flex flex-col gap-5 text-primary">
      <div className="flex flex-wrap items-end justify-between gap-3">
        {!hideHeaderTitle && (
          <h1 className="text-h4-semibold">
            {projectId ? t("project_time_logs.title") : t("workspace_reports.time_logs_title")}
          </h1>
        )}
        <div className="flex flex-wrap items-center gap-3 text-body-sm-regular">
          {!hideDateFilter && (
            <div className="flex items-center gap-2">
              <span className="text-secondary">{t("workspace_reports.date_range")}</span>
              <div className="w-56">
                <DateRangeSelect
                  variant="select-md"
                  value={localDateRange}
                  onChange={setLocalDateRange}
                  clearable
                  mergeDates
                  placeholder={t("project_time_logs.all_dates")}
                />
              </div>
            </div>
          )}
          <div className="flex items-center gap-2">
            <span className="text-secondary">{t("project_time_logs.member_filter")}</span>
            <div className="w-52">
              <MemberSelect
                multiple
                projectId={projectId}
                value={selectedMemberIds}
                onChange={setSelectedMemberIds}
                variant="select-md"
                placeholder={t("project_time_logs.all_members")}
                multipleLabel={(count) => t("project_time_logs.members_selected", { count })}
                className="w-full"
              />
            </div>
          </div>
          <div className="inline-flex rounded-md border border-subtle bg-surface-1 p-0.5" role="group">
            {groupingOptions.map((option) => (
              <button
                key={option}
                type="button"
                aria-pressed={grouping === option}
                onClick={() => setGrouping(option)}
                className={`rounded px-2.5 py-1 text-body-sm-medium transition-colors ${
                  grouping === option ? "bg-layer-2 text-primary" : "text-tertiary hover:text-primary"
                }`}
              >
                {option === "member"
                  ? t("project_time_logs.view_by_member")
                  : option === "day"
                    ? t("project_time_logs.view_by_day")
                    : t("project_time_logs.view_by_project")}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              stretch="auto"
              loading={exportingProvider === "csv"}
              disabled={exportingProvider !== null || totalEntries === 0}
              label={t("project_time_logs.export_csv")}
              onClick={() => void handleQueueExport("csv")}
            />
            <Button
              type="button"
              variant="secondary"
              size="sm"
              stretch="auto"
              loading={exportingProvider === "xlsx"}
              disabled={exportingProvider !== null || totalEntries === 0}
              label={t("project_time_logs.export_xlsx")}
              onClick={() => void handleQueueExport("xlsx")}
            />
          </div>
        </div>
      </div>

      {projectId && !isTimeTrackingEnabled && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-subtle bg-layer-1 px-4 py-3 text-body-sm-regular text-secondary"
        >
          <span>{t("project_time_logs.disabled_readonly_notice")}</span>
          {isAdmin && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              stretch="auto"
              label={t("project_time_logs.open_settings")}
              onClick={() => router.push(`/${workspaceSlug}/settings/projects/${projectId}/features/time-tracking`)}
            />
          )}
        </div>
      )}

      {hasError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-lg border border-subtle bg-surface-1 p-4"
        >
          <span>{t("common.something_went_wrong")}</span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            stretch="auto"
            label={t("common.retry")}
            onClick={() => {
              void mutateEntries();
              void mutateSummary();
            }}
          />
        </div>
      ) : isInitialLoading ? (
        <div className="flex flex-col gap-4" role="status" aria-label={t("common.loading")}>
          <div className="h-56 animate-pulse rounded-lg border border-subtle bg-layer-1" aria-hidden="true" />
          <div className="h-64 animate-pulse rounded-lg border border-subtle bg-layer-1" aria-hidden="true" />
        </div>
      ) : totalEntries === 0 && entries.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-subtle bg-surface-1 px-6 py-12 text-center">
          <p className="text-body-md-semibold text-primary">{t("project_time_logs.empty_title")}</p>
          <p className="text-body-sm-regular text-tertiary">{t("project_time_logs.empty_description")}</p>
        </div>
      ) : (
        <>
          <section className="flex min-w-0 flex-col gap-3 rounded-lg border border-subtle bg-surface-1 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-body-md-semibold">
                {grouping === "member"
                  ? t("project_time_logs.view_by_member")
                  : grouping === "day"
                    ? t("project_time_logs.view_by_day")
                    : t("project_time_logs.view_by_project")}
              </h2>
              <span className="text-body-sm-regular text-tertiary">
                {t("issue.time_logs.total")}: {formatDuration(totalMinutes)} ·{" "}
                {t("project_time_logs.entries_summary", { count: totalEntries })}
              </span>
            </div>

            {grouping === "day" ? (
              <ReportChart data={dayChartData} showMinutes />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-body-sm-regular">
                  <thead>
                    <tr className="border-b border-subtle text-tertiary">
                      <th className="py-2 pr-4 font-medium">
                        {grouping === "project" ? t("common.project") : t("project_time_logs.member")}
                      </th>
                      <th className="py-2 pr-4 text-right font-medium">{t("project_time_logs.entries_count")}</th>
                      <th className="py-2 text-right font-medium">{t("project_time_logs.duration")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-subtle">
                    {summaryBuckets.map((row) => (
                      <tr key={row.bucket.key ?? "__none__"}>
                        <td className="py-2 pr-4 font-medium text-primary">
                          {row.bucket.label ?? (grouping === "project" ? t("common.none") : t("unknown_user"))}
                        </td>
                        <td className="py-2 pr-4 text-right text-secondary">{row.entry_count}</td>
                        <td className="py-2 text-right font-medium text-primary">
                          {formatDuration(row.total_minutes)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-subtle font-semibold text-primary">
                      <td className="pt-2.5 pr-4">{t("issue.time_logs.total")}</td>
                      <td className="pt-2.5 pr-4 text-right">{totalEntries}</td>
                      <td className="pt-2.5 text-right">{formatDuration(totalMinutes)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </section>

          <section className="flex min-w-0 flex-col gap-3 rounded-lg border border-subtle bg-surface-1 p-4">
            <h2 className="text-body-md-semibold">{t("issue.time_logs.title")}</h2>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-body-sm-regular">
                <thead>
                  <tr className="border-b border-subtle text-tertiary">
                    <th className="py-2 pr-4 font-medium">{t("date")}</th>
                    {hasAnyColumnForProject && <th className="py-2 pr-4 font-medium">{t("common.project")}</th>}
                    <th className="py-2 pr-4 font-medium">{t("project_time_logs.work_item")}</th>
                    <th className="py-2 pr-4 font-medium">{t("project_time_logs.member")}</th>
                    <th className="py-2 pr-4 text-right font-medium">{t("project_time_logs.duration")}</th>
                    <th className="py-2 pr-4 font-medium">{t("project_time_logs.notes")}</th>
                    {projectId && isTimeTrackingEnabled && <th className="py-2 text-right font-medium" />}
                  </tr>
                </thead>
                <tbody className="divide-y divide-subtle">
                  {entries.map((entry) => {
                    const lastDash = entry.issue_identifier.lastIndexOf("-");
                    const workItemHref =
                      lastDash > 0
                        ? generateWorkItemLink({
                            workspaceSlug,
                            projectId: entry.project_id,
                            issueId: entry.issue_id,
                            projectIdentifier: entry.issue_identifier.slice(0, lastDash),
                            sequenceId: entry.issue_identifier.slice(lastDash + 1),
                          })
                        : `/${workspaceSlug}/projects/${entry.project_id}/issues/${entry.issue_id}/`;
                    const editable = canEditEntry(entry);

                    return (
                      <tr key={entry.id}>
                        <td className="py-2.5 pr-4 whitespace-nowrap text-secondary">
                          <time dateTime={entry.date}>{entryDateFormatter.format(new Date(entry.date))}</time>
                        </td>
                        {hasAnyColumnForProject && (
                          <td className="py-2.5 pr-4 whitespace-nowrap text-secondary">{entry.project_name}</td>
                        )}
                        <td className="py-2.5 pr-4">
                          <a
                            href={workItemHref}
                            className="font-medium text-accent-primary hover:underline"
                            onClick={(event) => {
                              event.preventDefault();
                              router.push(workItemHref);
                            }}
                          >
                            {entry.issue_identifier ? `${entry.issue_identifier} ` : ""}
                            {entry.issue_name}
                          </a>
                        </td>
                        <td className="py-2.5 pr-4 whitespace-nowrap text-secondary">
                          {entry.created_by_display_name ?? t("unknown_user")}
                        </td>
                        <td className="py-2.5 pr-4 text-right font-medium whitespace-nowrap text-primary">
                          {formatDuration(entry.duration_minutes)}
                        </td>
                        <td className="max-w-sm py-2.5 pr-4 break-words text-secondary">{entry.description || "—"}</td>
                        {projectId && isTimeTrackingEnabled && (
                          <td className="py-2.5 text-right whitespace-nowrap">
                            {editable && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                stretch="auto"
                                label={t("edit")}
                                onClick={() => setEditingEntry(entry)}
                              />
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="border-t border-subtle font-semibold text-primary">
                    <td className="pt-3 pr-4" colSpan={hasAnyColumnForProject ? 4 : 3}>
                      {t("issue.time_logs.total")} ({t("project_time_logs.entries_summary", { count: totalEntries })})
                    </td>
                    <td className="pt-3 pr-4 text-right whitespace-nowrap">{formatDuration(totalMinutes)}</td>
                    <td className="pt-3" colSpan={projectId && isTimeTrackingEnabled ? 2 : 1} />
                  </tr>
                </tfoot>
              </table>
            </div>

            {(cursorHistory.length > 0 || entriesPage?.next_cursor) && (
              <div className="flex items-center justify-end gap-2 pt-2">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  stretch="auto"
                  disabled={cursorHistory.length === 0}
                  label={t("aria_labels.pagination.previous_page")}
                  onClick={() => {
                    const prevCursor = cursorHistory[cursorHistory.length - 1];
                    setCursorHistory((prev) => prev.slice(0, -1));
                    setCursor(prevCursor);
                  }}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  stretch="auto"
                  disabled={!entriesPage?.next_cursor}
                  label={t("aria_labels.pagination.next_page")}
                  onClick={() => {
                    if (!entriesPage?.next_cursor) return;
                    setCursorHistory((prev) => [...prev, cursor]);
                    setCursor(entriesPage.next_cursor);
                  }}
                />
              </div>
            )}
          </section>
        </>
      )}

      <TimeLogExportsPanel workspaceSlug={workspaceSlug} projectId={projectId} refreshTrigger={exportsRefreshTrigger} />

      <TimeLogEditDialog
        entry={editingEntry}
        isSaving={isSavingEdit}
        onClose={() => setEditingEntry(null)}
        onSave={handleSaveEdit}
      />
    </div>
  );
});
