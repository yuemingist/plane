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
import { InputField } from "@makeplane/propel/components/input-field";
import { TextAreaField } from "@makeplane/propel/components/text-area-field";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { IMilestone, IMilestoneFormPayload, TMilestoneStatus } from "@plane/types";
import { useMilestone } from "@/hooks/store/use-milestone";
import { MILESTONE_STATUS_ORDER, validateMilestoneDates } from "./milestones-utils";

export type MilestoneModalProps = {
  isOpen: boolean;
  onClose: () => void;
  workspaceSlug: string;
  projectId: string;
  milestone?: IMilestone | null;
};

export const MilestoneModal = observer(function MilestoneModal(props: MilestoneModalProps) {
  const { isOpen, onClose, workspaceSlug, projectId, milestone } = props;
  const { t } = useTranslation();
  const { createMilestone, updateMilestone } = useMilestone();

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [status, setStatus] = useState<TMilestoneStatus>("planned");
  const [startDate, setStartDate] = useState("");
  const [targetDate, setTargetDate] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setName(milestone?.name ?? "");
    setDescription(milestone?.description ?? "");
    setStatus(milestone?.status ?? "planned");
    setStartDate(milestone?.start_date ?? "");
    setTargetDate(milestone?.target_date ?? "");
    setErrorMessage(null);
  }, [isOpen, milestone]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setErrorMessage(t("project_milestones.form.name_required"));
      return;
    }

    const normalizedStart = startDate.trim() || null;
    const normalizedTarget = targetDate.trim() || null;
    if (!validateMilestoneDates(normalizedStart, normalizedTarget)) {
      setErrorMessage(t("project_milestones.form.date_order_error"));
      return;
    }

    setErrorMessage(null);
    setIsSubmitting(true);
    const payload: IMilestoneFormPayload = {
      name: trimmedName,
      description: description.trim(),
      status,
      start_date: normalizedStart,
      target_date: normalizedTarget,
    };

    try {
      if (milestone) {
        await updateMilestone(workspaceSlug, projectId, milestone.id, payload);
        setToast({
          type: "success",
          title: t("common.success"),
          message: t("project_milestones.form.update_success"),
        });
      } else {
        await createMilestone(workspaceSlug, projectId, payload);
        setToast({
          type: "success",
          title: t("common.success"),
          message: t("project_milestones.form.create_success"),
        });
      }
      onClose();
    } catch {
      setErrorMessage(
        milestone ? t("project_milestones.form.update_failed") : t("project_milestones.form.create_failed")
      );
      setToast({
        type: "error",
        title: t("common.error.label"),
        message: milestone ? t("project_milestones.form.update_failed") : t("project_milestones.form.create_failed"),
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="md">
        <form className="flex min-h-0 flex-1 flex-col" onSubmit={handleSubmit}>
          <DialogMain>
            <DialogHeader>
              <DialogHeading>
                <DialogTitle>{milestone ? t("project_milestones.edit") : t("project_milestones.create")}</DialogTitle>
              </DialogHeading>
            </DialogHeader>
            <DialogBody>
              <div className="space-y-4">
                <InputField
                  id="milestone-name"
                  name="name"
                  size="lg"
                  orientation="vertical"
                  label={t("project_milestones.form.name_label")}
                  placeholder={t("project_milestones.form.name_placeholder")}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />

                <TextAreaField
                  id="milestone-description"
                  name="description"
                  size="lg"
                  label={t("project_milestones.form.description_label")}
                  placeholder={t("project_milestones.form.description_placeholder")}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />

                <div className="space-y-1.5">
                  <label htmlFor="milestone-status" className="block text-body-xs-semibold text-primary">
                    {t("project_milestones.status.label")}
                  </label>
                  <select
                    id="milestone-status"
                    aria-label={t("project_milestones.status.label")}
                    className="h-9 w-full rounded-md border border-subtle bg-surface-1 px-2.5 text-body-xs-regular text-primary outline-none focus:border-accent-strong"
                    value={status}
                    onChange={(e) => setStatus(e.target.value as TMilestoneStatus)}
                  >
                    {MILESTONE_STATUS_ORDER.map((statusOption) => (
                      <option key={statusOption} value={statusOption}>
                        {t(`project_milestones.status.${statusOption}`)}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label htmlFor="milestone-start-date" className="block text-body-xs-semibold text-primary">
                      {t("project_milestones.form.start_date_label")}
                    </label>
                    <input
                      id="milestone-start-date"
                      type="date"
                      className="h-9 w-full rounded-md border border-subtle bg-surface-1 px-2.5 text-body-xs-regular text-primary outline-none focus:border-accent-strong"
                      value={startDate}
                      onChange={(e) => setStartDate(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor="milestone-target-date" className="block text-body-xs-semibold text-primary">
                      {t("project_milestones.form.target_date_label")}
                    </label>
                    <input
                      id="milestone-target-date"
                      type="date"
                      className="h-9 w-full rounded-md border border-subtle bg-surface-1 px-2.5 text-body-xs-regular text-primary outline-none focus:border-accent-strong"
                      value={targetDate}
                      onChange={(e) => setTargetDate(e.target.value)}
                    />
                  </div>
                </div>

                {errorMessage && (
                  <p role="alert" className="text-caption-sm-medium text-danger-primary">
                    {errorMessage}
                  </p>
                )}
              </div>
            </DialogBody>
          </DialogMain>
          <DialogActions>
            <Button
              type="button"
              variant="secondary"
              size="md"
              stretch="auto"
              label={t("common.cancel")}
              onClick={onClose}
            />
            <Button
              type="submit"
              variant="primary"
              size="md"
              stretch="auto"
              label={milestone ? t("common.save") : t("project_milestones.create")}
              loading={isSubmitting}
              disabled={isSubmitting}
            />
          </DialogActions>
        </form>
      </DialogContent>
    </Dialog>
  );
});
