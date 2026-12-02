/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { ReactNode } from "react";
import { useId, useMemo, useState } from "react";
import { format, subDays } from "date-fns";
import useSWR from "swr";
import { Button } from "@makeplane/propel/components/button";
import { DateRangeSelect } from "@plane/blocks/property-select";
import type { DateRangeValue } from "@plane/blocks/property-select";
import { STATE_GROUPS } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import type { TReportFilterParams } from "@plane/types";
import { ProjectSelect } from "@/components/dropdowns/project/project-select";
import { TimeLogsExplorer } from "@/components/time-logs/time-logs-explorer";
import { reportSummaryPath, workspaceReportService } from "@/services/workspace-report.service";
import { reportChartData } from "./chart-data";
import { ReportBreakdownCard } from "./report-breakdown-card";
import { ReportChart } from "./report-chart";
import { ReportWorkItemsDrawer } from "./report-work-items-drawer";
import type { TDrilldownSelection } from "./report-work-items-drawer";

type Props = { workspaceSlug: string; projects: { id: string; name: string }[] };
const fieldClass = "rounded-md border border-subtle bg-surface-1 px-2 py-1.5 text-primary";

function ReportCard({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  const heading = useId();
  return (
    <section
      aria-labelledby={heading}
      className="flex min-w-0 flex-col gap-4 rounded-lg border border-subtle bg-surface-1 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={heading} className="text-body-md-semibold">
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function ReportDashboard({ workspaceSlug, projects }: Props) {
  const { t, currentLocale } = useTranslation();
  const [selectedProjectIds, setSelectedProjectIds] = useState<string[]>([]);
  const [propertyId, setPropertyId] = useState("");
  const [dateRange, setDateRange] = useState<DateRangeValue>(() => ({
    from: subDays(new Date(), 6),
    to: new Date(),
  }));
  const [timeGrouping, setTimeGrouping] = useState<"type" | "day">("type");
  const [drilldown, setDrilldown] = useState<TDrilldownSelection | null>(null);

  const authorizedProjectMap = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const validProjectIds = useMemo(
    () => selectedProjectIds.filter((id) => authorizedProjectMap.has(id)),
    [selectedProjectIds, authorizedProjectMap]
  );

  const date_from = dateRange.from ? format(dateRange.from, "yyyy-MM-dd") : undefined;
  const date_to = dateRange.to ? format(dateRange.to, "yyyy-MM-dd") : undefined;

  const filterParams: TReportFilterParams = useMemo(
    () => ({
      ...(validProjectIds.length > 0 ? { project_ids: validProjectIds } : {}),
      ...(date_from ? { date_from } : {}),
      ...(date_to ? { date_to } : {}),
    }),
    [validProjectIds, date_from, date_to]
  );

  const { data, error, mutate } = useSWR(
    [reportSummaryPath(workspaceSlug), validProjectIds.join(","), date_from ?? "", date_to ?? ""],
    ([path]) => workspaceReportService.getSummary(path, filterParams)
  );

  const dateFormatter = new Intl.DateTimeFormat(currentLocale, { month: "short", day: "numeric", timeZone: "UTC" });
  const charts = data
    ? reportChartData(
        data,
        { date_from, date_to },
        {
          untyped: t("workspace_reports.untyped"),
          stateGroup: (group) => {
            if (group === "unassigned") return t("common.none");
            return Object.hasOwn(STATE_GROUPS, group) ? t(`workspace_projects.state.${group}`) : group;
          },
          date: (value) => dateFormatter.format(new Date(value)),
        }
      )
    : undefined;
  const property =
    charts?.propertyBreakdowns.find((option) => option.id === propertyId) ?? charts?.propertyBreakdowns[0];
  const titles = {
    byType: t("workspace_reports.by_type"),
    stateGroups: t("workspace_reports.by_state_group"),
    properties: t("workspace_reports.property_breakdown"),
    time: t("workspace_reports.time"),
  };

  return (
    <div className="mx-auto flex w-full max-w-screen-2xl flex-col gap-5 px-page-x py-6 text-primary">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-h4-semibold">{t("workspace_reports.title")}</h1>
        <div className="flex flex-wrap items-center gap-3 text-body-sm-regular">
          <div className="flex min-w-0 items-center gap-2">
            <span>{t("common.project")}</span>
            <div className="w-56">
              <ProjectSelect
                multiple
                projectList="all"
                value={validProjectIds}
                onChange={(ids) => {
                  setSelectedProjectIds(ids);
                  setPropertyId("");
                }}
                variant="select-md"
                filterOption={(id) => authorizedProjectMap.has(id)}
                resolveProject={(id) => {
                  const found = authorizedProjectMap.get(id);
                  return found ? { id: found.id, name: found.name } : undefined;
                }}
                placeholder={t("workspace_analytics.all_projects")}
                emptyIsValue
                className="w-full"
              />
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span>{t("workspace_reports.date_range")}</span>
            <div className="w-56">
              <DateRangeSelect
                variant="select-md"
                value={dateRange}
                onChange={setDateRange}
                clearable
                mergeDates
                placeholder={t("project_time_logs.all_dates")}
              />
            </div>
          </div>
        </div>
      </div>

      {error ? (
        <div role="alert" className="flex flex-wrap items-center gap-3">
          {t("common.something_went_wrong")}
          <Button
            type="button"
            size="sm"
            variant="secondary"
            stretch="auto"
            label={t("common.retry")}
            onClick={() => void mutate()}
          />
        </div>
      ) : !charts ? (
        <div className="grid gap-4 lg:grid-cols-2" role="status" aria-label={t("common.loading")}>
          {Object.values(titles).map((title) => (
            <ReportCard key={title} title={title}>
              <div className="h-56 animate-pulse rounded-md bg-layer-1" aria-hidden="true" />
            </ReportCard>
          ))}
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <ReportCard title={titles.byType}>
            <ReportChart data={charts.issuesByType} />
          </ReportCard>
          <ReportCard title={titles.stateGroups}>
            <ReportChart data={charts.issuesByStateGroup} horizontal />
          </ReportCard>
          <ReportCard
            title={titles.properties}
            action={
              property && (
                <select
                  className={`${fieldClass} max-w-48 min-w-0 text-body-sm-regular`}
                  aria-label={t("common.property")}
                  value={property.id}
                  onChange={(e) => setPropertyId(e.target.value)}
                >
                  {charts.propertyBreakdowns.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.label}
                    </option>
                  ))}
                </select>
              )
            }
          >
            <ReportChart data={property?.values ?? []} horizontal />
          </ReportCard>
          <ReportCard
            title={titles.time}
            action={
              <select
                className={`${fieldClass} text-body-sm-regular`}
                aria-label={t("workspace_reports.group_time")}
                value={timeGrouping}
                onChange={(e) => setTimeGrouping(e.target.value === "day" ? "day" : "type")}
              >
                <option value="type">{t("workspace_reports.time_by_type")}</option>
                <option value="day">{t("workspace_reports.time_by_day")}</option>
              </select>
            }
          >
            <ReportChart data={timeGrouping === "day" ? charts.timeByDay : charts.timeByType} showMinutes />
          </ReportCard>

          <ReportBreakdownCard workspaceSlug={workspaceSlug} filters={filterParams} onSelectBucket={setDrilldown} />
        </div>
      )}

      <ReportCard title={t("workspace_reports.time_logs_title")}>
        <TimeLogsExplorer
          workspaceSlug={workspaceSlug}
          projectIds={validProjectIds}
          controlledDateRange={dateRange}
          hideDateFilter
          hideHeaderTitle
        />
      </ReportCard>

      <ReportWorkItemsDrawer
        workspaceSlug={workspaceSlug}
        filters={filterParams}
        selection={drilldown}
        onClose={() => setDrilldown(null)}
      />
    </div>
  );
}
