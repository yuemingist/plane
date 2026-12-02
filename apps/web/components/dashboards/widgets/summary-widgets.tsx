/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useTranslation } from "@plane/i18n";
import type { TCounterWidgetData, TCustomDashboardWidget, TStatsWidgetData } from "@plane/types";
import { formatShareBpPercent, getAxisLabel, getMetricLabel, localizeDashboardBucket } from "../dashboard-helpers";

type CounterWidget = Extract<TCustomDashboardWidget, { type: "counter" }>;
type StatsWidget = Extract<TCustomDashboardWidget, { type: "stats" }>;

export function CounterWidgetView({ widget, data }: { widget: CounterWidget; data: TCounterWidgetData }) {
  const { t, currentLocale } = useTranslation();
  const formattedValue = new Intl.NumberFormat(currentLocale).format(data.value);

  return (
    <div className="flex min-h-40 flex-col items-start justify-center gap-1 py-4">
      <div className="text-3xl font-semibold text-primary tabular-nums" data-testid={`counter-value-${widget.id}`}>
        {formattedValue}
      </div>
      <div className="text-body-xs-regular text-tertiary">{getMetricLabel(widget.config.metric, t)}</div>
    </div>
  );
}

export function StatsWidgetView({ widget, data }: { widget: StatsWidget; data: TStatsWidgetData }) {
  const { t, currentLocale } = useTranslation();
  const numberFmt = new Intl.NumberFormat(currentLocale);
  const axis = widget.config.group_by;

  if (data.groups.length === 0) {
    return (
      <div className="flex flex-col gap-2 py-2">
        <div className="text-heading-md-semibold text-primary tabular-nums">{numberFmt.format(data.total_value)}</div>
        <div className="text-body-xs-regular text-tertiary">{t("workspace_reports.no_data")}</div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-2">
        <div>
          <div className="text-heading-md-semibold text-primary tabular-nums">{numberFmt.format(data.total_value)}</div>
          <div className="text-caption-sm-regular text-tertiary">
            {getMetricLabel(widget.config.metric, t)}
            {axis ? ` · ${getAxisLabel(axis, t)}` : ""}
          </div>
        </div>
        {data.truncated && (
          <span className="text-caption-sm-regular text-tertiary">{t("custom_dashboards.truncated_notice")}</span>
        )}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-body-xs-regular">
          <thead>
            <tr className="border-b border-subtle text-tertiary">
              <th className="py-1.5 pr-3 font-medium">
                {axis ? getAxisLabel(axis, t) : t("custom_dashboards.fields.group")}
              </th>
              <th className="py-1.5 pr-3 text-right font-medium">{t("custom_dashboards.columns.count")}</th>
              <th className="py-1.5 text-right font-medium">{t("custom_dashboards.columns.share")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-subtle">
            {data.groups.map((row) => {
              const label = localizeDashboardBucket(axis, row.bucket, t);
              return (
                <tr key={row.bucket.key ?? "__null__"}>
                  <td className="py-1.5 pr-3 text-primary">{label}</td>
                  <td className="py-1.5 pr-3 text-right text-primary tabular-nums">{numberFmt.format(row.value)}</td>
                  <td className="py-1.5 text-right text-tertiary tabular-nums">{formatShareBpPercent(row.share_bp)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
