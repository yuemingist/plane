/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { observer } from "mobx-react";
import { CloseOutline } from "@makeplane/propel/icons";
import { Button } from "@makeplane/propel/components/button";
import { Checkbox } from "@makeplane/propel/components/checkbox";
import {
  Dialog,
  DialogActions,
  DialogBody,
  DialogClose,
  DialogCloseGroup,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogHeading,
  DialogMain,
  DialogTitle,
} from "@makeplane/propel/components/dialog";
import { IconButton } from "@makeplane/propel/components/icon-button";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { ICycle, TCycleCompletePayload } from "@plane/types";
import { useCycle } from "@/hooks/store/use-cycle";
import { useProject } from "@/hooks/store/use-project";
import { extractAPIErrorCode, getRolloverTargets } from "./cycle-lifecycle-utils";

type Props = {
  isOpen: boolean;
  handleClose: () => void;
  workspaceSlug: string;
  projectId: string;
  cycle: ICycle;
  mode: "complete" | "rollover";
};

export const CompleteCycleModal = observer(function CompleteCycleModal({
  isOpen,
  handleClose,
  workspaceSlug,
  projectId,
  cycle,
  mode,
}: Props) {
  const { t } = useTranslation();
  const { fetchedMap, fetchAllCycles, getProjectCycleDetails, completeCycle } = useCycle();
  const { getProjectById } = useProject();

  const [rolloverChecked, setRolloverChecked] = useState(mode === "rollover");
  const [targetCycleId, setTargetCycleId] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const project = getProjectById(projectId);
  const isParallelCyclesEnabled = Boolean(project?.is_parallel_cycles_enabled);
  const projectCycles = getProjectCycleDetails(projectId) ?? [];
  const { explicitTargets, autoDefaultTarget } = getRolloverTargets(projectCycles, cycle.id, isParallelCyclesEnabled);

  const hasAnyTarget = explicitTargets.length > 0;
  const effectiveRollover = mode === "rollover" ? true : rolloverChecked;
  const requiresExplicitSelection = effectiveRollover && hasAnyTarget && !autoDefaultTarget;

  useEffect(() => {
    if (!isOpen || !workspaceSlug || !projectId) return;
    if (!fetchedMap?.[projectId]) {
      void fetchAllCycles(workspaceSlug, projectId).catch(() => {});
    }
  }, [fetchAllCycles, fetchedMap, isOpen, projectId, workspaceSlug]);

  useEffect(() => {
    if (!isOpen) return;
    setRolloverChecked(mode === "rollover");
    setTargetCycleId("");
    setErrorMessage(null);
  }, [cycle.id, isOpen, mode]);

  useEffect(() => {
    if (!isOpen) return;
    if (requiresExplicitSelection && !targetCycleId && explicitTargets[0]) {
      setTargetCycleId(explicitTargets[0].id);
    }
  }, [explicitTargets, isOpen, requiresExplicitSelection, targetCycleId]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting) return;
    if (mode === "rollover" && !hasAnyTarget) return;

    if (effectiveRollover && !hasAnyTarget) {
      setErrorMessage(t("project_cycles.lifecycle.no_rollover_target"));
      return;
    }

    if (requiresExplicitSelection && !targetCycleId) {
      setErrorMessage(t("project_cycles.lifecycle.select_target_required"));
      return;
    }

    const payload: TCycleCompletePayload = effectiveRollover
      ? targetCycleId
        ? { rollover: true, target_cycle_id: targetCycleId }
        : { rollover: true }
      : { rollover: false };

    setIsSubmitting(true);
    setErrorMessage(null);
    try {
      const result = await completeCycle(workspaceSlug, projectId, cycle.id, payload);
      const message = result.rollover
        ? mode === "rollover"
          ? t("project_cycles.lifecycle.rollover_only_success", { count: result.rollover.moved_count })
          : t("project_cycles.lifecycle.complete_rollover_success", { count: result.rollover.moved_count })
        : t("project_cycles.lifecycle.complete_success");

      setToast({
        type: "success",
        title: t("toast.success"),
        message,
      });
      handleClose();
    } catch (error) {
      const code = extractAPIErrorCode(error);
      let message = t("common.something_went_wrong");
      if (code === "cycle_rollover_target_unavailable") {
        message = t("project_cycles.lifecycle.error_rollover_target_unavailable");
      } else if (code === "cycle_already_rolled") {
        message = t("project_cycles.lifecycle.error_already_rolled");
      } else if (code === "cycle_not_completable") {
        message = t("project_cycles.lifecycle.error_not_completable");
      }

      setErrorMessage(message);
      setToast({
        type: "error",
        title: t("toast.error"),
        message,
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open && !isSubmitting) handleClose();
      }}
    >
      <DialogContent size="sm">
        <DialogCloseGroup>
          <IconButton
            variant="ghost"
            size="xs"
            aria-label={t("close")}
            icon={<CloseOutline />}
            render={<DialogClose />}
          />
        </DialogCloseGroup>
        <form onSubmit={(event) => void handleSubmit(event)} className="flex min-h-0 flex-1 flex-col">
          <DialogMain>
            <DialogHeader>
              <DialogHeading>
                <DialogTitle>
                  {mode === "rollover"
                    ? t("project_cycles.lifecycle.rollover_modal_title", { name: cycle.name })
                    : t("project_cycles.lifecycle.complete_modal_title", { name: cycle.name })}
                </DialogTitle>
                <DialogDescription>
                  {mode === "rollover"
                    ? t("project_cycles.lifecycle.rollover_modal_description")
                    : t("project_cycles.lifecycle.complete_modal_description")}
                </DialogDescription>
              </DialogHeading>
            </DialogHeader>
            <DialogBody>
              <div className="flex flex-col gap-4 text-body-sm-regular">
                {mode === "complete" && (
                  <label className="flex items-start gap-2.5 text-body-sm-medium text-primary">
                    <Checkbox
                      checked={rolloverChecked}
                      disabled={!hasAnyTarget || isSubmitting}
                      onCheckedChange={(checked) => {
                        setRolloverChecked(Boolean(checked));
                        setErrorMessage(null);
                      }}
                    />
                    <span className={!hasAnyTarget ? "text-tertiary" : undefined}>
                      {t("project_cycles.lifecycle.rollover_checkbox")}
                    </span>
                  </label>
                )}

                {!hasAnyTarget && (
                  <p className="rounded-md border border-subtle bg-layer-1 px-3 py-2 text-body-xs-regular text-tertiary">
                    {t("project_cycles.lifecycle.no_rollover_target")}
                  </p>
                )}

                {effectiveRollover && hasAnyTarget && (
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="rollover-target-cycle" className="text-body-xs-medium text-secondary">
                      {t("project_cycles.lifecycle.target_cycle_label")}
                    </label>
                    <select
                      id="rollover-target-cycle"
                      className="h-9 w-full rounded-md border border-subtle bg-surface-1 px-3 text-body-sm-regular text-primary outline-none focus:border-accent-strong"
                      value={targetCycleId}
                      disabled={isSubmitting}
                      onChange={(event) => {
                        setTargetCycleId(event.target.value);
                        setErrorMessage(null);
                      }}
                    >
                      {autoDefaultTarget && (
                        <option value="">{t("project_cycles.lifecycle.target_auto_earliest")}</option>
                      )}
                      {explicitTargets.map((target) => (
                        <option key={target.id} value={target.id}>
                          {target.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {errorMessage && (
                  <p role="alert" className="text-body-xs-regular text-danger-primary">
                    {errorMessage}
                  </p>
                )}
              </div>
            </DialogBody>
            <DialogActions>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                stretch="auto"
                disabled={isSubmitting}
                label={t("cancel")}
                onClick={handleClose}
              />
              <Button
                type="submit"
                variant="primary"
                size="sm"
                stretch="auto"
                disabled={isSubmitting || (mode === "rollover" && !hasAnyTarget)}
                label={
                  isSubmitting
                    ? t("project_cycles.lifecycle.completing")
                    : mode === "rollover"
                      ? t("project_cycles.lifecycle.rollover_action")
                      : t("project_cycles.lifecycle.complete")
                }
              />
            </DialogActions>
          </DialogMain>
        </form>
      </DialogContent>
    </Dialog>
  );
});
