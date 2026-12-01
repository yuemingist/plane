/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { observer } from "mobx-react";
import useSWR from "swr";
import { Button } from "@makeplane/propel/components/button";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { IIssueRecurrence, TIssueRecurrencePayload } from "@plane/types";
import { cn } from "@plane/utils";
import { issueRecurrencePath, issueRecurrenceService } from "@/services/issue/issue-recurrence.service";
import { IssueDetailSidebarGroup } from "../sidebar-group";
import { RecurrenceEditModal } from "./recurrence-edit-modal";
import { RecurrenceGeneratedModal } from "./recurrence-generated-modal";
import { buildTogglePauseRecurrencePayload, formatRecurrenceSummary } from "./recurrence-section.utils";

type Props = {
  workspaceSlug: string;
  projectId: string;
  issueId: string;
  disabled: boolean;
};

export const RecurrenceSection = observer(function RecurrenceSection(props: Props) {
  const { workspaceSlug, projectId, issueId, disabled } = props;
  const { t } = useTranslation();
  const path = issueRecurrencePath(workspaceSlug, projectId, issueId);

  const { data, error, isLoading, mutate } = useSWR<IIssueRecurrence | null>(path, (url: string) =>
    issueRecurrenceService.load(url)
  );

  const [isEditModalOpen, setIsEditModalOpen] = useState(false);
  const [isGeneratedModalOpen, setIsGeneratedModalOpen] = useState(false);
  const [isBusy, setIsBusy] = useState(false);

  const handleSave = async (payload: TIssueRecurrencePayload) => {
    setIsBusy(true);
    try {
      const saved = await issueRecurrenceService.upsert(path, payload);
      await mutate(saved, { revalidate: false });
      setIsEditModalOpen(false);
      setToast({
        type: "success",
        title: t("toast.success"),
        message: t("issue.recurrence.save_success"),
      });
    } catch {
      setToast({
        type: "error",
        title: t("toast.error"),
        message: t("issue.recurrence.error"),
      });
    } finally {
      setIsBusy(false);
    }
  };

  const handleTogglePause = async () => {
    if (!data || isBusy) return;
    const nextPaused = !data.paused;
    setIsBusy(true);
    try {
      const saved = await issueRecurrenceService.upsert(path, buildTogglePauseRecurrencePayload(data, nextPaused));
      await mutate(saved, { revalidate: false });
      setToast({
        type: "success",
        title: t("toast.success"),
        message: nextPaused ? t("issue.recurrence.pause_success") : t("issue.recurrence.resume_success"),
      });
    } catch {
      setToast({
        type: "error",
        title: t("toast.error"),
        message: t("issue.recurrence.error"),
      });
    } finally {
      setIsBusy(false);
    }
  };

  const handleCancelRecurrence = async () => {
    if (!data || isBusy) return;
    setIsBusy(true);
    try {
      await issueRecurrenceService.cancel(path);
      await mutate(null, { revalidate: false });
      setToast({
        type: "success",
        title: t("toast.success"),
        message: t("issue.recurrence.cancel_success"),
      });
    } catch {
      setToast({
        type: "error",
        title: t("toast.error"),
        message: t("issue.recurrence.error"),
      });
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <IssueDetailSidebarGroup label={t("issue.recurrence.title")}>
      <div className="flex flex-col gap-2.5 text-body-xs-regular">
        {error ? (
          <div role="alert" className="flex items-center justify-between gap-2 text-danger-primary">
            <span>{t("common.something_went_wrong")}</span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              stretch="auto"
              onClick={() => void mutate()}
              label={t("common.retry")}
            />
          </div>
        ) : isLoading ? (
          <p role="status" className="text-tertiary">
            {t("common.loading")}
          </p>
        ) : !data ? (
          <div className="flex items-center justify-between gap-2">
            <span className="text-tertiary">{t("issue.recurrence.empty")}</span>
            {!disabled && (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                stretch="auto"
                onClick={() => setIsEditModalOpen(true)}
                label={t("issue.recurrence.setup")}
              />
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-2 rounded-md border border-subtle bg-layer-1 p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-body-xs-medium text-primary">{formatRecurrenceSummary(data, t)}</span>
              <span
                className={cn(
                  "flex-shrink-0 rounded-sm px-1.5 py-0.5 text-caption-sm-medium",
                  data.paused
                    ? "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                    : "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                )}
              >
                {data.paused ? t("issue.recurrence.status_paused") : t("issue.recurrence.status_active")}
              </span>
            </div>

            {data.next_run_date && (
              <span className="text-caption-sm-regular text-tertiary">
                {t("issue.recurrence.next_run", { date: data.next_run_date })}
              </span>
            )}
            {data.end_date && (
              <span className="text-caption-sm-regular text-tertiary">
                {t("issue.recurrence.end_date_label", { date: data.end_date })}
              </span>
            )}

            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              {!disabled && (
                <>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    stretch="auto"
                    disabled={isBusy}
                    onClick={() => void handleTogglePause()}
                    label={data.paused ? t("issue.recurrence.resume") : t("issue.recurrence.pause")}
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    stretch="auto"
                    disabled={isBusy}
                    onClick={() => setIsEditModalOpen(true)}
                    label={t("issue.recurrence.edit")}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    stretch="auto"
                    disabled={isBusy}
                    onClick={() => void handleCancelRecurrence()}
                    label={t("issue.recurrence.cancel")}
                  />
                </>
              )}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                stretch="auto"
                onClick={() => setIsGeneratedModalOpen(true)}
                label={t("issue.recurrence.view_generated", { count: data.generated_count ?? 0 })}
              />
            </div>
          </div>
        )}
      </div>

      <RecurrenceEditModal
        isOpen={isEditModalOpen}
        onClose={() => setIsEditModalOpen(false)}
        existingRule={data ?? null}
        isSubmitting={isBusy}
        onSubmit={handleSave}
      />

      <RecurrenceGeneratedModal
        isOpen={isGeneratedModalOpen}
        onClose={() => setIsGeneratedModalOpen(false)}
        workspaceSlug={workspaceSlug}
        projectId={projectId}
        issueId={issueId}
      />
    </IssueDetailSidebarGroup>
  );
});
