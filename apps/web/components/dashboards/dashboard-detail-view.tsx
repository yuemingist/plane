/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { observer } from "mobx-react";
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
import { useTranslation } from "@plane/i18n";
import type { TCustomDashboardWidget } from "@plane/types";
import { useCustomDashboard } from "@/hooks/store/use-custom-dashboard";
import { useAppRouter } from "@/hooks/use-app-router";
import type { TCustomDashboardApiError } from "@/services/custom-dashboard.service";
import { DashboardCloneModal, DashboardFormModal } from "./dashboard-form-modal";
import { DashboardGrid } from "./dashboard-grid";
import { DashboardShareModal } from "./dashboard-share-modal";
import { DashboardToolbar } from "./dashboard-toolbar";
import { WidgetEditorModal } from "./widget-editor-modal";

type Props = {
  workspaceSlug: string;
  dashboardId: string;
};

export const DashboardDetailView = observer(function DashboardDetailView({ workspaceSlug, dashboardId }: Props) {
  const { t } = useTranslation();
  const router = useAppRouter();
  const {
    getDashboardDetail,
    detailLoading,
    detailError,
    fetchDashboardDetail,
    deleteDashboard,
    loadAllWidgetData,
    abortBoardWidgetRequests,
  } = useCustomDashboard();

  const [isEditingLayout, setIsEditingLayout] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [cloneOpen, setCloneOpen] = useState(false);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [widgetEditorOpen, setWidgetEditorOpen] = useState(false);
  const [editingWidget, setEditingWidget] = useState<TCustomDashboardWidget | undefined>(undefined);

  const key = `${workspaceSlug}:${dashboardId}`;
  const dashboard = getDashboardDetail(workspaceSlug, dashboardId);
  const loading = Boolean(detailLoading[key]);
  const error = detailError[key] ?? null;

  useEffect(() => {
    let cancelled = false;
    void fetchDashboardDetail(workspaceSlug, dashboardId)
      .then((detail) => {
        if (!cancelled) {
          void loadAllWidgetData(workspaceSlug, dashboardId);
        }
        return detail;
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      abortBoardWidgetRequests(workspaceSlug, dashboardId);
    };
  }, [workspaceSlug, dashboardId, fetchDashboardDetail, loadAllWidgetData, abortBoardWidgetRequests]);

  const handleOpenAddWidget = () => {
    setEditingWidget(undefined);
    setWidgetEditorOpen(true);
  };

  const handleOpenEditWidget = (widget: TCustomDashboardWidget) => {
    setEditingWidget(widget);
    setWidgetEditorOpen(true);
  };

  const handleConfirmDeleteBoard = async () => {
    if (!dashboard || deleting) return;
    setDeleting(true);
    try {
      await deleteDashboard(workspaceSlug, dashboard.id);
      setToast({
        type: "success",
        title: t("common.success"),
        message: t("custom_dashboards.toasts.deleted"),
      });
      router.push(`/${workspaceSlug}/dashboards`);
    } catch (err) {
      const apiErr = err as TCustomDashboardApiError;
      setToast({
        type: "error",
        title: t("common.error.label"),
        message: apiErr.message || t("common.something_went_wrong"),
      });
    } finally {
      setDeleting(false);
    }
  };

  if (loading && !dashboard) {
    return (
      <p role="status" className="px-page-x py-6 text-body-sm-regular text-tertiary">
        {t("common.loading")}
      </p>
    );
  }

  if (error && !dashboard) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 px-page-x py-6">
        <span className="text-body-sm-regular text-danger-primary">
          {error.message || t("common.something_went_wrong")}
        </span>
        <Button
          variant="secondary"
          type="button"
          size="sm"
          stretch="auto"
          onClick={() => void fetchDashboardDetail(workspaceSlug, dashboardId)}
          label={t("common.retry")}
        />
      </div>
    );
  }

  if (!dashboard) {
    return null;
  }

  return (
    <div className="flex flex-col">
      <DashboardToolbar
        workspaceSlug={workspaceSlug}
        dashboard={dashboard}
        isEditingLayout={isEditingLayout}
        onToggleEditLayout={() => setIsEditingLayout((prev) => !prev)}
        onOpenSettings={() => setSettingsOpen(true)}
        onOpenShare={() => setShareOpen(true)}
        onOpenClone={() => setCloneOpen(true)}
        onDeleteBoard={() => setDeleteConfirmOpen(true)}
        onOpenAddWidget={handleOpenAddWidget}
      />

      <DashboardGrid
        workspaceSlug={workspaceSlug}
        dashboard={dashboard}
        isEditingLayout={isEditingLayout}
        onEditWidget={handleOpenEditWidget}
        onOpenAddWidget={handleOpenAddWidget}
      />

      <DashboardFormModal
        isOpen={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        workspaceSlug={workspaceSlug}
        dashboard={dashboard}
        onUpdated={() => void loadAllWidgetData(workspaceSlug, dashboard.id)}
      />

      <DashboardCloneModal
        isOpen={cloneOpen}
        onClose={() => setCloneOpen(false)}
        workspaceSlug={workspaceSlug}
        dashboard={dashboard}
        onCloned={(cloned) => router.push(`/${workspaceSlug}/dashboards/${cloned.id}`)}
      />

      {dashboard.my_access === "owner" && (
        <DashboardShareModal
          isOpen={shareOpen}
          onClose={() => setShareOpen(false)}
          workspaceSlug={workspaceSlug}
          dashboard={dashboard}
        />
      )}

      <WidgetEditorModal
        isOpen={widgetEditorOpen}
        onClose={() => setWidgetEditorOpen(false)}
        workspaceSlug={workspaceSlug}
        dashboard={dashboard}
        widget={editingWidget}
      />

      <Dialog open={deleteConfirmOpen} onOpenChange={(open) => !open && setDeleteConfirmOpen(false)}>
        <DialogContent size="sm">
          <DialogMain>
            <DialogHeader>
              <DialogHeading>
                <DialogTitle>{t("custom_dashboards.delete_confirm_title")}</DialogTitle>
              </DialogHeading>
            </DialogHeader>
            <DialogBody>
              <p className="text-body-xs-regular text-secondary">
                {t("custom_dashboards.delete_confirm_description", { name: dashboard.name })}
              </p>
            </DialogBody>
            <DialogActions>
              <Button
                variant="secondary"
                type="button"
                size="sm"
                stretch="auto"
                onClick={() => setDeleteConfirmOpen(false)}
                label={t("cancel")}
              />
              <Button
                variant="danger"
                type="button"
                size="sm"
                stretch="auto"
                loading={deleting}
                onClick={() => void handleConfirmDeleteBoard()}
                label={t("delete")}
              />
            </DialogActions>
          </DialogMain>
        </DialogContent>
      </Dialog>
    </div>
  );
});
