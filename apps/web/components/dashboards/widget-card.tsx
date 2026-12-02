/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useRef, useState } from "react";
import { combine } from "@atlaskit/pragmatic-drag-and-drop/combine";
import { draggable, dropTargetForElements } from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import { observer } from "mobx-react";
import { DeleteOutline, EditOutline, GripOutline, RefreshOutline } from "@makeplane/propel/icons";
import { Button } from "@makeplane/propel/components/button";
import { CUSTOM_DASHBOARD_COL_SPANS, CUSTOM_DASHBOARD_ROW_SPANS } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import type {
  TCustomDashboardColSpan,
  TCustomDashboardGridItem,
  TCustomDashboardRowSpan,
  TCustomDashboardWidget,
} from "@plane/types";
import { cn } from "@plane/utils";
import { useCustomDashboard } from "@/hooks/store/use-custom-dashboard";
import { getDashboardGridColClass, getDashboardGridRowClass } from "./dashboard-helpers";
import { WidgetRenderer } from "./widgets/widget-renderer";

type Props = {
  workspaceSlug: string;
  dashboardId: string;
  widget: TCustomDashboardWidget;
  layoutItem: TCustomDashboardGridItem;
  canEdit: boolean;
  isEditingLayout: boolean;
  onResize: (widgetId: string, colSpan: TCustomDashboardColSpan, rowSpan: TCustomDashboardRowSpan) => void;
  onEditWidget: (widget: TCustomDashboardWidget) => void;
  onDeleteWidget: (widget: TCustomDashboardWidget) => void;
};

export const WidgetCard = observer(function WidgetCard({
  workspaceSlug,
  dashboardId,
  widget,
  layoutItem,
  canEdit,
  isEditingLayout,
  onResize,
  onEditWidget,
  onDeleteWidget,
}: Props) {
  const { t } = useTranslation();
  const { getWidgetData, isWidgetLoading, getWidgetError, fetchWidgetData } = useCustomDashboard();

  const cardRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<HTMLButtonElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [cursorHistory, setCursorHistory] = useState<(string | undefined)[]>([]);
  const [currentCursor, setCurrentCursor] = useState<string | undefined>(undefined);

  useEffect(() => {
    const element = cardRef.current;
    const handle = handleRef.current;
    if (!element || !handle || !canEdit || !isEditingLayout) return;

    return combine(
      draggable({
        element,
        dragHandle: handle,
        getInitialData: () => ({ type: "dashboard-widget", widgetId: widget.id }),
        onDragStart: () => setIsDragging(true),
        onDrop: () => setIsDragging(false),
      }),
      dropTargetForElements({
        element,
        canDrop: ({ source }) => source.data.type === "dashboard-widget" && source.data.widgetId !== widget.id,
        getData: () => ({ type: "dashboard-widget-target", widgetId: widget.id }),
        onDragEnter: () => setIsDragOver(true),
        onDragLeave: () => setIsDragOver(false),
        onDrop: () => setIsDragOver(false),
      })
    );
  }, [canEdit, isEditingLayout, widget.id]);

  const response = getWidgetData(workspaceSlug, dashboardId, widget.id);
  const loading = isWidgetLoading(workspaceSlug, dashboardId, widget.id);
  const error = getWidgetError(workspaceSlug, dashboardId, widget.id);

  const pageSize = widget.type === "work_item_table" ? widget.config.page_size : undefined;

  const handleRetry = () => {
    void fetchWidgetData(workspaceSlug, dashboardId, widget.id, {
      ...(pageSize !== undefined ? { per_page: pageSize } : {}),
      ...(currentCursor ? { cursor: currentCursor } : {}),
    });
  };

  const handleNextPage = (nextCursor: string) => {
    setCursorHistory((prev) => [...prev, currentCursor]);
    setCurrentCursor(nextCursor);
    void fetchWidgetData(workspaceSlug, dashboardId, widget.id, {
      ...(pageSize !== undefined ? { per_page: pageSize } : {}),
      cursor: nextCursor,
    });
  };

  const handlePrevPage = () => {
    const nextHistory = [...cursorHistory];
    const prevCursor = nextHistory.pop();
    setCursorHistory(nextHistory);
    setCurrentCursor(prevCursor);
    void fetchWidgetData(workspaceSlug, dashboardId, widget.id, {
      ...(pageSize !== undefined ? { per_page: pageSize } : {}),
      ...(prevCursor ? { cursor: prevCursor } : {}),
    });
  };

  return (
    <section
      ref={cardRef}
      data-testid={`widget-card-${widget.id}`}
      className={cn(
        "flex flex-col rounded-lg border border-subtle bg-surface-1 p-4 transition-colors",
        getDashboardGridColClass(layoutItem.col_span),
        getDashboardGridRowClass(layoutItem.row_span),
        isDragging && "opacity-50",
        isDragOver && "border-accent-strong bg-accent-subtle/5"
      )}
    >
      <header className="mb-3 flex flex-wrap items-start justify-between gap-2 border-b border-subtle pb-2">
        <div className="flex min-w-0 items-center gap-2">
          {canEdit && isEditingLayout && (
            <button
              ref={handleRef}
              type="button"
              aria-label={t("custom_dashboards.actions.drag_widget")}
              className="cursor-grab rounded p-1 text-tertiary hover:bg-layer-1 hover:text-primary active:cursor-grabbing"
            >
              <GripOutline className="size-4" />
            </button>
          )}
          <div className="min-w-0">
            <h2 className="truncate text-body-sm-semibold text-primary">{widget.title}</h2>
            <p className="text-caption-sm-regular text-tertiary">
              {t(`custom_dashboards.widget_types.${widget.type}`)}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {canEdit && isEditingLayout && (
            <div className="mr-1 flex items-center gap-1">
              <select
                aria-label={`${widget.title} ${t("custom_dashboards.fields.col_span")}`}
                value={layoutItem.col_span}
                onChange={(event) =>
                  onResize(widget.id, Number(event.target.value) as TCustomDashboardColSpan, layoutItem.row_span)
                }
                className="rounded border border-subtle bg-surface-1 px-1.5 py-0.5 text-caption-sm-regular text-primary"
              >
                {CUSTOM_DASHBOARD_COL_SPANS.map((span) => (
                  <option key={span} value={span}>
                    {span}/12
                  </option>
                ))}
              </select>
              <select
                aria-label={`${widget.title} ${t("custom_dashboards.fields.row_span")}`}
                value={layoutItem.row_span}
                onChange={(event) =>
                  onResize(widget.id, layoutItem.col_span, Number(event.target.value) as TCustomDashboardRowSpan)
                }
                className="rounded border border-subtle bg-surface-1 px-1.5 py-0.5 text-caption-sm-regular text-primary"
              >
                {CUSTOM_DASHBOARD_ROW_SPANS.map((span) => (
                  <option key={span} value={span}>
                    {span}x
                  </option>
                ))}
              </select>
            </div>
          )}

          <Button
            variant="ghost"
            type="button"
            size="sm"
            stretch="auto"
            aria-label={t("custom_dashboards.actions.refresh_widget")}
            onClick={handleRetry}
            icon={<RefreshOutline className="size-3.5" />}
            label=""
          />

          {canEdit && (
            <>
              <Button
                variant="ghost"
                type="button"
                size="sm"
                stretch="auto"
                aria-label={t("custom_dashboards.actions.edit_widget")}
                onClick={() => onEditWidget(widget)}
                icon={<EditOutline className="size-3.5" />}
                label=""
              />
              <Button
                variant="ghost"
                type="button"
                size="sm"
                stretch="auto"
                aria-label={t("custom_dashboards.actions.delete_widget")}
                onClick={() => onDeleteWidget(widget)}
                icon={<DeleteOutline className="size-3.5" />}
                label=""
              />
            </>
          )}
        </div>
      </header>

      <div className="min-w-0 flex-1">
        <WidgetRenderer
          workspaceSlug={workspaceSlug}
          widget={widget}
          response={response}
          loading={loading}
          error={error}
          hasPrevPage={cursorHistory.length > 0}
          onRetry={handleRetry}
          onNextPage={handleNextPage}
          onPrevPage={handlePrevPage}
        />
      </div>
    </section>
  );
});
