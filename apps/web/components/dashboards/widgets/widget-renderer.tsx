/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { Button } from "@makeplane/propel/components/button";
import { useTranslation } from "@plane/i18n";
import type { TCustomDashboardWidget, TWidgetDataResponse } from "@plane/types";
import type { TCustomDashboardApiError } from "@/services/custom-dashboard.service";
import { getWidgetErrorMessage } from "../dashboard-helpers";
import { PieWidgetView, SeriesChartWidget } from "./series-chart-widgets";
import { CounterWidgetView, StatsWidgetView } from "./summary-widgets";
import { TwoDTableWidgetView, WorkItemTableWidgetView } from "./table-widgets";

type Props = {
  workspaceSlug: string;
  widget: TCustomDashboardWidget;
  response: TWidgetDataResponse | undefined;
  loading: boolean;
  error: TCustomDashboardApiError | null;
  hasPrevPage: boolean;
  onRetry: () => void;
  onNextPage: (cursor: string) => void;
  onPrevPage: () => void;
};

export function WidgetRenderer({
  workspaceSlug,
  widget,
  response,
  loading,
  error,
  hasPrevPage,
  onRetry,
  onNextPage,
  onPrevPage,
}: Props) {
  const { t } = useTranslation();

  if (loading && !response) {
    return (
      <div role="status" className="grid min-h-40 place-items-center text-body-xs-regular text-tertiary">
        {t("common.loading")}
      </div>
    );
  }

  if (error) {
    return (
      <div role="alert" className="flex min-h-40 flex-col items-center justify-center gap-3 p-4 text-center">
        <p className="text-body-xs-regular text-danger-primary">{getWidgetErrorMessage(error, t)}</p>
        <Button
          variant="secondary"
          type="button"
          size="sm"
          stretch="auto"
          onClick={onRetry}
          label={t("common.retry")}
        />
      </div>
    );
  }

  if (!response) {
    return (
      <div className="grid min-h-40 place-items-center text-body-xs-regular text-tertiary">
        {t("workspace_reports.no_data")}
      </div>
    );
  }

  if ((widget.type === "bar" || widget.type === "line") && (response.type === "bar" || response.type === "line")) {
    return <SeriesChartWidget widget={widget} data={response.data} />;
  }
  if (widget.type === "pie" && response.type === "pie") {
    return <PieWidgetView widget={widget} data={response.data} />;
  }
  if (widget.type === "counter" && response.type === "counter") {
    return <CounterWidgetView widget={widget} data={response.data} />;
  }
  if (widget.type === "stats" && response.type === "stats") {
    return <StatsWidgetView widget={widget} data={response.data} />;
  }
  if (widget.type === "2d_table" && response.type === "2d_table") {
    return <TwoDTableWidgetView widget={widget} data={response.data} />;
  }
  if (widget.type === "work_item_table" && response.type === "work_item_table") {
    return (
      <WorkItemTableWidgetView
        workspaceSlug={workspaceSlug}
        widget={widget}
        data={response.data}
        hasPrevPage={hasPrevPage}
        onNextPage={onNextPage}
        onPrevPage={onPrevPage}
      />
    );
  }

  return null;
}
