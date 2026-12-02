/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useMemo, useState } from "react";
import { format, parseISO } from "date-fns";
import { observer } from "mobx-react";
import {
  AddOutline,
  CopyOutline,
  DeleteOutline,
  EditOutline,
  GlobeOutline,
  LockOutline,
  RefreshOutline,
  SettingsOutline,
  ShareOutline,
} from "@makeplane/propel/icons";
import { Badge } from "@makeplane/propel/components/badge";
import { Button } from "@makeplane/propel/components/button";
import { DateRangeSelect } from "@plane/blocks/property-select";
import type { DateRangeValue } from "@plane/blocks/property-select";
import { setToast } from "@plane/blocks/toast";
import { CUSTOM_DASHBOARD_MAX_WIDGETS, STATE_GROUPS } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import type { TCustomDashboardDetail, TReportFilterParams, TReportGroup, TReportPriority } from "@plane/types";
import { MemberSelect } from "@/components/dropdowns/member/member-select";
import { ProjectSelect } from "@/components/dropdowns/project/project-select";
import { useCustomDashboard } from "@/hooks/store/use-custom-dashboard";
import type { TCustomDashboardApiError } from "@/services/custom-dashboard.service";
import { canEditDashboard, canManageDashboardOwnership, hasActiveFilterOverrides } from "./dashboard-helpers";

const PRIORITIES: TReportPriority[] = ["urgent", "high", "medium", "low", "none"];
const STATE_GROUP_KEYS = Object.keys(STATE_GROUPS) as TReportGroup[];

type Props = {
  workspaceSlug: string;
  dashboard: TCustomDashboardDetail;
  isEditingLayout: boolean;
  onToggleEditLayout: () => void;
  onOpenSettings: () => void;
  onOpenShare: () => void;
  onOpenClone: () => void;
  onDeleteBoard: () => void;
  onOpenAddWidget: () => void;
};

export const DashboardToolbar = observer(function DashboardToolbar({
  workspaceSlug,
  dashboard,
  isEditingLayout,
  onToggleEditLayout,
  onOpenSettings,
  onOpenShare,
  onOpenClone,
  onDeleteBoard,
  onOpenAddWidget,
}: Props) {
  const { t } = useTranslation();
  const {
    getTempFilters,
    setTempFilters,
    loadAllWidgetData,
    updateDashboard,
    revisionConflictByBoard,
    clearRevisionConflict,
  } = useCustomDashboard();

  const [savingDefaultFilters, setSavingDefaultFilters] = useState(false);

  const canEdit = canEditDashboard(dashboard.my_access);
  const isOwner = canManageDashboardOwnership(dashboard.my_access);
  const widgetLimitReached = dashboard.widgets.length >= CUSTOM_DASHBOARD_MAX_WIDGETS;
  const hasConflict = Boolean(revisionConflictByBoard[`${workspaceSlug}:${dashboard.id}`]);

  const tempFilters = getTempFilters(workspaceSlug, dashboard.id);
  const hasOverrides = hasActiveFilterOverrides(dashboard.filters, tempFilters);

  const allowedProjectIds = useMemo(() => new Set(dashboard.project_ids), [dashboard.project_ids]);

  const dateRangeValue: DateRangeValue = useMemo(
    () => ({
      from: tempFilters.date_from ? parseISO(tempFilters.date_from) : null,
      to: tempFilters.date_to ? parseISO(tempFilters.date_to) : null,
    }),
    [tempFilters.date_from, tempFilters.date_to]
  );

  const applyTempFilters = (next: TReportFilterParams) => {
    setTempFilters(workspaceSlug, dashboard.id, next);
    void loadAllWidgetData(workspaceSlug, dashboard.id);
  };

  const handleResetTempFilters = () => {
    applyTempFilters({ ...dashboard.filters });
  };

  const handleSaveDefaultFilters = async () => {
    if (!canEdit || savingDefaultFilters) return;
    setSavingDefaultFilters(true);
    try {
      await updateDashboard(workspaceSlug, dashboard.id, { filters: tempFilters });
      setToast({
        type: "success",
        title: t("common.success"),
        message: t("custom_dashboards.toasts.filters_saved"),
      });
    } catch (error) {
      const apiErr = error as TCustomDashboardApiError;
      setToast({
        type: "error",
        title: t("common.error.label"),
        message: apiErr.message || t("common.something_went_wrong"),
      });
    } finally {
      setSavingDefaultFilters(false);
    }
  };

  return (
    <div className="space-y-3 border-b border-subtle bg-surface-1 px-page-x py-4">
      {hasConflict && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning-subtle bg-warning-subtle/15 px-3 py-2 text-body-xs-regular text-primary"
        >
          <span>{t("custom_dashboards.errors.revision_conflict")}</span>
          <Button
            variant="ghost"
            type="button"
            size="sm"
            stretch="auto"
            onClick={() => clearRevisionConflict(workspaceSlug, dashboard.id)}
            label={t("custom_dashboards.actions.dismiss")}
          />
        </div>
      )}

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-heading-sm-semibold truncate text-primary">{dashboard.name}</h1>
            <Badge
              size="sm"
              variant={dashboard.visibility === "workspace" ? "brand" : "neutral"}
              label={t(`custom_dashboards.visibility.${dashboard.visibility}`)}
            />
            {dashboard.visibility === "workspace" ? (
              <GlobeOutline className="size-3.5 text-tertiary" />
            ) : (
              <LockOutline className="size-3.5 text-tertiary" />
            )}
            <Badge size="sm" variant="neutral" label={t(`custom_dashboards.roles.${dashboard.my_access}`)} />
          </div>
          {dashboard.description && <p className="text-body-sm-regular text-tertiary">{dashboard.description}</p>}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            type="button"
            size="sm"
            stretch="auto"
            onClick={() => void loadAllWidgetData(workspaceSlug, dashboard.id)}
            icon={<RefreshOutline className="size-3.5" />}
            iconPosition="start"
            label={t("custom_dashboards.actions.refresh")}
          />

          {canEdit && (
            <>
              <Button
                variant={isEditingLayout ? "primary" : "secondary"}
                type="button"
                size="sm"
                stretch="auto"
                onClick={onToggleEditLayout}
                icon={<EditOutline className="size-3.5" />}
                iconPosition="start"
                label={
                  isEditingLayout
                    ? t("custom_dashboards.actions.done_layout")
                    : t("custom_dashboards.actions.edit_layout")
                }
              />
              <Button
                variant="primary"
                type="button"
                size="sm"
                stretch="auto"
                disabled={widgetLimitReached}
                onClick={onOpenAddWidget}
                icon={<AddOutline className="size-3.5" />}
                iconPosition="start"
                label={
                  widgetLimitReached
                    ? t("custom_dashboards.actions.widget_limit_reached")
                    : t("custom_dashboards.actions.add_widget")
                }
              />
              <Button
                variant="secondary"
                type="button"
                size="sm"
                stretch="auto"
                onClick={onOpenSettings}
                icon={<SettingsOutline className="size-3.5" />}
                iconPosition="start"
                label={t("custom_dashboards.actions.settings")}
              />
            </>
          )}

          {isOwner && (
            <>
              <Button
                variant="secondary"
                type="button"
                size="sm"
                stretch="auto"
                onClick={onOpenShare}
                icon={<ShareOutline className="size-3.5" />}
                iconPosition="start"
                label={t("custom_dashboards.actions.share")}
              />
              <Button
                variant="secondary"
                type="button"
                size="sm"
                stretch="auto"
                onClick={onOpenClone}
                icon={<CopyOutline className="size-3.5" />}
                iconPosition="start"
                label={t("custom_dashboards.actions.clone")}
              />
              <Button
                variant="danger"
                type="button"
                size="sm"
                stretch="auto"
                onClick={onDeleteBoard}
                icon={<DeleteOutline className="size-3.5" />}
                iconPosition="start"
                label={t("delete")}
              />
            </>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2.5 pt-1">
        <div className="min-w-44">
          <ProjectSelect
            multiple
            projectList="all"
            variant="select-md"
            value={tempFilters.project_ids ?? []}
            onChange={(ids) => {
              const filtered = ids.filter((id) => allowedProjectIds.has(id));
              applyTempFilters({
                ...tempFilters,
                project_ids: filtered.length > 0 ? filtered : undefined,
              });
            }}
            filterOption={(projectId) => allowedProjectIds.has(projectId)}
            placeholder={t("custom_dashboards.filters.all_board_projects")}
          />
        </div>

        <DateRangeSelect
          variant="select-md"
          value={dateRangeValue}
          onChange={(range) =>
            applyTempFilters({
              ...tempFilters,
              date_from: range?.from ? format(range.from, "yyyy-MM-dd") : undefined,
              date_to: range?.to ? format(range.to, "yyyy-MM-dd") : undefined,
            })
          }
          placeholder={t("custom_dashboards.filters.date_range")}
        />

        <div className="min-w-40">
          <MemberSelect
            multiple
            variant="select-md"
            value={tempFilters.assignee_ids ?? []}
            onChange={(ids) =>
              applyTempFilters({
                ...tempFilters,
                assignee_ids: ids.length > 0 ? ids : undefined,
              })
            }
            placeholder={t("custom_dashboards.filters.assignees")}
          />
        </div>

        <select
          aria-label={t("custom_dashboards.filters.state_group")}
          value={tempFilters.state_groups?.[0] ?? ""}
          onChange={(event) => {
            const val = event.target.value as TReportGroup | "";
            applyTempFilters({
              ...tempFilters,
              state_groups: val ? [val] : undefined,
            });
          }}
          className="rounded-md border border-subtle bg-surface-1 px-2.5 py-1.5 text-body-xs-regular text-primary"
        >
          <option value="">{t("custom_dashboards.filters.all_state_groups")}</option>
          {STATE_GROUP_KEYS.map((group) => (
            <option key={group} value={group}>
              {t(`workspace_projects.state.${group}`)}
            </option>
          ))}
        </select>

        <select
          aria-label={t("custom_dashboards.filters.priority")}
          value={tempFilters.priorities?.[0] ?? ""}
          onChange={(event) => {
            const val = event.target.value as TReportPriority | "";
            applyTempFilters({
              ...tempFilters,
              priorities: val ? [val] : undefined,
            });
          }}
          className="rounded-md border border-subtle bg-surface-1 px-2.5 py-1.5 text-body-xs-regular text-primary"
        >
          <option value="">{t("custom_dashboards.filters.all_priorities")}</option>
          {PRIORITIES.map((priority) => (
            <option key={priority} value={priority}>
              {priority === "none" ? t("common.none") : t(`issue.priority.${priority}`)}
            </option>
          ))}
        </select>

        {hasOverrides && (
          <Button
            variant="ghost"
            type="button"
            size="sm"
            stretch="auto"
            onClick={handleResetTempFilters}
            label={t("custom_dashboards.filters.reset")}
          />
        )}

        {canEdit && hasOverrides && (
          <Button
            variant="secondary"
            type="button"
            size="sm"
            stretch="auto"
            loading={savingDefaultFilters}
            onClick={() => void handleSaveDefaultFilters()}
            label={t("custom_dashboards.filters.save_as_default")}
          />
        )}
      </div>
    </div>
  );
});
