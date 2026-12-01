/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useMemo, useState } from "react";
import { format } from "date-fns";
import { observer } from "mobx-react";
import useSWR from "swr";
import { Button } from "@makeplane/propel/components/button";
import { useTranslation } from "@plane/i18n";
import { generateWorkItemLink } from "@plane/utils";
import { ReportChart } from "@/components/reports/report-chart";
import { useMember } from "@/hooks/store/use-member";
import { useProject } from "@/hooks/store/use-project";
import { useAppRouter } from "@/hooks/use-app-router";
import { issueTimeLogService } from "@/services/issue/issue-time-log.service";
import {
  aggregateTimeLogsByDay,
  aggregateTimeLogsByMember,
  buildTimeLogsCsv,
  filterProjectTimeLogs,
  getEffectiveMemberId,
  getTimeLogDateRange,
  getTimeLogMemberOptions,
  sumTimeLogMinutes,
} from "./project-time-logs.utils";
import type { TProjectTimeLogEntry, TTimeLogDays, TTimeLogGrouping } from "./project-time-logs.utils";

type Props = {
  workspaceSlug: string;
  projectId: string;
};

const fieldClass = "rounded-md border border-subtle bg-surface-1 px-2.5 py-1.5 text-primary";

export const ProjectTimeLogsView = observer(function ProjectTimeLogsView({ workspaceSlug, projectId }: Props) {
  const { t, currentLocale } = useTranslation();
  const router = useAppRouter();
  const { getPartialProjectById } = useProject();
  const {
    getUserDetails,
    project: { fetchProjectMembers, getProjectMemberIds },
  } = useMember();

  const [days, setDays] = useState<TTimeLogDays>(30);
  const [memberId, setMemberId] = useState("");
  const [grouping, setGrouping] = useState<TTimeLogGrouping>("member");

  const project = getPartialProjectById(projectId);
  const projectIdentifier = project?.identifier ?? "";

  useSWR(
    workspaceSlug && projectId ? ["PROJECT_TIME_LOG_MEMBERS", workspaceSlug, projectId] : null,
    () => fetchProjectMembers(workspaceSlug, projectId),
    { revalidateIfStale: false, revalidateOnFocus: false }
  );

  const {
    data: rawRecords,
    error,
    isLoading,
    mutate,
  } = useSWR(workspaceSlug && projectId ? ["PROJECT_TIME_LOGS", workspaceSlug, projectId] : null, () =>
    issueTimeLogService.listProjectEntries(workspaceSlug, projectId)
  );

  const hourFormatter = useMemo(
    () => new Intl.NumberFormat(currentLocale, { style: "unit", unit: "hour", unitDisplay: "narrow" }),
    [currentLocale]
  );
  const minuteFormatter = useMemo(
    () => new Intl.NumberFormat(currentLocale, { style: "unit", unit: "minute", unitDisplay: "narrow" }),
    [currentLocale]
  );
  const entryDateFormatter = useMemo(
    () => new Intl.DateTimeFormat(currentLocale, { dateStyle: "medium", timeZone: "UTC" }),
    [currentLocale]
  );
  const axisDateFormatter = useMemo(
    () => new Intl.DateTimeFormat(currentLocale, { month: "short", day: "numeric", timeZone: "UTC" }),
    [currentLocale]
  );

  const formatDuration = (totalMinutes: number) => {
    const hours = Math.floor(totalMinutes / 60);
    const remainder = totalMinutes % 60;
    return [hours ? hourFormatter.format(hours) : "", remainder || !hours ? minuteFormatter.format(remainder) : ""]
      .filter(Boolean)
      .join(" ");
  };

  const entries: TProjectTimeLogEntry[] = useMemo(() => {
    if (!rawRecords) return [];
    return rawRecords.map((record) => {
      const user = record.created_by ? getUserDetails(record.created_by) : undefined;
      return {
        id: record.id,
        issueId: record.issueId,
        issueName: record.issueName,
        issueSequenceId: record.issueSequenceId,
        projectIdentifier,
        memberId: record.created_by,
        memberName: user?.display_name ?? t("unknown_user"),
        date: record.date,
        durationMinutes: record.duration_minutes,
        description: record.description ?? "",
        createdAt: record.created_at,
      };
    });
  }, [rawRecords, getUserDetails, projectIdentifier, t]);

  const projectMemberIds = getProjectMemberIds(projectId, true) ?? [];
  const knownMembers = projectMemberIds.map((id) => ({
    id: getEffectiveMemberId(id),
    name: getUserDetails(id)?.display_name ?? t("unknown_user"),
  }));
  const memberOptions = useMemo(() => getTimeLogMemberOptions(entries, knownMembers), [entries, knownMembers]);
  const selectedMemberId = memberOptions.some((option) => option.id === memberId) ? memberId : "";

  const { dateFrom, dateTo } = getTimeLogDateRange(days);
  const filteredEntries = useMemo(
    () =>
      filterProjectTimeLogs(entries, {
        dateFrom,
        dateTo,
        memberId: selectedMemberId,
      }),
    [entries, dateFrom, dateTo, selectedMemberId]
  );

  const memberSummary = useMemo(() => aggregateTimeLogsByMember(filteredEntries), [filteredEntries]);
  const dayChartData = useMemo(
    () =>
      aggregateTimeLogsByDay(filteredEntries, {
        dateFrom,
        days,
        formatDate: (date) => axisDateFormatter.format(new Date(date)),
      }),
    [filteredEntries, dateFrom, days, axisDateFormatter]
  );
  const totalMinutes = useMemo(() => sumTimeLogMinutes(filteredEntries), [filteredEntries]);

  const handleExportCsv = () => {
    if (filteredEntries.length === 0) return;
    const csv = buildTimeLogsCsv(filteredEntries, {
      headers: {
        date: t("date"),
        workItem: t("project_time_logs.work_item"),
        member: t("project_time_logs.member"),
        durationMinutes: t("project_time_logs.duration_minutes"),
        duration: t("project_time_logs.duration"),
        notes: t("project_time_logs.notes"),
        totalLabel: t("issue.time_logs.total"),
      },
      formatDuration,
    });
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = t("project_time_logs.csv_filename", { date: format(new Date(), "yyyy-MM-dd") });
    document.body.appendChild(link);
    link.click();
    window.URL.revokeObjectURL(url);
    document.body.removeChild(link);
  };

  return (
    <div className="mx-auto flex w-full max-w-screen-2xl flex-col gap-5 px-page-x py-6 text-primary">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-h4-semibold">{t("project_time_logs.title")}</h1>
        <div className="flex flex-wrap items-center gap-3 text-body-sm-regular">
          <label className="flex items-center gap-2">
            <span>{t("workspace_reports.date_range")}</span>
            <select
              className={fieldClass}
              value={days}
              onChange={(event) => {
                const value = Number(event.target.value);
                setDays(value === 7 ? 7 : value === 90 ? 90 : 30);
              }}
            >
              <option value="7">{t("workspace_reports.recent_days", { days: 7 })}</option>
              <option value="30">{t("workspace_reports.recent_days", { days: 30 })}</option>
              <option value="90">{t("workspace_reports.recent_days", { days: 90 })}</option>
            </select>
          </label>
          <label className="flex items-center gap-2">
            <span>{t("project_time_logs.member_filter")}</span>
            <select
              className={`${fieldClass} max-w-48 min-w-0`}
              value={selectedMemberId}
              onChange={(event) => setMemberId(event.target.value)}
            >
              <option value="">{t("project_time_logs.all_members")}</option>
              {memberOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </select>
          </label>
          <div className="inline-flex rounded-md border border-subtle bg-surface-1 p-0.5" role="group">
            <button
              type="button"
              aria-pressed={grouping === "member"}
              onClick={() => setGrouping("member")}
              className={`rounded px-2.5 py-1 text-body-sm-medium transition-colors ${
                grouping === "member" ? "bg-layer-2 text-primary" : "text-tertiary hover:text-primary"
              }`}
            >
              {t("project_time_logs.view_by_member")}
            </button>
            <button
              type="button"
              aria-pressed={grouping === "day"}
              onClick={() => setGrouping("day")}
              className={`rounded px-2.5 py-1 text-body-sm-medium transition-colors ${
                grouping === "day" ? "bg-layer-2 text-primary" : "text-tertiary hover:text-primary"
              }`}
            >
              {t("project_time_logs.view_by_day")}
            </button>
          </div>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            stretch="auto"
            label={t("project_time_logs.export_csv")}
            disabled={isLoading || filteredEntries.length === 0}
            onClick={handleExportCsv}
          />
        </div>
      </div>

      {error ? (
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
            onClick={() => void mutate()}
          />
        </div>
      ) : isLoading && !rawRecords ? (
        <div className="flex flex-col gap-4" role="status" aria-label={t("common.loading")}>
          <div className="h-56 animate-pulse rounded-lg border border-subtle bg-layer-1" aria-hidden="true" />
          <div className="h-64 animate-pulse rounded-lg border border-subtle bg-layer-1" aria-hidden="true" />
        </div>
      ) : filteredEntries.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-subtle bg-surface-1 px-6 py-12 text-center">
          <p className="text-body-md-semibold text-primary">{t("project_time_logs.empty_title")}</p>
          <p className="text-body-sm-regular text-tertiary">{t("project_time_logs.empty_description")}</p>
        </div>
      ) : (
        <>
          <section className="flex min-w-0 flex-col gap-3 rounded-lg border border-subtle bg-surface-1 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-body-md-semibold">
                {grouping === "member" ? t("project_time_logs.view_by_member") : t("project_time_logs.view_by_day")}
              </h2>
              <span className="text-body-sm-regular text-tertiary">
                {t("issue.time_logs.total")}: {formatDuration(totalMinutes)} ·{" "}
                {t("project_time_logs.entries_summary", { count: filteredEntries.length })}
              </span>
            </div>

            {grouping === "member" ? (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-body-sm-regular">
                  <thead>
                    <tr className="border-b border-subtle text-tertiary">
                      <th className="py-2 pr-4 font-medium">{t("project_time_logs.member")}</th>
                      <th className="py-2 pr-4 text-right font-medium">{t("project_time_logs.entries_count")}</th>
                      <th className="py-2 text-right font-medium">{t("project_time_logs.duration")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-subtle">
                    {memberSummary.map((row) => (
                      <tr key={row.memberId}>
                        <td className="py-2 pr-4 font-medium text-primary">{row.memberName}</td>
                        <td className="py-2 pr-4 text-right text-secondary">{row.entryCount}</td>
                        <td className="py-2 text-right font-medium text-primary">{formatDuration(row.totalMinutes)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-subtle font-semibold text-primary">
                      <td className="pt-2.5 pr-4">{t("issue.time_logs.total")}</td>
                      <td className="pt-2.5 pr-4 text-right">{filteredEntries.length}</td>
                      <td className="pt-2.5 text-right">{formatDuration(totalMinutes)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            ) : (
              <ReportChart data={dayChartData} showMinutes />
            )}
          </section>

          <section className="flex min-w-0 flex-col gap-3 rounded-lg border border-subtle bg-surface-1 p-4">
            <h2 className="text-body-md-semibold">{t("issue.time_logs.title")}</h2>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-body-sm-regular">
                <thead>
                  <tr className="border-b border-subtle text-tertiary">
                    <th className="py-2 pr-4 font-medium">{t("date")}</th>
                    <th className="py-2 pr-4 font-medium">{t("project_time_logs.work_item")}</th>
                    <th className="py-2 pr-4 font-medium">{t("project_time_logs.member")}</th>
                    <th className="py-2 pr-4 text-right font-medium">{t("project_time_logs.duration")}</th>
                    <th className="py-2 font-medium">{t("project_time_logs.notes")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-subtle">
                  {filteredEntries.map((entry) => {
                    const workItemHref = generateWorkItemLink({
                      workspaceSlug,
                      projectId,
                      issueId: entry.issueId,
                      projectIdentifier: entry.projectIdentifier,
                      sequenceId: entry.issueSequenceId,
                    });
                    const identifierLabel = entry.projectIdentifier
                      ? `${entry.projectIdentifier}-${entry.issueSequenceId}`
                      : "";
                    return (
                      <tr key={entry.id}>
                        <td className="py-2.5 pr-4 whitespace-nowrap text-secondary">
                          <time dateTime={entry.date}>{entryDateFormatter.format(new Date(entry.date))}</time>
                        </td>
                        <td className="py-2.5 pr-4">
                          <a
                            href={workItemHref}
                            className="font-medium text-accent-primary hover:underline"
                            onClick={(event) => {
                              event.preventDefault();
                              router.push(workItemHref);
                            }}
                          >
                            {identifierLabel ? `${identifierLabel} ` : ""}
                            {entry.issueName}
                          </a>
                        </td>
                        <td className="py-2.5 pr-4 whitespace-nowrap text-secondary">{entry.memberName}</td>
                        <td className="py-2.5 pr-4 text-right font-medium whitespace-nowrap text-primary">
                          {formatDuration(entry.durationMinutes)}
                        </td>
                        <td className="max-w-sm py-2.5 break-words text-secondary">{entry.description || "—"}</td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="border-t border-subtle font-semibold text-primary">
                    <td className="pt-3 pr-4" colSpan={3}>
                      {t("issue.time_logs.total")} (
                      {t("project_time_logs.entries_summary", { count: filteredEntries.length })})
                    </td>
                    <td className="pt-3 pr-4 text-right whitespace-nowrap">{formatDuration(totalMinutes)}</td>
                    <td className="pt-3" />
                  </tr>
                </tfoot>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
});
