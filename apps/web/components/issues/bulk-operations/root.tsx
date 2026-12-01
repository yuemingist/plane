/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { observer } from "mobx-react";
import { useParams } from "react-router";
import { Avatar } from "@makeplane/propel/components/avatar";
import { Button } from "@makeplane/propel/components/button";
import { Checkbox } from "@makeplane/propel/components/checkbox";
import { Popover, PopoverContent, PopoverTrigger } from "@makeplane/propel/components/popover";
import {
  CalendarOutline,
  CloseOutline,
  CopyOutline,
  LabelsOutline,
  MembersOutline,
  PriorityOutline,
  StateOutline,
  TransferWorkItemOutline,
} from "@makeplane/propel/icons";
import { PriorityIcon, StateGroupIcon } from "@plane/blocks/icons";
import { setToast } from "@plane/blocks/toast";
import { EUserPermissions, EUserPermissionsLevel, ISSUE_PRIORITIES } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import type {
  TBulkCopyIssuesPayload,
  TBulkCopyIssuesResponse,
  TBulkEditIssuesFields,
  TBulkEditIssuesResponse,
  TIssuePriorities,
  TTransferIssuesPayload,
  TTransferIssuesResponse,
} from "@plane/types";
import { cn, getFileURL } from "@plane/utils";
// hooks
import { useLabel } from "@/hooks/store/use-label";
import { useMember } from "@/hooks/store/use-member";
import { useMultipleSelectStore } from "@/hooks/store/use-multiple-select-store";
import { useProject } from "@/hooks/store/use-project";
import { useProjectState } from "@/hooks/store/use-project-state";
import { useIssues } from "@/hooks/store/use-issues";
import { useUserPermissions } from "@/hooks/store/user";
import { useIssueStoreType } from "@/hooks/use-issue-layout-store";
import type { TSelectionHelper } from "@/hooks/use-multiple-select";
// local
import { buildBulkEditPayload, formatBulkEditFailureDetails } from "./bulk-edit.utils";
import type { TBulkCopyTransferMode } from "./copy-transfer-modal";
import { BulkCopyTransferModal } from "./copy-transfer-modal";

type Props = {
  className?: string;
  selectionHelpers: TSelectionHelper;
};

type TActivePopover = "state" | "priority" | "assignees" | "labels" | "dates" | null;

const toggleDraftId = (list: string[], id: string): string[] =>
  list.includes(id) ? list.filter((item) => item !== id) : [...list, id];

export const IssueBulkOperationsRoot = observer(function IssueBulkOperationsRoot(props: Props) {
  const { className, selectionHelpers } = props;
  const { t } = useTranslation();
  const { workspaceSlug: rawWorkspaceSlug, projectId: rawProjectId } = useParams();
  const workspaceSlug = rawWorkspaceSlug?.toString();
  const projectId = rawProjectId?.toString();

  const [activePopover, setActivePopover] = useState<TActivePopover>(null);
  const [copyTransferMode, setCopyTransferMode] = useState<TBulkCopyTransferMode | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [draftAssigneeIds, setDraftAssigneeIds] = useState<string[]>([]);
  const [draftLabelIds, setDraftLabelIds] = useState<string[]>([]);
  const [draftStartDate, setDraftStartDate] = useState("");
  const [draftTargetDate, setDraftTargetDate] = useState("");

  const { isSelectionActive, selectedEntityIds } = useMultipleSelectStore();
  const storeType = useIssueStoreType();
  const { issues, issueMap } = useIssues(storeType);
  const { getProjectStates } = useProjectState();
  const {
    project: { getProjectMemberIds },
    getUserDetails,
  } = useMember();
  const { getProjectLabels } = useLabel();
  const { getProjectIdentifierById } = useProject();
  const { allowPermissions } = useUserPermissions();

  const canBulkEdit = allowPermissions(
    [EUserPermissions.ADMIN, EUserPermissions.MEMBER],
    EUserPermissionsLevel.PROJECT
  );

  if (!isSelectionActive || selectionHelpers.isSelectionDisabled || !canBulkEdit || !workspaceSlug || !projectId) {
    return null;
  }

  const bulkEditAction =
    "bulkEditIssues" in issues && typeof issues.bulkEditIssues === "function"
      ? (issues.bulkEditIssues as (
          slug: string,
          projId: string,
          data: ReturnType<typeof buildBulkEditPayload>
        ) => Promise<TBulkEditIssuesResponse>)
      : null;

  if (!bulkEditAction) return null;

  const bulkCopyAction =
    "bulkCopyIssues" in issues && typeof issues.bulkCopyIssues === "function"
      ? (issues.bulkCopyIssues as (
          slug: string,
          projId: string,
          data: TBulkCopyIssuesPayload
        ) => Promise<TBulkCopyIssuesResponse>)
      : undefined;

  const bulkTransferAction =
    "transferIssues" in issues && typeof issues.transferIssues === "function"
      ? (issues.transferIssues as (
          slug: string,
          projId: string,
          data: TTransferIssuesPayload
        ) => Promise<TTransferIssuesResponse>)
      : undefined;

  const projectStates = getProjectStates(projectId) ?? [];
  const projectMemberIds = getProjectMemberIds(projectId, false) ?? [];
  const projectLabels = getProjectLabels(projectId) ?? [];
  const projectIdentifier = getProjectIdentifierById(projectId);

  const getIssueDisplayLabel = (issueId: string) => {
    const issue = issueMap?.[issueId];
    if (!issue) return issueId;
    const prefix = projectIdentifier && issue.sequence_id ? `${projectIdentifier}-${issue.sequence_id} ` : "";
    return `${prefix}${issue.name}`.trim();
  };

  const handleBulkEditSubmit = async (fields: TBulkEditIssuesFields) => {
    if (selectedEntityIds.length === 0 || isSubmitting) return;
    const payload = buildBulkEditPayload(selectedEntityIds, fields);
    if (payload.issue_ids.length === 0 || Object.keys(payload.fields).length === 0) return;

    setIsSubmitting(true);
    try {
      const result = await bulkEditAction(workspaceSlug, projectId, payload);
      setActivePopover(null);

      if (result.failed.length === 0) {
        setToast({
          type: "success",
          title: t("toast.success"),
          message: t("bulk_operations.toolbar.success", { count: result.updated }),
        });
        selectionHelpers.handleClearSelection();
        return;
      }

      const details = formatBulkEditFailureDetails(result.failed, getIssueDisplayLabel, t);
      if (result.updated > 0) {
        setToast({
          type: "warning",
          title: t("toast.warning"),
          message: t("bulk_operations.toolbar.partial_failure", {
            updated: result.updated,
            failed: result.failed.length,
            details,
          }),
        });
      } else {
        setToast({
          type: "error",
          title: t("toast.error"),
          message: t("bulk_operations.toolbar.all_failed", {
            failed: result.failed.length,
            details,
          }),
        });
      }
    } catch (error: any) {
      const errorMessage =
        typeof error?.error === "string"
          ? error.error
          : typeof error?.message === "string"
            ? error.message
            : t("bulk_operations.toolbar.reasons.update_failed");
      setToast({
        type: "error",
        title: t("toast.error"),
        message: errorMessage,
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const getPriorityLabel = (key: TIssuePriorities): string => {
    switch (key) {
      case "urgent":
        return t("issue.priority.urgent");
      case "high":
        return t("issue.priority.high");
      case "medium":
        return t("issue.priority.medium");
      case "low":
        return t("issue.priority.low");
      default:
        return t("common.none");
    }
  };

  return (
    <div
      role="region"
      aria-label={t("bulk_operations.toolbar.selected_count", { count: selectedEntityIds.length })}
      className={cn(
        "sticky bottom-3 left-0 z-[15] mx-auto mb-3 flex w-fit max-w-[calc(100%-2rem)] flex-wrap items-center gap-2 rounded-xl border border-strong bg-surface-1 px-3 py-2 shadow-raised-200",
        className
      )}
    >
      <span className="px-1 text-body-xs-medium text-primary">
        {t("bulk_operations.toolbar.selected_count", { count: selectedEntityIds.length })}
      </span>

      {selectionHelpers.totalEntitiesCount > selectedEntityIds.length && (
        <Button
          variant="ghost"
          size="sm"
          stretch="auto"
          disabled={isSubmitting}
          onClick={selectionHelpers.handleSelectAllCurrentPage}
          label={t("bulk_operations.toolbar.select_all_page", { count: selectionHelpers.totalEntitiesCount })}
        />
      )}

      <div className="bg-subtle h-4 w-px" />

      {/* 改状态 */}
      <Popover open={activePopover === "state"} onOpenChange={(open) => setActivePopover(open ? "state" : null)}>
        <PopoverTrigger
          render={
            <Button
              variant="secondary"
              size="sm"
              stretch="auto"
              disabled={isSubmitting}
              icon={<StateOutline className="size-3.5" />}
              label={t("bulk_operations.toolbar.actions.state")}
            />
          }
        />
        <PopoverContent side="top" align="start" sideOffset={8}>
          <div className="flex max-h-60 w-56 flex-col gap-0.5 overflow-y-auto p-1.5">
            {projectStates.length === 0 ? (
              <div className="px-2 py-2 text-body-xs-regular text-tertiary">
                {t("bulk_operations.toolbar.empty_options")}
              </div>
            ) : (
              projectStates.map((state) => (
                <button
                  key={state.id}
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => void handleBulkEditSubmit({ state_id: state.id })}
                  className="flex items-center gap-2 rounded-sm px-2 py-1.5 text-left text-body-xs-regular text-primary hover:bg-layer-transparent-hover"
                >
                  <StateGroupIcon stateGroup={state.group} color={state.color} size="md" />
                  <span className="truncate">{state.name}</span>
                </button>
              ))
            )}
          </div>
        </PopoverContent>
      </Popover>

      {/* 改优先级 */}
      <Popover open={activePopover === "priority"} onOpenChange={(open) => setActivePopover(open ? "priority" : null)}>
        <PopoverTrigger
          render={
            <Button
              variant="secondary"
              size="sm"
              stretch="auto"
              disabled={isSubmitting}
              icon={<PriorityOutline className="size-3.5" />}
              label={t("bulk_operations.toolbar.actions.priority")}
            />
          }
        />
        <PopoverContent side="top" align="start" sideOffset={8}>
          <div className="flex w-44 flex-col gap-0.5 p-1.5">
            {ISSUE_PRIORITIES.map((priorityItem) => (
              <button
                key={priorityItem.key}
                type="button"
                disabled={isSubmitting}
                onClick={() => void handleBulkEditSubmit({ priority: priorityItem.key })}
                className="flex items-center gap-2 rounded-sm px-2 py-1.5 text-left text-body-xs-regular text-primary hover:bg-layer-transparent-hover"
              >
                <PriorityIcon priority={priorityItem.key} className="size-3.5" />
                <span>{getPriorityLabel(priorityItem.key)}</span>
              </button>
            ))}
          </div>
        </PopoverContent>
      </Popover>

      {/* 改负责人（整体替换） */}
      <Popover
        open={activePopover === "assignees"}
        onOpenChange={(open) => {
          if (open) setDraftAssigneeIds([]);
          setActivePopover(open ? "assignees" : null);
        }}
      >
        <PopoverTrigger
          render={
            <Button
              variant="secondary"
              size="sm"
              stretch="auto"
              disabled={isSubmitting}
              icon={<MembersOutline className="size-3.5" />}
              label={t("bulk_operations.toolbar.actions.assignees")}
            />
          }
        />
        <PopoverContent side="top" align="start" sideOffset={8}>
          <div className="flex w-64 flex-col gap-2 p-2">
            <div className="flex max-h-52 flex-col gap-0.5 overflow-y-auto">
              {projectMemberIds.length === 0 ? (
                <div className="px-2 py-2 text-body-xs-regular text-tertiary">
                  {t("bulk_operations.toolbar.empty_options")}
                </div>
              ) : (
                projectMemberIds.map((memberId) => {
                  const member = getUserDetails(memberId);
                  const isChecked = draftAssigneeIds.includes(memberId);
                  const displayName = member?.display_name || member?.first_name || memberId;
                  return (
                    <button
                      key={memberId}
                      type="button"
                      onClick={() => setDraftAssigneeIds((prev) => toggleDraftId(prev, memberId))}
                      className="flex items-center justify-between gap-2 rounded-sm px-2 py-1.5 text-left text-body-xs-regular text-primary hover:bg-layer-transparent-hover"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <Avatar
                          src={getFileURL(member?.avatar_url ?? "")}
                          fallback={displayName.charAt(0).toUpperCase()}
                          size="xs"
                        />
                        <span className="truncate">{displayName}</span>
                      </span>
                      <span className="pointer-events-none flex items-center">
                        <Checkbox checked={isChecked} tabIndex={-1} />
                      </span>
                    </button>
                  );
                })
              )}
            </div>
            <div className="flex items-center justify-between border-t border-subtle pt-2">
              <Button
                variant="ghost"
                size="sm"
                stretch="auto"
                disabled={isSubmitting}
                onClick={() => void handleBulkEditSubmit({ assignee_ids: [] })}
                label={t("bulk_operations.toolbar.clear_values")}
              />
              <Button
                variant="primary"
                size="sm"
                stretch="auto"
                disabled={isSubmitting}
                onClick={() => void handleBulkEditSubmit({ assignee_ids: draftAssigneeIds })}
                label={t("bulk_operations.toolbar.apply")}
              />
            </div>
          </div>
        </PopoverContent>
      </Popover>

      {/* 改标签（整体替换） */}
      <Popover
        open={activePopover === "labels"}
        onOpenChange={(open) => {
          if (open) setDraftLabelIds([]);
          setActivePopover(open ? "labels" : null);
        }}
      >
        <PopoverTrigger
          render={
            <Button
              variant="secondary"
              size="sm"
              stretch="auto"
              disabled={isSubmitting}
              icon={<LabelsOutline className="size-3.5" />}
              label={t("bulk_operations.toolbar.actions.labels")}
            />
          }
        />
        <PopoverContent side="top" align="start" sideOffset={8}>
          <div className="flex w-64 flex-col gap-2 p-2">
            <div className="flex max-h-52 flex-col gap-0.5 overflow-y-auto">
              {projectLabels.length === 0 ? (
                <div className="px-2 py-2 text-body-xs-regular text-tertiary">
                  {t("bulk_operations.toolbar.empty_options")}
                </div>
              ) : (
                projectLabels.map((labelItem) => {
                  const isChecked = draftLabelIds.includes(labelItem.id);
                  return (
                    <button
                      key={labelItem.id}
                      type="button"
                      onClick={() => setDraftLabelIds((prev) => toggleDraftId(prev, labelItem.id))}
                      className="flex items-center justify-between gap-2 rounded-sm px-2 py-1.5 text-left text-body-xs-regular text-primary hover:bg-layer-transparent-hover"
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <span
                          className="size-2.5 flex-shrink-0 rounded-full"
                          style={{ backgroundColor: labelItem.color || "#64748b" }}
                        />
                        <span className="truncate">{labelItem.name}</span>
                      </span>
                      <span className="pointer-events-none flex items-center">
                        <Checkbox checked={isChecked} tabIndex={-1} />
                      </span>
                    </button>
                  );
                })
              )}
            </div>
            <div className="flex items-center justify-between border-t border-subtle pt-2">
              <Button
                variant="ghost"
                size="sm"
                stretch="auto"
                disabled={isSubmitting}
                onClick={() => void handleBulkEditSubmit({ label_ids: [] })}
                label={t("bulk_operations.toolbar.clear_values")}
              />
              <Button
                variant="primary"
                size="sm"
                stretch="auto"
                disabled={isSubmitting}
                onClick={() => void handleBulkEditSubmit({ label_ids: draftLabelIds })}
                label={t("bulk_operations.toolbar.apply")}
              />
            </div>
          </div>
        </PopoverContent>
      </Popover>

      {/* 改日期 */}
      <Popover
        open={activePopover === "dates"}
        onOpenChange={(open) => {
          if (open) {
            setDraftStartDate("");
            setDraftTargetDate("");
          }
          setActivePopover(open ? "dates" : null);
        }}
      >
        <PopoverTrigger
          render={
            <Button
              variant="secondary"
              size="sm"
              stretch="auto"
              disabled={isSubmitting}
              icon={<CalendarOutline className="size-3.5" />}
              label={t("bulk_operations.toolbar.actions.dates")}
            />
          }
        />
        <PopoverContent side="top" align="start" sideOffset={8}>
          <div className="flex w-64 flex-col gap-3 p-3 text-body-xs-regular">
            <label className="flex flex-col gap-1">
              <span className="text-secondary">{t("common.start_date")}</span>
              <input
                type="date"
                className="w-full rounded-md border border-subtle bg-surface-1 px-2 py-1 text-primary"
                value={draftStartDate}
                disabled={isSubmitting}
                onChange={(event) => setDraftStartDate(event.target.value)}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-secondary">{t("common.due_date")}</span>
              <input
                type="date"
                className="w-full rounded-md border border-subtle bg-surface-1 px-2 py-1 text-primary"
                value={draftTargetDate}
                disabled={isSubmitting}
                onChange={(event) => setDraftTargetDate(event.target.value)}
              />
            </label>
            <div className="flex items-center justify-between border-t border-subtle pt-2">
              <Button
                variant="ghost"
                size="sm"
                stretch="auto"
                disabled={isSubmitting}
                onClick={() => void handleBulkEditSubmit({ start_date: null, target_date: null })}
                label={t("bulk_operations.toolbar.clear_values")}
              />
              <Button
                variant="primary"
                size="sm"
                stretch="auto"
                disabled={isSubmitting || (!draftStartDate && !draftTargetDate)}
                onClick={() => {
                  const dateFields: TBulkEditIssuesFields = {};
                  if (draftStartDate) dateFields.start_date = draftStartDate;
                  if (draftTargetDate) dateFields.target_date = draftTargetDate;
                  void handleBulkEditSubmit(dateFields);
                }}
                label={t("bulk_operations.toolbar.apply")}
              />
            </div>
          </div>
        </PopoverContent>
      </Popover>

      <Button
        variant="secondary"
        size="sm"
        stretch="auto"
        disabled={isSubmitting}
        icon={<CopyOutline className="size-3.5" />}
        onClick={() => {
          setActivePopover(null);
          setCopyTransferMode("copy");
        }}
        label={t("bulk_operations.toolbar.actions.copy_to_project")}
      />

      <Button
        variant="secondary"
        size="sm"
        stretch="auto"
        disabled={isSubmitting}
        icon={<TransferWorkItemOutline className="size-3.5" />}
        onClick={() => {
          setActivePopover(null);
          setCopyTransferMode("transfer");
        }}
        label={t("bulk_operations.toolbar.actions.transfer_to_project")}
      />

      <div className="bg-subtle h-4 w-px" />

      <Button
        variant="ghost"
        size="sm"
        stretch="auto"
        disabled={isSubmitting}
        icon={<CloseOutline className="size-3.5" />}
        onClick={selectionHelpers.handleClearSelection}
        label={t("bulk_operations.toolbar.clear_selection")}
      />

      {copyTransferMode && (
        <BulkCopyTransferModal
          isOpen
          mode={copyTransferMode}
          workspaceSlug={workspaceSlug}
          projectId={projectId}
          issueIds={selectedEntityIds}
          getIssueDisplayLabel={getIssueDisplayLabel}
          onCopyIssues={bulkCopyAction}
          onTransferIssues={bulkTransferAction}
          onClose={() => setCopyTransferMode(null)}
          onSuccess={selectionHelpers.handleClearSelection}
        />
      )}
    </div>
  );
});
