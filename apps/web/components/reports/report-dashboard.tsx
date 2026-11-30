/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { ReactNode } from "react";
import { useId, useState } from "react";
import useSWR from "swr";
import { Button } from "@makeplane/propel/components/button";
import { useTranslation } from "@plane/i18n";
import { STATE_GROUPS } from "@plane/constants";
import { reportSummaryPath, workspaceReportService } from "@/services/workspace-report.service";
import { getReportDateRange, reportChartData } from "./chart-data";
import type { TReportDays } from "./chart-data";
import { ReportChart } from "./report-chart";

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
  const [projectId, setProjectId] = useState("");
  const [propertyId, setPropertyId] = useState("");
  const [days, setDays] = useState<TReportDays>(7);
  const [timeGrouping, setTimeGrouping] = useState<"type" | "day">("type");
  const { date_from, date_to } = getReportDateRange(days);
  const selectedProjectId = projects.some((project) => project.id === projectId) ? projectId : "";
  const { data, error, mutate } = useSWR(
    [reportSummaryPath(workspaceSlug), selectedProjectId, date_from, date_to],
    ([path, project_id, from, to]) =>
      workspaceReportService.getSummary(path, {
        ...(project_id ? { project_id } : {}),
        date_from: from,
        date_to: to,
      })
  );
  const dateFormatter = new Intl.DateTimeFormat(currentLocale, { month: "short", day: "numeric", timeZone: "UTC" });
  const charts = data
    ? reportChartData(data, days, date_from, {
        untyped: t("workspace_reports.untyped"),
        stateGroup: (group) => {
          if (group === "unassigned") return t("common.none");
          return Object.hasOwn(STATE_GROUPS, group) ? t(`workspace_projects.state.${group}`) : group;
        },
        date: (value) => dateFormatter.format(new Date(value)),
      })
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
          <label className="flex min-w-0 items-center gap-2">
            {t("common.project")}
            <select
              className={`${fieldClass} max-w-48 min-w-0`}
              value={selectedProjectId}
              onChange={(e) => {
                setProjectId(e.target.value);
                setPropertyId("");
              }}
            >
              <option value="">{t("workspace_analytics.all_projects")}</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-2">
            {t("workspace_reports.date_range")}
            <select className={fieldClass} value={days} onChange={(e) => setDays(e.target.value === "30" ? 30 : 7)}>
              <option value="7">{t("workspace_reports.recent_days", { days: 7 })}</option>
              <option value="30">{t("workspace_reports.recent_days", { days: 30 })}</option>
            </select>
          </label>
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
        </div>
      )}
    </div>
  );
}
