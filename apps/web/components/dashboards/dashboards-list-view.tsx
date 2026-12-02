/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { observer } from "mobx-react";
import Link from "next/link";
import { AddOutline, DeleteOutline, GlobeOutline, LockOutline, SearchOutline } from "@makeplane/propel/icons";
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
import { CUSTOM_DASHBOARD_SCOPES } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import type { TCustomDashboardCard, TCustomDashboardScope } from "@plane/types";
import { cn } from "@plane/utils";
import { useCustomDashboard } from "@/hooks/store/use-custom-dashboard";
import { useAppRouter } from "@/hooks/use-app-router";
import type { TCustomDashboardApiError } from "@/services/custom-dashboard.service";
import { DashboardFormModal } from "./dashboard-form-modal";

type Props = {
  workspaceSlug: string;
};

export const DashboardsListView = observer(function DashboardsListView({ workspaceSlug }: Props) {
  const { t } = useTranslation();
  const router = useAppRouter();
  const { getDashboards, listNextCursorBySlug, listLoading, listError, fetchDashboards, deleteDashboard } =
    useCustomDashboard();

  const [scope, setScope] = useState<TCustomDashboardScope>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<TCustomDashboardCard | null>(null);
  const [deleting, setDeleting] = useState(false);

  const dashboards = getDashboards(workspaceSlug);
  const nextCursor = listNextCursorBySlug[workspaceSlug] ?? null;

  useEffect(() => {
    void fetchDashboards(workspaceSlug, { scope, q: searchQuery.trim() || undefined });
  }, [workspaceSlug, scope, searchQuery, fetchDashboards]);

  const handleLoadMore = () => {
    if (!nextCursor || listLoading) return;
    void fetchDashboards(workspaceSlug, {
      scope,
      q: searchQuery.trim() || undefined,
      cursor: nextCursor,
      append: true,
    });
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget || deleting) return;
    setDeleting(true);
    try {
      await deleteDashboard(workspaceSlug, deleteTarget.id);
      setToast({
        type: "success",
        title: t("common.success"),
        message: t("custom_dashboards.toasts.deleted"),
      });
      setDeleteTarget(null);
    } catch (error) {
      const apiErr = error as TCustomDashboardApiError;
      setToast({
        type: "error",
        title: t("common.error.label"),
        message: apiErr.message || t("common.something_went_wrong"),
      });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-6 px-page-x py-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-heading-md-semibold text-primary">{t("custom_dashboards.title")}</h1>
          <p className="text-body-sm-regular text-tertiary">{t("custom_dashboards.subtitle")}</p>
        </div>

        <Button
          variant="primary"
          type="button"
          size="sm"
          stretch="auto"
          onClick={() => setCreateOpen(true)}
          icon={<AddOutline className="size-3.5" />}
          iconPosition="start"
          label={t("custom_dashboards.create_board")}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          className="flex flex-wrap items-center gap-1 rounded-md border border-subtle bg-layer-1 p-1"
          role="tablist"
        >
          {CUSTOM_DASHBOARD_SCOPES.map((scopeOption) => {
            const active = scope === scopeOption;
            return (
              <button
                key={scopeOption}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setScope(scopeOption)}
                className={cn(
                  "rounded px-3 py-1 text-body-xs-medium transition-colors",
                  active ? "shadow-sm bg-surface-1 text-primary" : "text-tertiary hover:text-primary"
                )}
              >
                {t(`custom_dashboards.scopes.${scopeOption}`)}
              </button>
            );
          })}
        </div>

        <label className="relative block w-full max-w-xs">
          <SearchOutline className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-tertiary" />
          <input
            type="search"
            aria-label={t("custom_dashboards.search_placeholder")}
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder={t("custom_dashboards.search_placeholder")}
            className="w-full rounded-md border border-subtle bg-surface-1 py-1.5 pr-3 pl-8 text-body-xs-regular text-primary focus:border-accent-strong focus:outline-none"
          />
        </label>
      </div>

      {listError ? (
        <div role="alert" className="flex items-center gap-3 rounded-lg border border-subtle bg-surface-1 p-4">
          <span className="text-body-xs-regular text-danger-primary">
            {listError.message || t("common.something_went_wrong")}
          </span>
          <Button
            variant="secondary"
            type="button"
            size="sm"
            stretch="auto"
            onClick={() => void fetchDashboards(workspaceSlug, { scope, q: searchQuery.trim() || undefined })}
            label={t("common.retry")}
          />
        </div>
      ) : listLoading && dashboards.length === 0 ? (
        <p role="status" className="text-body-sm-regular text-tertiary">
          {t("common.loading")}
        </p>
      ) : dashboards.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-subtle bg-surface-1 p-10 text-center">
          <p className="text-body-sm-medium text-primary">{t("custom_dashboards.empty_list.title")}</p>
          <p className="text-body-xs-regular text-tertiary">{t("custom_dashboards.empty_list.description")}</p>
          <Button
            variant="primary"
            type="button"
            size="sm"
            stretch="auto"
            onClick={() => setCreateOpen(true)}
            label={t("custom_dashboards.create_board")}
          />
        </div>
      ) : (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {dashboards.map((board) => (
              <article
                key={board.id}
                className="flex flex-col justify-between gap-4 rounded-lg border border-subtle bg-surface-1 p-4 transition-colors hover:border-strong"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <Link
                      href={`/${workspaceSlug}/dashboards/${board.id}`}
                      className="truncate text-body-md-semibold text-primary hover:text-accent-primary hover:underline"
                    >
                      {board.name}
                    </Link>
                    <div className="flex flex-shrink-0 items-center gap-1">
                      {board.visibility === "workspace" ? (
                        <GlobeOutline className="size-3.5 text-tertiary" />
                      ) : (
                        <LockOutline className="size-3.5 text-tertiary" />
                      )}
                      <Badge
                        size="sm"
                        variant={board.visibility === "workspace" ? "brand" : "neutral"}
                        label={t(`custom_dashboards.visibility.${board.visibility}`)}
                      />
                    </div>
                  </div>
                  {board.description && (
                    <p className="line-clamp-2 text-body-xs-regular text-tertiary">{board.description}</p>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 border-t border-subtle pt-3 text-caption-sm-regular text-tertiary">
                  <div className="flex items-center gap-2">
                    <Badge size="sm" variant="neutral" label={t(`custom_dashboards.roles.${board.my_access}`)} />
                    <span>{t("custom_dashboards.project_count", { count: board.project_ids.length })}</span>
                  </div>

                  {board.my_access === "owner" && (
                    <Button
                      variant="ghost"
                      type="button"
                      size="sm"
                      stretch="auto"
                      aria-label={t("delete")}
                      onClick={() => setDeleteTarget(board)}
                      icon={<DeleteOutline className="size-3.5" />}
                      label=""
                    />
                  )}
                </div>
              </article>
            ))}
          </div>

          {nextCursor && (
            <div className="flex justify-center">
              <Button
                variant="secondary"
                type="button"
                size="sm"
                stretch="auto"
                loading={listLoading}
                onClick={handleLoadMore}
                label={t("custom_dashboards.load_more")}
              />
            </div>
          )}
        </div>
      )}

      <DashboardFormModal
        isOpen={createOpen}
        onClose={() => setCreateOpen(false)}
        workspaceSlug={workspaceSlug}
        onCreated={(created) => router.push(`/${workspaceSlug}/dashboards/${created.id}`)}
      />

      <Dialog open={deleteTarget !== null} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <DialogContent size="sm">
          <DialogMain>
            <DialogHeader>
              <DialogHeading>
                <DialogTitle>{t("custom_dashboards.delete_confirm_title")}</DialogTitle>
              </DialogHeading>
            </DialogHeader>
            <DialogBody>
              <p className="text-body-xs-regular text-secondary">
                {t("custom_dashboards.delete_confirm_description", { name: deleteTarget?.name ?? "" })}
              </p>
            </DialogBody>
            <DialogActions>
              <Button
                variant="secondary"
                type="button"
                size="sm"
                stretch="auto"
                onClick={() => setDeleteTarget(null)}
                label={t("cancel")}
              />
              <Button
                variant="danger"
                type="button"
                size="sm"
                stretch="auto"
                loading={deleting}
                onClick={() => void handleConfirmDelete()}
                label={t("delete")}
              />
            </DialogActions>
          </DialogMain>
        </DialogContent>
      </Dialog>
    </div>
  );
});
