/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useMemo } from "react";
import { monitorForElements } from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import { orderBy } from "lodash-es";
import { observer } from "mobx-react";
import { Button } from "@makeplane/propel/components/button";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type {
  TCustomDashboardColSpan,
  TCustomDashboardDetail,
  TCustomDashboardGridInputItem,
  TCustomDashboardGridItem,
  TCustomDashboardRowSpan,
  TCustomDashboardWidget,
} from "@plane/types";
import { useCustomDashboard } from "@/hooks/store/use-custom-dashboard";
import type { TCustomDashboardApiError } from "@/services/custom-dashboard.service";
import { canEditDashboard } from "./dashboard-helpers";
import { WidgetCard } from "./widget-card";

type Props = {
  workspaceSlug: string;
  dashboard: TCustomDashboardDetail;
  isEditingLayout: boolean;
  onEditWidget: (widget: TCustomDashboardWidget) => void;
  onOpenAddWidget: () => void;
};

export const DashboardGrid = observer(function DashboardGrid({
  workspaceSlug,
  dashboard,
  isEditingLayout,
  onEditWidget,
  onOpenAddWidget,
}: Props) {
  const { t } = useTranslation();
  const { updateLayout, deleteWidget } = useCustomDashboard();

  const canEdit = canEditDashboard(dashboard.my_access);

  const orderedEntries = useMemo(() => {
    const widgetMap = new Map(dashboard.widgets.map((widget) => [widget.id, widget]));
    const sortedLayout = orderBy(dashboard.layout.items, ["order"], ["asc"]);
    const entries: { layoutItem: TCustomDashboardGridItem; widget: TCustomDashboardWidget }[] = [];
    const seen = new Set<string>();

    for (const item of sortedLayout) {
      const widget = widgetMap.get(item.widget_id);
      if (!widget) continue;
      seen.add(widget.id);
      entries.push({ layoutItem: item, widget });
    }

    for (const widget of dashboard.widgets) {
      if (seen.has(widget.id)) continue;
      entries.push({
        widget,
        layoutItem: {
          widget_id: widget.id,
          order: entries.length,
          x: 0,
          y: entries.length,
          col_span: 6,
          row_span: 1,
        },
      });
    }

    return entries;
  }, [dashboard.layout.items, dashboard.widgets]);

  const persistLayout = async (items: TCustomDashboardGridInputItem[]) => {
    try {
      await updateLayout(workspaceSlug, dashboard.id, items);
    } catch (error) {
      const apiErr = error as TCustomDashboardApiError;
      setToast({
        type: "error",
        title: t("common.error.label"),
        message: apiErr.message || t("common.something_went_wrong"),
      });
    }
  };

  useEffect(() => {
    if (!canEdit || !isEditingLayout) return;

    return monitorForElements({
      canMonitor: ({ source }) => source.data.type === "dashboard-widget",
      onDrop: ({ source, location }) => {
        const targetRecord = location.current.dropTargets[0];
        const sourceId = source.data.widgetId as string | undefined;
        const targetId = targetRecord?.data.widgetId as string | undefined;
        if (!sourceId || !targetId || sourceId === targetId) return;

        const next = [...orderedEntries];
        const fromIndex = next.findIndex((entry) => entry.widget.id === sourceId);
        const toIndex = next.findIndex((entry) => entry.widget.id === targetId);
        if (fromIndex < 0 || toIndex < 0) return;

        const [moved] = next.splice(fromIndex, 1);
        next.splice(toIndex, 0, moved);

        void persistLayout(
          next.map((entry) => ({
            widget_id: entry.widget.id,
            col_span: entry.layoutItem.col_span,
            row_span: entry.layoutItem.row_span,
          }))
        );
      },
    });
  });

  const handleResize = (widgetId: string, colSpan: TCustomDashboardColSpan, rowSpan: TCustomDashboardRowSpan) => {
    if (!canEdit) return;
    const nextItems: TCustomDashboardGridInputItem[] = orderedEntries.map((entry) => ({
      widget_id: entry.widget.id,
      col_span: entry.widget.id === widgetId ? colSpan : entry.layoutItem.col_span,
      row_span: entry.widget.id === widgetId ? rowSpan : entry.layoutItem.row_span,
    }));
    void persistLayout(nextItems);
  };

  const handleDeleteWidget = async (widget: TCustomDashboardWidget) => {
    if (!canEdit) return;
    try {
      await deleteWidget(workspaceSlug, dashboard.id, widget.id);
      setToast({
        type: "success",
        title: t("common.success"),
        message: t("custom_dashboards.toasts.widget_deleted"),
      });
    } catch (error) {
      const apiErr = error as TCustomDashboardApiError;
      setToast({
        type: "error",
        title: t("common.error.label"),
        message: apiErr.message || t("common.something_went_wrong"),
      });
    }
  };

  if (orderedEntries.length === 0) {
    return (
      <div className="px-page-x py-10">
        <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-subtle bg-surface-1 p-10 text-center">
          <p className="text-body-sm-medium text-primary">{t("custom_dashboards.empty_widgets.title")}</p>
          <p className="text-body-xs-regular text-tertiary">{t("custom_dashboards.empty_widgets.description")}</p>
          {canEdit && (
            <Button
              variant="primary"
              type="button"
              size="sm"
              stretch="auto"
              onClick={onOpenAddWidget}
              label={t("custom_dashboards.actions.add_widget")}
            />
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-12 gap-4 px-page-x py-6">
      {orderedEntries.map(({ layoutItem, widget }) => (
        <WidgetCard
          key={widget.id}
          workspaceSlug={workspaceSlug}
          dashboardId={dashboard.id}
          widget={widget}
          layoutItem={layoutItem}
          canEdit={canEdit}
          isEditingLayout={isEditingLayout}
          onResize={handleResize}
          onEditWidget={onEditWidget}
          onDeleteWidget={(target) => void handleDeleteWidget(target)}
        />
      ))}
    </div>
  );
});
