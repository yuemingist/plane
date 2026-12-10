/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { CloseOutline } from "@makeplane/propel/icons";
import { Button } from "@makeplane/propel/components/button";
import {
  Dialog,
  DialogActions,
  DialogBody,
  DialogClose,
  DialogCloseGroup,
  DialogContent,
  DialogHeader,
  DialogHeading,
  DialogMain,
  DialogTitle,
} from "@makeplane/propel/components/dialog";
import { IconButton } from "@makeplane/propel/components/icon-button";
import { useTranslation } from "@plane/i18n";

type Props = {
  isOpen: boolean;
  templateName: string;
  onClose: () => void;
  onConfirm: () => Promise<void>;
};

export function DeleteTemplateModal({ isOpen, templateName, onClose, onConfirm }: Props) {
  const { t } = useTranslation();
  const [isDeleting, setIsDeleting] = useState(false);

  const handleConfirm = async () => {
    if (isDeleting) return;
    setIsDeleting(true);
    try {
      await onConfirm();
      onClose();
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open && !isDeleting) onClose();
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
        <DialogMain>
          <DialogHeader>
            <DialogHeading>
              <DialogTitle>{t("templates.settings.delete_confirmation.title")}</DialogTitle>
            </DialogHeading>
          </DialogHeader>
          <DialogBody>
            <div className="flex flex-col gap-2 text-body-sm-regular text-secondary">
              <p>
                {t("templates.settings.delete_confirmation.description.prefix")}
                <span className="font-semibold text-primary">{templateName}</span>
                {t("templates.settings.delete_confirmation.description.suffix")}
              </p>
              <p className="text-body-xs-regular text-tertiary">
                {t("templates.settings.delete_confirmation.safe_note")}
              </p>
            </div>
          </DialogBody>
          <DialogActions>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              stretch="auto"
              disabled={isDeleting}
              label={t("cancel")}
              onClick={onClose}
            />
            <Button
              type="button"
              variant="danger"
              size="sm"
              stretch="auto"
              loading={isDeleting}
              disabled={isDeleting}
              label={t("common.delete")}
              onClick={() => void handleConfirm()}
            />
          </DialogActions>
        </DialogMain>
      </DialogContent>
    </Dialog>
  );
}
