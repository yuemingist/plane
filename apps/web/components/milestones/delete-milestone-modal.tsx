/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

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
import { useTranslation } from "@plane/i18n";
import type { IMilestone } from "@plane/types";
import { useMilestone } from "@/hooks/store/use-milestone";

export type DeleteMilestoneModalProps = {
  isOpen: boolean;
  onClose: () => void;
  workspaceSlug: string;
  projectId: string;
  milestone: IMilestone | null;
};

export const DeleteMilestoneModal = observer(function DeleteMilestoneModal(props: DeleteMilestoneModalProps) {
  const { isOpen, onClose, workspaceSlug, projectId, milestone } = props;
  const { t } = useTranslation();
  const { deleteMilestone } = useMilestone();
  const [isDeleting, setIsDeleting] = useState(false);

  const handleConfirmDelete = async () => {
    if (!milestone || isDeleting) return;
    setIsDeleting(true);
    try {
      await deleteMilestone(workspaceSlug, projectId, milestone.id);
      setToast({
        type: "success",
        title: t("common.success"),
        message: t("project_milestones.form.delete_success"),
      });
      onClose();
    } catch {
      setToast({
        type: "error",
        title: t("common.error.label"),
        message: t("project_milestones.form.delete_failed"),
      });
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="sm">
        <DialogMain>
          <DialogHeader>
            <DialogHeading>
              <DialogTitle>{t("project_milestones.delete_confirm_title")}</DialogTitle>
            </DialogHeading>
          </DialogHeader>
          <DialogBody>
            <p className="text-body-xs-regular text-secondary">
              {milestone?.name ? `${milestone.name}: ` : ""}
              {t("project_milestones.delete_confirm_description")}
            </p>
          </DialogBody>
        </DialogMain>
        <DialogActions>
          <Button
            type="button"
            variant="secondary"
            size="md"
            stretch="auto"
            label={t("common.cancel")}
            disabled={isDeleting}
            onClick={onClose}
          />
          <Button
            type="button"
            variant="danger"
            size="md"
            stretch="auto"
            label={isDeleting ? t("common.deleting") : t("project_milestones.delete")}
            loading={isDeleting}
            disabled={isDeleting}
            onClick={() => void handleConfirmDelete()}
          />
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
});
