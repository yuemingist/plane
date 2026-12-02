/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { observer } from "mobx-react";
import { useSWRConfig } from "swr";
import useSWRInfinite from "swr/infinite";
import { Button } from "@makeplane/propel/components/button";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type {
  IIssueRecurrence,
  IIssueRecurrenceListItem,
  IIssueRecurrenceListResponse,
  ISearchIssueResponse,
  TIssueRecurrencePayload,
} from "@plane/types";
import { cn, generateWorkItemLink } from "@plane/utils";
import { RecurrenceEditModal } from "@/components/issues/issue-detail/sidebar/recurrence-edit-modal";
import { RecurrenceGeneratedModal } from "@/components/issues/issue-detail/sidebar/recurrence-generated-modal";
import {
  buildTogglePauseRecurrencePayload,
  formatRecurrenceSummary,
} from "@/components/issues/issue-detail/sidebar/recurrence-section.utils";
import { useProject } from "@/hooks/store/use-project";
import { useAppRouter } from "@/hooks/use-app-router";
import {
  issueRecurrencePath,
  issueRecurrenceService,
  projectRecurringWorkItemsPath,
} from "@/services/issue/issue-recurrence.service";
import { RecurringWorkItemPickerModal } from "./work-item-picker-modal";

type Props = {
  workspaceSlug: string;
  projectId: string;
};

type EditingTarget = {
  issueId: string;
  templateLabel: string;
  existingRule: IIssueRecurrence | null;
};

const PAGE_LIMIT = 50;

export const RecurringWorkItemsSettings = observer(function RecurringWorkItemsSettings({
  workspaceSlug,
  projectId,
}: Props) {
  const { t } = useTranslation();
  const router = useAppRouter();
  const { mutate: mutateGlobal } = useSWRConfig();
  const { getProjectIdentifierById } = useProject();
  const projectIdentifier = getProjectIdentifierById(projectId);

  const listPath = projectRecurringWorkItemsPath(workspaceSlug, projectId);
  const {
    data: pages,
    error,
    isLoading,
    isValidating,
    size,
    setSize,
    mutate: mutateList,
  } = useSWRInfinite<IIssueRecurrenceListResponse>(
    (pageIndex, previousPageData) => {
      if (pageIndex === 0) return [listPath, 0] as const;
      if (!previousPageData || previousPageData.next_offset === null) return null;
      return [listPath, previousPageData.next_offset] as const;
    },
    ([, offset]: readonly [string, number]) =>
      issueRecurrenceService.listProjectRecurrences(workspaceSlug, projectId, { limit: PAGE_LIMIT, offset }),
    { revalidateFirstPage: false }
  );

  const items = pages ? pages.flatMap((page) => page.results) : [];
  const lastPage = pages && pages.length > 0 ? pages[pages.length - 1] : undefined;
  const hasMore = lastPage?.next_offset !== null && lastPage?.next_offset !== undefined;

  const [isPickerOpen, setIsPickerOpen] = useState(false);
  const [isLoadingSelection, setIsLoadingSelection] = useState(false);
  const [editingTarget, setEditingTarget] = useState<EditingTarget | null>(null);
  const [generatedIssueId, setGeneratedIssueId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const formatIssueCode = (sequenceId: number, identifier?: string) => {
    const resolvedIdentifier = identifier || projectIdentifier;
    return resolvedIdentifier ? `${resolvedIdentifier}-${sequenceId}` : `#${sequenceId}`;
  };

  const handleOpenTemplateIssue = (item: IIssueRecurrenceListItem) => {
    const href = generateWorkItemLink({
      workspaceSlug,
      projectId,
      issueId: item.template_issue.id,
      projectIdentifier,
      sequenceId: item.template_issue.sequence_id,
    });
    router.push(href);
  };

  const handleSelectWorkItem = async (issue: ISearchIssueResponse) => {
    if (isLoadingSelection) return;
    setIsLoadingSelection(true);
    try {
      const existingRule = await issueRecurrenceService.load(issueRecurrencePath(workspaceSlug, projectId, issue.id));
      const code = formatIssueCode(issue.sequence_id, issue.project__identifier);
      setIsPickerOpen(false);
      setEditingTarget({
        issueId: issue.id,
        templateLabel: `${code} · ${issue.name}`,
        existingRule,
      });
    } catch {
      setToast({
        type: "error",
        title: t("toast.error"),
        message: t("issue.recurrence.error"),
      });
    } finally {
      setIsLoadingSelection(false);
    }
  };

  const handleSave = async (payload: TIssueRecurrencePayload) => {
    if (!editingTarget || busyId) return;
    const itemPath = issueRecurrencePath(workspaceSlug, projectId, editingTarget.issueId);
    setBusyId(editingTarget.issueId);
    try {
      const saved = await issueRecurrenceService.upsert(itemPath, payload);
      await Promise.all([mutateGlobal(itemPath, saved, { revalidate: false }), mutateList()]);
      setEditingTarget(null);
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
      setBusyId(null);
    }
  };

  const handleTogglePause = async (item: IIssueRecurrenceListItem) => {
    if (busyId) return;
    const nextPaused = !item.paused;
    const itemPath = issueRecurrencePath(workspaceSlug, projectId, item.template_issue.id);
    setBusyId(item.template_issue.id);
    try {
      const saved = await issueRecurrenceService.upsert(itemPath, buildTogglePauseRecurrencePayload(item, nextPaused));
      await Promise.all([mutateGlobal(itemPath, saved, { revalidate: false }), mutateList()]);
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
      setBusyId(null);
    }
  };

  const handleCancelRecurrence = async (item: IIssueRecurrenceListItem) => {
    if (busyId) return;
    const itemPath = issueRecurrencePath(workspaceSlug, projectId, item.template_issue.id);
    setBusyId(item.template_issue.id);
    try {
      await issueRecurrenceService.cancel(itemPath);
      await Promise.all([mutateGlobal(itemPath, null, { revalidate: false }), mutateList()]);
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
      setBusyId(null);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex justify-end">
        <Button
          type="button"
          variant="primary"
          size="sm"
          stretch="auto"
          label={t("project_settings.recurring_work_items.configure")}
          onClick={() => setIsPickerOpen(true)}
        />
      </div>

      {error && !pages ? (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-lg border border-subtle p-4">
          <span className="text-body-sm-regular text-danger-primary">{t("common.something_went_wrong")}</span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            stretch="auto"
            label={t("common.retry")}
            onClick={() => void mutateList()}
          />
        </div>
      ) : isLoading && !pages ? (
        <div role="status" className="rounded-lg border border-subtle p-6 text-body-sm-regular text-tertiary">
          {t("common.loading")}
        </div>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-lg border border-subtle p-6 text-center">
          <p className="text-body-sm-regular text-tertiary">{t("project_settings.recurring_work_items.empty")}</p>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            stretch="auto"
            label={t("project_settings.recurring_work_items.configure")}
            onClick={() => setIsPickerOpen(true)}
          />
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <ul className="divide-y divide-subtle rounded-lg border border-subtle">
            {items.map((item) => {
              const code = formatIssueCode(item.template_issue.sequence_id);
              const isRowBusy = busyId !== null;
              return (
                <li key={item.id} className="flex flex-col justify-between gap-3 p-4 sm:flex-row sm:items-center">
                  <div className="flex min-w-0 flex-col gap-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleOpenTemplateIssue(item)}
                        className="flex min-w-0 items-center gap-1.5 text-left hover:underline"
                      >
                        <span className="shrink-0 text-caption-sm-medium text-tertiary">{code}</span>
                        <span className="truncate text-body-sm-semibold text-primary">{item.template_issue.name}</span>
                      </button>
                      <span
                        className={cn(
                          "shrink-0 rounded-sm px-1.5 py-0.5 text-caption-sm-medium",
                          item.paused
                            ? "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                            : "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                        )}
                      >
                        {item.paused ? t("issue.recurrence.status_paused") : t("issue.recurrence.status_active")}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-body-xs-regular text-tertiary">
                      <span className="text-secondary">{formatRecurrenceSummary(item, t)}</span>
                      <span>
                        {item.next_run_date
                          ? t("issue.recurrence.next_run", { date: item.next_run_date })
                          : t("project_settings.recurring_work_items.next_run_none")}
                      </span>
                      {item.end_date && <span>{t("issue.recurrence.end_date_label", { date: item.end_date })}</span>}
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      stretch="auto"
                      onClick={() => setGeneratedIssueId(item.template_issue.id)}
                      label={t("issue.recurrence.view_generated", { count: item.generated_count ?? 0 })}
                    />
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      stretch="auto"
                      disabled={isRowBusy}
                      onClick={() => void handleTogglePause(item)}
                      label={item.paused ? t("issue.recurrence.resume") : t("issue.recurrence.pause")}
                    />
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      stretch="auto"
                      disabled={isRowBusy}
                      onClick={() =>
                        setEditingTarget({
                          issueId: item.template_issue.id,
                          templateLabel: `${code} · ${item.template_issue.name}`,
                          existingRule: item,
                        })
                      }
                      label={t("issue.recurrence.edit")}
                    />
                    <Button
                      type="button"
                      variant="danger-outline"
                      size="sm"
                      stretch="auto"
                      disabled={isRowBusy}
                      onClick={() => void handleCancelRecurrence(item)}
                      label={t("issue.recurrence.cancel")}
                    />
                  </div>
                </li>
              );
            })}
          </ul>

          {hasMore && (
            <div className="flex justify-center">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                stretch="auto"
                loading={isValidating}
                disabled={isValidating}
                onClick={() => void setSize(size + 1)}
                label={t("project_settings.recurring_work_items.load_more")}
              />
            </div>
          )}
        </div>
      )}

      <RecurringWorkItemPickerModal
        isOpen={isPickerOpen}
        onClose={() => setIsPickerOpen(false)}
        workspaceSlug={workspaceSlug}
        projectId={projectId}
        isSelecting={isLoadingSelection}
        onSelect={handleSelectWorkItem}
      />

      <RecurrenceEditModal
        isOpen={editingTarget !== null}
        onClose={() => {
          if (!busyId) setEditingTarget(null);
        }}
        existingRule={editingTarget?.existingRule ?? null}
        templateLabel={editingTarget?.templateLabel}
        isSubmitting={busyId !== null}
        onSubmit={handleSave}
      />

      {generatedIssueId && (
        <RecurrenceGeneratedModal
          isOpen
          onClose={() => setGeneratedIssueId(null)}
          workspaceSlug={workspaceSlug}
          projectId={projectId}
          issueId={generatedIssueId}
        />
      )}
    </div>
  );
});
