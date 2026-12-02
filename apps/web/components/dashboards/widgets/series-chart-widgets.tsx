/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useMemo } from "react";
import { BarChart } from "@plane/blocks/charts/bar-chart";
import { LineChart } from "@plane/blocks/charts/line-chart";
import { PieChart } from "@plane/blocks/charts/pie-chart";
import { useTranslation } from "@plane/i18n";
import type { TCustomDashboardWidget, TWidgetSeriesData } from "@plane/types";
import { getMetricLabel, localizeDashboardBucket, WIDGET_CHART_PALETTE } from "../dashboard-helpers";

type BarOrLineWidget = Extract<TCustomDashboardWidget, { type: "bar" | "line" }>;

export function SeriesChartWidget({ widget, data }: { widget: BarOrLineWidget; data: TWidgetSeriesData }) {
  const { t } = useTranslation();

  const metricLabel = getMetricLabel(widget.config.metric, t);
  const chartData = useMemo(
    () =>
      data.points.map((point) => ({
        key: point.bucket.key ?? "__null__",
        name: localizeDashboardBucket(widget.config.group_by, point.bucket, t),
        value: point.value,
      })),
    [data.points, widget.config.group_by, t]
  );

  if (chartData.length === 0) {
    return (
      <div className="grid min-h-44 place-items-center text-body-xs-regular text-tertiary">
        {t("workspace_reports.no_data")}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between text-caption-sm-regular text-tertiary">
        <span>
          {metricLabel}: <strong className="text-primary">{data.total_value}</strong>
        </span>
        {data.truncated && <span>{t("custom_dashboards.truncated_notice")}</span>}
      </div>

      {widget.type === "bar" ? (
        <BarChart
          className="h-56 w-full"
          data={chartData}
          bars={[
            {
              key: "value",
              label: metricLabel,
              fill: WIDGET_CHART_PALETTE[0],
              textClassName: "text-primary",
              stackId: "series",
            },
          ]}
          xAxis={{ key: "name" }}
          yAxis={{ key: "value", allowDecimals: false }}
        />
      ) : (
        <LineChart
          className="h-56 w-full"
          data={chartData}
          lines={[
            {
              key: "value",
              label: metricLabel,
              dashedLine: false,
              fill: WIDGET_CHART_PALETTE[0],
              showDot: true,
              smoothCurves: false,
              stroke: WIDGET_CHART_PALETTE[0],
            },
          ]}
          xAxis={{ key: "name" }}
          yAxis={{ key: "value", allowDecimals: false }}
        />
      )}
    </div>
  );
}

type PieWidget = Extract<TCustomDashboardWidget, { type: "pie" }>;

export function PieWidgetView({ widget, data }: { widget: PieWidget; data: TWidgetSeriesData }) {
  const { t } = useTranslation();
  const visibleSum = useMemo(() => data.points.reduce((sum, pt) => sum + pt.value, 0), [data.points]);

  const chartData = useMemo(
    () =>
      data.points.map((point, index) => ({
        key: point.bucket.key ?? `__null_${index}`,
        name: localizeDashboardBucket(widget.config.group_by, point.bucket, t),
        value: point.value,
        count: point.value,
      })),
    [data.points, widget.config.group_by, t]
  );

  const cells = useMemo(
    () =>
      chartData.map((row, index) => ({
        key: row.key,
        fill: WIDGET_CHART_PALETTE[index % WIDGET_CHART_PALETTE.length],
      })),
    [chartData]
  );

  if (chartData.length === 0 || visibleSum === 0) {
    return (
      <div className="grid min-h-44 place-items-center text-body-xs-regular text-tertiary">
        {t("workspace_reports.no_data")}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <PieChart
        className="h-48 w-full"
        data={chartData}
        dataKey="value"
        cells={cells}
        showLabel={false}
        innerRadius={widget.config.variant === "donut" ? "55%" : 0}
        outerRadius="85%"
        tooltipLabel={getMetricLabel(widget.config.metric, t)}
      />
      <ul className="space-y-1 text-caption-sm-regular">
        {chartData.map((slice, index) => {
          const share = visibleSum > 0 ? Math.round((slice.value / visibleSum) * 1000) / 10 : 0;
          return (
            <li key={slice.key} className="flex items-center justify-between gap-2">
              <span className="flex min-w-0 items-center gap-1.5">
                <span
                  className="inline-block size-2.5 flex-shrink-0 rounded-full"
                  style={{ backgroundColor: cells[index]?.fill }}
                />
                <span className="truncate text-primary">{slice.name}</span>
              </span>
              <span className="flex-shrink-0 text-tertiary">
                {slice.value} ({share}%)
              </span>
            </li>
          );
        })}
      </ul>
      <p className="text-caption-sm-regular text-tertiary">
        {t("custom_dashboards.pie_visible_share_note")}
        {data.truncated ? ` · ${t("custom_dashboards.truncated_notice")}` : ""}
      </p>
    </div>
  );
}
