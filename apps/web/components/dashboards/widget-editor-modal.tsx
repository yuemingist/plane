/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { observer } from "mobx-react";
import { Badge } from "@makeplane/propel/components/badge";
import { Button } from "@makeplane/propel/components/button";
import {
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogHeading,
  DialogMain,
  DialogTitle,
} from "@makeplane/propel/components/dialog";
import { setToast } from "@plane/blocks/toast";
import {
  CUSTOM_DASHBOARD_LINE_INTERVALS,
  CUSTOM_DASHBOARD_METRICS,
  CUSTOM_DASHBOARD_TABLE_COLUMNS,
  CUSTOM_DASHBOARD_WIDGET_TYPES,
} from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import type {
  T2DTableWidgetConfig,
  TBarWidgetConfig,
  TCounterWidgetConfig,
  TCustomDashboardDetail,
  TCustomDashboardLineInterval,
  TCustomDashboardMetric,
  TCustomDashboardWidget,
  TCustomDashboardWidgetConfig,
  TCustomDashboardWidgetInput,
  TCustomDashboardWidgetType,
  TCustomDashboardWorkItemTableColumn,
  TLineWidgetConfig,
  TPieWidgetConfig,
  TReportAxis,
  TReportFilterParams,
  TStatsWidgetConfig,
  TWorkItemTableWidgetConfig,
} from "@plane/types";
import { REPORT_AXES } from "@/components/reports/chart-data";
import { useCustomDashboard } from "@/hooks/store/use-custom-dashboard";
import type { TCustomDashboardApiError } from "@/services/custom-dashboard.service";
import {
  buildDefaultWidgetInput,
  DEFAULT_WORK_ITEM_TABLE_COLUMNS,
  getAxisLabel,
  hasCompleteDateRange,
  sanitizeWidgetConfigForSubmit,
} from "./dashboard-helpers";

type Props = {
  isOpen: boolean;
  onClose: () => void;
  workspaceSlug: string;
  dashboard: TCustomDashboardDetail;
  widget?: TCustomDashboardWidget;
};

const LINE_AXES: (TReportAxis | "created_date")[] = ["created_date", ...REPORT_AXES];

export const WidgetEditorModal = observer(function WidgetEditorModal({
  isOpen,
  onClose,
  workspaceSlug,
  dashboard,
  widget,
}: Props) {
  const { t } = useTranslation();
  const { createWidget, updateWidget, getTempFilters } = useCustomDashboard();

  const isEditMode = Boolean(widget);
  const [widgetType, setWidgetType] = useState<TCustomDashboardWidgetType>("bar");
  const [title, setTitle] = useState("");
  const [config, setConfig] = useState<TCustomDashboardWidgetConfig>(() => buildDefaultWidgetInput("bar").config);
  const [widgetDateFrom, setWidgetDateFrom] = useState("");
  const [widgetDateTo, setWidgetDateTo] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg(null);
    if (widget) {
      setWidgetType(widget.type);
      setTitle(widget.title);
      setConfig({ ...widget.config });
      setWidgetDateFrom(widget.filters?.date_from ?? "");
      setWidgetDateTo(widget.filters?.date_to ?? "");
    } else {
      const defaults = buildDefaultWidgetInput("bar");
      setWidgetType(defaults.type);
      setTitle("");
      setConfig(defaults.config);
      setWidgetDateFrom("");
      setWidgetDateTo("");
    }
  }, [isOpen, widget]);

  const handleTypeChange = (nextType: TCustomDashboardWidgetType) => {
    if (isEditMode) return;
    setErrorMsg(null);
    setWidgetType(nextType);
    setConfig(buildDefaultWidgetInput(nextType).config);
  };

  const tempFilters = getTempFilters(workspaceSlug, dashboard.id);
  const effectiveDateFrom = widgetDateFrom || tempFilters.date_from || dashboard.filters.date_from;
  const effectiveDateTo = widgetDateTo || tempFilters.date_to || dashboard.filters.date_to;
  const isLineCreatedDate = widgetType === "line" && (config as TLineWidgetConfig).group_by === "created_date";
  const missingLineDateRange =
    isLineCreatedDate && !hasCompleteDateRange({ date_from: effectiveDateFrom, date_to: effectiveDateTo });

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setErrorMsg(t("custom_dashboards.validation.widget_title_required"));
      return;
    }
    if (trimmedTitle.length > 120) {
      setErrorMsg(t("custom_dashboards.validation.widget_title_max"));
      return;
    }

    if (widgetType === "2d_table") {
      const tableCfg = config as T2DTableWidgetConfig;
      if (tableCfg.rows_by === tableCfg.columns_by) {
        setErrorMsg(t("custom_dashboards.validation.two_d_axes_distinct"));
        return;
      }
    }

    if (widgetType === "work_item_table") {
      const listCfg = config as TWorkItemTableWidgetConfig;
      if (!listCfg.columns || listCfg.columns.length === 0) {
        setErrorMsg(t("custom_dashboards.validation.table_columns_required"));
        return;
      }
    }

    const sanitizedConfig = sanitizeWidgetConfigForSubmit(widgetType, config);
    const nextFilters: TReportFilterParams = {
      ...widget?.filters,
      ...(widgetDateFrom ? { date_from: widgetDateFrom } : { date_from: undefined }),
      ...(widgetDateTo ? { date_to: widgetDateTo } : { date_to: undefined }),
    };
    if (!nextFilters.date_from) delete nextFilters.date_from;
    if (!nextFilters.date_to) delete nextFilters.date_to;

    setSubmitting(true);
    setErrorMsg(null);
    try {
      if (widget) {
        await updateWidget(workspaceSlug, dashboard.id, widget.id, {
          title: trimmedTitle,
          config: sanitizedConfig,
          filters: nextFilters,
        });
        setToast({
          type: "success",
          title: t("common.success"),
          message: t("custom_dashboards.toasts.widget_updated"),
        });
      } else {
        await createWidget(workspaceSlug, dashboard.id, {
          type: widgetType,
          title: trimmedTitle,
          config: sanitizedConfig,
          ...(Object.keys(nextFilters).length > 0 ? { filters: nextFilters } : {}),
        } as TCustomDashboardWidgetInput);
        setToast({
          type: "success",
          title: t("common.success"),
          message: t("custom_dashboards.toasts.widget_created"),
        });
      }
      onClose();
    } catch (error) {
      const apiErr = error as TCustomDashboardApiError;
      setErrorMsg(apiErr.message || t("common.something_went_wrong"));
    } finally {
      setSubmitting(false);
    }
  };

  const renderMetricSelect = (
    metric: TCustomDashboardMetric | undefined,
    onChange: (m: TCustomDashboardMetric) => void
  ) => (
    <label className="block space-y-1">
      <span className="text-body-xs-semibold text-primary">{t("custom_dashboards.fields.metric")}</span>
      <select
        value={metric ?? "issue_count"}
        onChange={(event) => onChange(event.target.value as TCustomDashboardMetric)}
        className="w-full rounded-md border border-subtle bg-surface-1 px-2.5 py-1.5 text-body-xs-regular text-primary"
      >
        {CUSTOM_DASHBOARD_METRICS.map((item) => (
          <option key={item} value={item}>
            {t(`custom_dashboards.metrics.${item}`)}
          </option>
        ))}
      </select>
    </label>
  );

  const renderTypeSpecificConfig = () => {
    switch (widgetType) {
      case "bar": {
        const cfg = config as TBarWidgetConfig;
        return (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block space-y-1">
              <span className="text-body-xs-semibold text-primary">{t("custom_dashboards.fields.group_by")}</span>
              <select
                value={cfg.group_by}
                onChange={(event) => setConfig({ ...cfg, group_by: event.target.value as TReportAxis })}
                className="w-full rounded-md border border-subtle bg-surface-1 px-2.5 py-1.5 text-body-xs-regular text-primary"
              >
                {REPORT_AXES.map((axis) => (
                  <option key={axis} value={axis}>
                    {getAxisLabel(axis, t)}
                  </option>
                ))}
              </select>
            </label>
            {renderMetricSelect(cfg.metric, (metric) => setConfig({ ...cfg, metric }))}
            <label className="block space-y-1">
              <span className="text-body-xs-semibold text-primary">{t("custom_dashboards.fields.limit")}</span>
              <input
                type="number"
                min={1}
                max={50}
                value={cfg.limit ?? 15}
                onChange={(event) => setConfig({ ...cfg, limit: Number(event.target.value) || 15 })}
                className="w-full rounded-md border border-subtle bg-surface-1 px-2.5 py-1.5 text-body-xs-regular text-primary"
              />
            </label>
          </div>
        );
      }
      case "line": {
        const cfg = config as TLineWidgetConfig;
        return (
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block space-y-1">
                <span className="text-body-xs-semibold text-primary">{t("custom_dashboards.fields.group_by")}</span>
                <select
                  value={cfg.group_by}
                  onChange={(event) =>
                    setConfig({ ...cfg, group_by: event.target.value as TReportAxis | "created_date" })
                  }
                  className="w-full rounded-md border border-subtle bg-surface-1 px-2.5 py-1.5 text-body-xs-regular text-primary"
                >
                  {LINE_AXES.map((axis) => (
                    <option key={axis} value={axis}>
                      {getAxisLabel(axis, t)}
                    </option>
                  ))}
                </select>
              </label>

              {cfg.group_by === "created_date" && (
                <label className="block space-y-1">
                  <span className="text-body-xs-semibold text-primary">{t("custom_dashboards.fields.interval")}</span>
                  <select
                    value={cfg.interval ?? "day"}
                    onChange={(event) =>
                      setConfig({ ...cfg, interval: event.target.value as TCustomDashboardLineInterval })
                    }
                    className="w-full rounded-md border border-subtle bg-surface-1 px-2.5 py-1.5 text-body-xs-regular text-primary"
                  >
                    {CUSTOM_DASHBOARD_LINE_INTERVALS.map((interval) => (
                      <option key={interval} value={interval}>
                        {t(`custom_dashboards.intervals.${interval}`)}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              {renderMetricSelect(cfg.metric, (metric) => setConfig({ ...cfg, metric }))}

              <label className="block space-y-1">
                <span className="text-body-xs-semibold text-primary">{t("custom_dashboards.fields.limit")}</span>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={cfg.limit ?? 30}
                  onChange={(event) => setConfig({ ...cfg, limit: Number(event.target.value) || 30 })}
                  className="w-full rounded-md border border-subtle bg-surface-1 px-2.5 py-1.5 text-body-xs-regular text-primary"
                />
              </label>
            </div>

            {missingLineDateRange && (
              <p
                role="note"
                className="rounded-md border border-warning-subtle bg-warning-subtle/15 px-3 py-2 text-caption-sm-regular text-primary"
              >
                {t("custom_dashboards.hints.line_date_range_required")}
              </p>
            )}
          </div>
        );
      }
      case "pie": {
        const cfg = config as TPieWidgetConfig;
        return (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block space-y-1">
              <span className="text-body-xs-semibold text-primary">{t("custom_dashboards.fields.group_by")}</span>
              <select
                value={cfg.group_by}
                onChange={(event) => setConfig({ ...cfg, group_by: event.target.value as TReportAxis })}
                className="w-full rounded-md border border-subtle bg-surface-1 px-2.5 py-1.5 text-body-xs-regular text-primary"
              >
                {REPORT_AXES.map((axis) => (
                  <option key={axis} value={axis}>
                    {getAxisLabel(axis, t)}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-body-xs-semibold text-primary">{t("custom_dashboards.fields.variant")}</span>
              <select
                value={cfg.variant ?? "donut"}
                onChange={(event) => setConfig({ ...cfg, variant: event.target.value as "pie" | "donut" })}
                className="w-full rounded-md border border-subtle bg-surface-1 px-2.5 py-1.5 text-body-xs-regular text-primary"
              >
                <option value="donut">{t("custom_dashboards.pie_variants.donut")}</option>
                <option value="pie">{t("custom_dashboards.pie_variants.pie")}</option>
              </select>
            </label>
            {renderMetricSelect(cfg.metric, (metric) => setConfig({ ...cfg, metric }))}
            <label className="block space-y-1">
              <span className="text-body-xs-semibold text-primary">{t("custom_dashboards.fields.limit")}</span>
              <input
                type="number"
                min={1}
                max={20}
                value={cfg.limit ?? 10}
                onChange={(event) => setConfig({ ...cfg, limit: Number(event.target.value) || 10 })}
                className="w-full rounded-md border border-subtle bg-surface-1 px-2.5 py-1.5 text-body-xs-regular text-primary"
              />
            </label>
          </div>
        );
      }
      case "counter": {
        const cfg = config as TCounterWidgetConfig;
        return renderMetricSelect(cfg.metric, (metric) => setConfig({ ...cfg, metric }));
      }
      case "stats": {
        const cfg = config as TStatsWidgetConfig;
        return (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block space-y-1">
              <span className="text-body-xs-semibold text-primary">{t("custom_dashboards.fields.group_by")}</span>
              <select
                value={cfg.group_by ?? "state"}
                onChange={(event) => setConfig({ ...cfg, group_by: event.target.value as TReportAxis })}
                className="w-full rounded-md border border-subtle bg-surface-1 px-2.5 py-1.5 text-body-xs-regular text-primary"
              >
                {REPORT_AXES.map((axis) => (
                  <option key={axis} value={axis}>
                    {getAxisLabel(axis, t)}
                  </option>
                ))}
              </select>
            </label>
            {renderMetricSelect(cfg.metric, (metric) => setConfig({ ...cfg, metric }))}
            <label className="block space-y-1">
              <span className="text-body-xs-semibold text-primary">{t("custom_dashboards.fields.limit")}</span>
              <input
                type="number"
                min={1}
                max={50}
                value={cfg.limit ?? 15}
                onChange={(event) => setConfig({ ...cfg, limit: Number(event.target.value) || 15 })}
                className="w-full rounded-md border border-subtle bg-surface-1 px-2.5 py-1.5 text-body-xs-regular text-primary"
              />
            </label>
          </div>
        );
      }
      case "2d_table": {
        const cfg = config as T2DTableWidgetConfig;
        return (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="block space-y-1">
              <span className="text-body-xs-semibold text-primary">{t("custom_dashboards.fields.rows_by")}</span>
              <select
                value={cfg.rows_by}
                onChange={(event) => setConfig({ ...cfg, rows_by: event.target.value as TReportAxis })}
                className="w-full rounded-md border border-subtle bg-surface-1 px-2.5 py-1.5 text-body-xs-regular text-primary"
              >
                {REPORT_AXES.map((axis) => (
                  <option key={axis} value={axis}>
                    {getAxisLabel(axis, t)}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-body-xs-semibold text-primary">{t("custom_dashboards.fields.columns_by")}</span>
              <select
                value={cfg.columns_by}
                onChange={(event) => setConfig({ ...cfg, columns_by: event.target.value as TReportAxis })}
                className="w-full rounded-md border border-subtle bg-surface-1 px-2.5 py-1.5 text-body-xs-regular text-primary"
              >
                {REPORT_AXES.map((axis) => (
                  <option key={axis} value={axis}>
                    {getAxisLabel(axis, t)}
                  </option>
                ))}
              </select>
            </label>
            {renderMetricSelect(cfg.metric, (metric) => setConfig({ ...cfg, metric }))}
          </div>
        );
      }
      case "work_item_table": {
        const cfg = config as TWorkItemTableWidgetConfig;
        const selectedColumns = cfg.columns ?? DEFAULT_WORK_ITEM_TABLE_COLUMNS;
        const toggleColumn = (col: TCustomDashboardWorkItemTableColumn) => {
          const exists = selectedColumns.includes(col);
          const next = exists ? selectedColumns.filter((c) => c !== col) : [...selectedColumns, col];
          setConfig({ ...cfg, columns: next });
        };
        return (
          <div className="space-y-3">
            <div className="space-y-1.5">
              <span className="block text-body-xs-semibold text-primary">
                {t("custom_dashboards.fields.table_columns")}
              </span>
              <div className="flex flex-wrap gap-3">
                {CUSTOM_DASHBOARD_TABLE_COLUMNS.map((column) => (
                  <label key={column} className="flex items-center gap-1.5 text-body-xs-regular text-primary">
                    <input
                      type="checkbox"
                      checked={selectedColumns.includes(column)}
                      onChange={() => toggleColumn(column)}
                    />
                    <span>{t(`custom_dashboards.table_columns.${column}`)}</span>
                  </label>
                ))}
              </div>
            </div>

            <label className="block space-y-1">
              <span className="text-body-xs-semibold text-primary">{t("custom_dashboards.fields.page_size")}</span>
              <input
                type="number"
                min={1}
                max={100}
                value={cfg.page_size ?? 20}
                onChange={(event) => setConfig({ ...cfg, page_size: Number(event.target.value) || 20 })}
                className="w-32 rounded-md border border-subtle bg-surface-1 px-2.5 py-1.5 text-body-xs-regular text-primary"
              />
            </label>
          </div>
        );
      }
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="md">
        <DialogMain>
          <form onSubmit={(event) => void handleSubmit(event)}>
            <DialogHeader>
              <DialogHeading>
                <DialogTitle>
                  {isEditMode ? t("custom_dashboards.edit_widget") : t("custom_dashboards.add_widget")}
                </DialogTitle>
              </DialogHeading>
            </DialogHeader>
            <DialogBody>
              <div className="space-y-4">
                {errorMsg && (
                  <p
                    role="alert"
                    className="rounded-md border border-danger-subtle bg-danger-subtle/20 px-3 py-2 text-body-xs-regular text-danger-primary"
                  >
                    {errorMsg}
                  </p>
                )}

                <div className="space-y-1.5">
                  <span className="block text-body-xs-semibold text-primary">
                    {t("custom_dashboards.fields.widget_type")}
                  </span>
                  {isEditMode ? (
                    <div className="flex items-center gap-2">
                      <Badge size="sm" variant="neutral" label={t(`custom_dashboards.widget_types.${widgetType}`)} />
                      <span className="text-caption-sm-regular text-tertiary">
                        {t("custom_dashboards.hints.widget_type_immutable")}
                      </span>
                    </div>
                  ) : (
                    <select
                      aria-label={t("custom_dashboards.fields.widget_type")}
                      value={widgetType}
                      onChange={(event) => handleTypeChange(event.target.value as TCustomDashboardWidgetType)}
                      className="w-full rounded-md border border-subtle bg-surface-1 px-2.5 py-1.5 text-body-sm-regular text-primary"
                    >
                      {CUSTOM_DASHBOARD_WIDGET_TYPES.map((typeOption) => (
                        <option key={typeOption} value={typeOption}>
                          {t(`custom_dashboards.widget_types.${typeOption}`)}
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                <label className="block space-y-1.5">
                  <span className="text-body-xs-semibold text-primary">
                    {t("custom_dashboards.fields.widget_title")}
                  </span>
                  <input
                    type="text"
                    maxLength={120}
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                    placeholder={t("custom_dashboards.placeholders.widget_title")}
                    className="w-full rounded-md border border-subtle bg-surface-1 px-3 py-2 text-body-sm-regular text-primary focus:border-accent-strong focus:outline-none"
                  />
                </label>

                {renderTypeSpecificConfig()}

                <div className="grid grid-cols-1 gap-3 border-t border-subtle pt-3 sm:grid-cols-2">
                  <label className="block space-y-1">
                    <span className="text-body-xs-semibold text-primary">
                      {t("custom_dashboards.fields.widget_date_from")}
                    </span>
                    <input
                      type="date"
                      value={widgetDateFrom}
                      onChange={(event) => setWidgetDateFrom(event.target.value)}
                      className="w-full rounded-md border border-subtle bg-surface-1 px-2.5 py-1.5 text-body-xs-regular text-primary"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-body-xs-semibold text-primary">
                      {t("custom_dashboards.fields.widget_date_to")}
                    </span>
                    <input
                      type="date"
                      value={widgetDateTo}
                      onChange={(event) => setWidgetDateTo(event.target.value)}
                      className="w-full rounded-md border border-subtle bg-surface-1 px-2.5 py-1.5 text-body-xs-regular text-primary"
                    />
                  </label>
                </div>
              </div>
            </DialogBody>
            <DialogActions>
              <Button
                variant="secondary"
                type="button"
                size="sm"
                stretch="auto"
                onClick={onClose}
                label={t("cancel")}
              />
              <Button
                variant="primary"
                type="submit"
                size="sm"
                stretch="auto"
                loading={submitting}
                label={isEditMode ? t("save") : t("add")}
              />
            </DialogActions>
          </form>
        </DialogMain>
      </DialogContent>
    </Dialog>
  );
});
