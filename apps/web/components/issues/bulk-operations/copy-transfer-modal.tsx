/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { FormEvent } from "react";
import { useState } from "react";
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
import { EUserPermissions } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import type { TBulkCopyIssuesResponse, TBulkEditIssuesFailure, TTransferIssuesResponse } from "@plane/types";
import { useProject } from "@/hooks/store/use-project";
import { IssueService } from "@/services/issue";
import { buildBulkCopyPayload, buildTransferIssuesPayload, formatBulkEditFailureDetails } from "./bulk-edit.utils";

export type TBulkCopyTransferMode = "copy" | "transfer";

type Props = {
  isOpen: boolean;
  mode: TBulkCopyTransferMode;
  workspaceSlug: string;
  projectId: string;
  issueIds: string[];
  getIssueDisplayLabel?: (issueId: string) => string;
  onCopyIssues?: (
    workspaceSlug: string,
    projectId: string,
    data: ReturnType<typeof buildBulkCopyPayload>
  ) => Promise<TBulkCopyIssuesResponse>;
  onTransferIssues?: (
    workspaceSlug: string,
    projectId: string,
    data: ReturnType<typeof buildTransferIssuesPayload>
  ) => Promise<TTransferIssuesResponse>;
  onClose: () => void;
  onSuccess?: () => void;
};

const fallbackIssueService = new IssueService();

export const BulkCopyTransferModal = observer(function BulkCopyTransferModal({
  isOpen,
  mode,
  workspaceSlug,
  projectId,
  issueIds,
  getIssueDisplayLabel,
  onCopyIssues,
  onTransferIssues,
  onClose,
  onSuccess,
}: Props) {
  const { t } = useTranslation();
  const { workspaceProjectIds, getPartialProjectById } = useProject();

  const candidateProjects = (workspaceProjectIds ?? [])
    .map((id) => getPartialProjectById(id))
    .filter((project): project is NonNullable<typeof project> => {
      if (!project || !project.id) return false;
      if (mode === "transfer" && project.id === projectId) return false;
      if (project.member_role === undefined || project.member_role === null) return true;
      return project.member_role >= EUserPermissions.MEMBER;
    });

  const defaultTargetId =
    mode === "copy"
      ? (candidateProjects.find((project) => project.id === projectId)?.id ?? candidateProjects[0]?.id ?? projectId)
      : (candidateProjects[0]?.id ?? "");

  const [selectedTargetId, setSelectedTargetId] = useState(defaultTargetId);
  const [busy, setBusy] = useState(false);
  const [failures, setFailures] = useState<TBulkEditIssuesFailure[]>([]);

  if (!isOpen) return null;

  const targetProjectId = candidateProjects.some((project) => project.id === selectedTargetId)
    ? selectedTargetId
    : defaultTargetId;

  const formatFailures = (items: TBulkEditIssuesFailure[]) =>
    formatBulkEditFailureDetails(items, getIssueDisplayLabel ?? ((id) => id), t);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy || issueIds.length === 0) return;
    if (mode === "transfer" && !targetProjectId) return;

    setBusy(true);
    setFailures([]);
    try {
      if (mode === "copy") {
        const payload = buildBulkCopyPayload(issueIds, targetProjectId || undefined);
        const result = onCopyIssues
          ? await onCopyIssues(workspaceSlug, projectId, payload)
          : await fallbackIssueService.bulkCopyIssues(workspaceSlug, projectId, payload);

        if (result.failed.length === 0) {
          setToast({
            type: "success",
            title: t("toast.success"),
            message: t("bulk_operations.toolbar.copy_modal.success", { count: result.created.length }),
          });
          onSuccess?.();
          onClose();
          return;
        }

        const details = formatFailures(result.failed);
        if (result.created.length > 0) {
          setToast({
            type: "warning",
            title: t("toast.warning"),
            message: t("bulk_operations.toolbar.copy_modal.partial_failure", {
              updated: result.created.length,
              failed: result.failed.length,
              details,
            }),
          });
          onSuccess?.();
          onClose();
        } else {
          setFailures(result.failed);
          setToast({
            type: "error",
            title: t("toast.error"),
            message: t("bulk_operations.toolbar.copy_modal.all_failed", {
              failed: result.failed.length,
              details,
            }),
          });
        }
      } else {
        const payload = buildTransferIssuesPayload(issueIds, targetProjectId);
        const result = onTransferIssues
          ? await onTransferIssues(workspaceSlug, projectId, payload)
          : await fallbackIssueService.transferIssues(workspaceSlug, projectId, payload);

        if (result.failed.length === 0) {
          setToast({
            type: "success",
            title: t("toast.success"),
            message: t("bulk_operations.toolbar.transfer_modal.success", { count: result.transferred }),
          });
          onSuccess?.();
          onClose();
          return;
        }

        const details = formatFailures(result.failed);
        if (result.transferred > 0) {
          setToast({
            type: "warning",
            title: t("toast.warning"),
            message: t("bulk_operations.toolbar.transfer_modal.partial_failure", {
              updated: result.transferred,
              failed: result.failed.length,
              details,
            }),
          });
          onSuccess?.();
          onClose();
        } else {
          setFailures(result.failed);
          setToast({
            type: "error",
            title: t("toast.error"),
            message: t("bulk_operations.toolbar.transfer_modal.all_failed", {
              failed: result.failed.length,
              details,
            }),
          });
        }
      }
    } catch (error: unknown) {
      const candidate = error as { error?: string; message?: string } | undefined;
      setToast({
        type: "error",
        title: t("toast.error"),
        message:
          typeof candidate?.error === "string"
            ? candidate.error
            : typeof candidate?.message === "string"
              ? candidate.message
              : t("common.something_went_wrong"),
      });
    } finally {
      setBusy(false);
    }
  };

  const isCopy = mode === "copy";

  return (
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent size="sm">
        <form onSubmit={(event) => void handleSubmit(event)} className="flex min-h-0 flex-col">
          <DialogMain>
            <DialogHeader>
              <DialogHeading>
                <DialogTitle>
                  {t(
                    isCopy ? "bulk_operations.toolbar.copy_modal.title" : "bulk_operations.toolbar.transfer_modal.title"
                  )}
                </DialogTitle>
              </DialogHeading>
            </DialogHeader>
            <DialogBody>
              <div className="flex flex-col gap-3 text-body-sm-regular">
                <p className="rounded-md border border-subtle bg-layer-1 p-3 text-body-xs-regular text-secondary">
                  {t(
                    isCopy
                      ? "bulk_operations.toolbar.copy_modal.description"
                      : "bulk_operations.toolbar.transfer_modal.description"
                  )}
                </p>

                {candidateProjects.length === 0 ? (
                  <p role="alert" className="text-body-xs-regular text-tertiary">
                    {t("bulk_operations.toolbar.transfer_modal.no_targets")}
                  </p>
                ) : (
                  <label className="flex flex-col gap-1">
                    <span>{t("bulk_operations.toolbar.target_project")}</span>
                    <select
                      className="w-full rounded-md border border-subtle bg-surface-1 px-2.5 py-1.5 text-primary"
                      value={targetProjectId}
                      disabled={busy}
                      onChange={(event) => setSelectedTargetId(event.target.value)}
                    >
                      {candidateProjects.map((project) => (
                        <option key={project.id} value={project.id}>
                          {project.identifier ? `[${project.identifier}] ` : ""}
                          {project.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                {failures.length > 0 && (
                  <ul
                    role="alert"
                    className="flex flex-col gap-1 rounded-md border border-danger-subtle bg-danger-subtle/20 p-2.5 text-body-xs-regular text-danger-primary"
                  >
                    {failures.map((item) => (
                      <li key={item.issue_id}>
                        {getIssueDisplayLabel ? getIssueDisplayLabel(item.issue_id) : item.issue_id}: {item.reason}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </DialogBody>
          </DialogMain>
          <DialogActions>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              stretch="auto"
              label={t("common.cancel")}
              disabled={busy}
              onClick={onClose}
            />
            <Button
              type="submit"
              variant="primary"
              size="sm"
              stretch="auto"
              label={t(
                isCopy ? "bulk_operations.toolbar.copy_modal.submit" : "bulk_operations.toolbar.transfer_modal.submit"
              )}
              disabled={busy || candidateProjects.length === 0 || !targetProjectId}
              loading={busy}
            />
          </DialogActions>
        </form>
      </DialogContent>
    </Dialog>
  );
});
