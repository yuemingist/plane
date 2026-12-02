/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useTranslation } from "@plane/i18n";
import type { TChartPoint } from "./chart-data";

const tick = { fill: "var(--text-color-tertiary)", fontSize: 12 };
const chartColor = "var(--background-color-accent-primary)";
const shorten = (value: string) => (value.length > 14 ? `${value.slice(0, 13)}…` : value);

type Props = {
  data: TChartPoint[];
  horizontal?: boolean;
  showMinutes?: boolean;
  onPointClick?: (point: TChartPoint) => void;
};

export function ReportChart({ data, horizontal = false, showMinutes = false, onPointClick }: Props) {
  const { t, currentLocale } = useTranslation();
  const formatter = new Intl.NumberFormat(
    currentLocale,
    showMinutes
      ? {
          style: "unit",
          unit: "minute",
          unitDisplay: "short",
        }
      : undefined
  );
  const formatValue = (value: number) => formatter.format(value);
  if (!data.some(({ value }) => value > 0)) {
    return (
      <div className="grid min-h-56 place-items-center rounded-md border border-dashed border-subtle p-4 text-center text-body-sm-regular text-tertiary">
        {t("workspace_reports.no_data")}
      </div>
    );
  }

  return (
    <>
      <ul className="sr-only">
        {data.map((point) => (
          <li key={point.id}>
            {point.label}: {formatValue(point.value)}
          </li>
        ))}
      </ul>
      <div aria-hidden="true" className="max-h-72 min-w-0 overflow-y-auto">
        <div style={{ height: horizontal ? Math.max(224, data.length * 32 + 24) : 224 }}>
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <BarChart
              data={data}
              layout={horizontal ? "vertical" : "horizontal"}
              maxBarSize={36}
              margin={{ top: 10, right: 12, bottom: 0, left: 0 }}
            >
              <CartesianGrid stroke="var(--border-color-subtle)" horizontal={!horizontal} vertical={horizontal} />
              {horizontal ? (
                <XAxis
                  type="number"
                  allowDecimals={false}
                  axisLine={false}
                  tickLine={false}
                  tick={tick}
                  tickFormatter={formatValue}
                />
              ) : (
                <XAxis
                  dataKey="label"
                  axisLine={false}
                  tickLine={false}
                  tick={tick}
                  tickFormatter={shorten}
                  minTickGap={12}
                  interval="preserveStartEnd"
                />
              )}
              {horizontal ? (
                <YAxis
                  dataKey="label"
                  type="category"
                  width={108}
                  axisLine={false}
                  tickLine={false}
                  tick={tick}
                  tickFormatter={shorten}
                  interval={0}
                />
              ) : (
                <YAxis
                  allowDecimals={false}
                  width={showMinutes ? 72 : 48}
                  axisLine={false}
                  tickLine={false}
                  tick={tick}
                  tickFormatter={formatValue}
                />
              )}
              <Tooltip
                formatter={(value: number) => formatValue(value)}
                cursor={{ fill: "var(--background-color-layer-1)" }}
                contentStyle={{
                  background: "var(--background-color-surface-1)",
                  border: "1px solid var(--border-color-subtle)",
                  borderRadius: 8,
                  color: "var(--text-color-primary)",
                  maxWidth: 260,
                  whiteSpace: "normal",
                }}
                itemStyle={{ color: "var(--text-color-primary)" }}
              />
              <Bar
                isAnimationActive={false}
                dataKey="value"
                name={showMinutes ? t("workspace_reports.time") : t("workspace_reports.item_count")}
                fill={chartColor}
                radius={horizontal ? [0, 4, 4, 0] : [4, 4, 0, 0]}
                className={onPointClick ? "cursor-pointer" : undefined}
                onClick={
                  onPointClick
                    ? (barData) => {
                        const point = (barData as { payload?: TChartPoint })?.payload;
                        if (point) onPointClick(point);
                      }
                    : undefined
                }
              >
                {data.map((point) => (
                  <Cell key={point.id} fill={point.color ?? chartColor} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
    </>
  );
}
