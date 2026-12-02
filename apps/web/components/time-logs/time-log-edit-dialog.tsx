/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { FormEvent } from "react";
import { useEffect, useState } from "react";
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
import { useTranslation } from "@plane/i18n";
import type { TIssueTimeLogRow, TIssueTimeLogUpdateInput } from "@plane/types";

type Props = {
  entry: TIssueTimeLogRow | null;
  isSaving: boolean;
  onClose: () => void;
  onSave: (entry: TIssueTimeLogRow, payload: TIssueTimeLogUpdateInput) => Promise<void>;
};

const fieldClass = "w-full rounded-md border border-subtle bg-surface-1 px-2.5 py-1.5 text-primary";

export function TimeLogEditDialog({ entry, isSaving, onClose, onSave }: Props) {
  const { t } = useTranslation();
  const [minutes, setMinutes] = useState("");
  const [date, setDate] = useState("");
  const [description, setDescription] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!entry) return;
    setMinutes(String(entry.duration_minutes));
    setDate(entry.date);
    setDescription(entry.description ?? "");
    setErrorMessage(null);
  }, [entry]);

  const durationMinutes = Number(minutes);
  const validDuration = Number.isSafeInteger(durationMinutes) && durationMinutes > 0;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!entry || !validDuration || !date || isSaving) return;
    setErrorMessage(null);
    try {
      await onSave(entry, {
        duration_minutes: durationMinutes,
        date,
        description: description.trim(),
      });
    } catch {
      setErrorMessage(t("common.something_went_wrong"));
    }
  };

  return (
    <Dialog
      open={entry !== null}
      onOpenChange={(open) => {
        if (!open && !isSaving) onClose();
      }}
    >
      <DialogContent size="sm">
        <form
          onSubmit={(event) => {
            void handleSubmit(event);
          }}
          className="flex min-h-0 flex-1 flex-col"
        >
          <DialogMain>
            <DialogHeader>
              <DialogHeading>
                <DialogTitle>{t("project_time_logs.edit_title")}</DialogTitle>
              </DialogHeading>
            </DialogHeader>
            <DialogBody>
              {entry && (
                <div className="flex flex-col gap-3 text-body-sm-regular">
                  <div className="rounded-md bg-layer-1 px-3 py-2 text-secondary">
                    {entry.issue_identifier ? `${entry.issue_identifier} ` : ""}
                    {entry.issue_name}
                  </div>
                  <label className="flex flex-col gap-1">
                    <span className="text-body-xs-medium text-secondary">{t("issue.time_logs.minutes")}</span>
                    <input
                      className={fieldClass}
                      type="number"
                      min={1}
                      step={1}
                      required
                      value={minutes}
                      onChange={(event) => setMinutes(event.target.value)}
                      disabled={isSaving}
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-body-xs-medium text-secondary">{t("date")}</span>
                    <input
                      className={fieldClass}
                      type="date"
                      required
                      value={date}
                      onChange={(event) => setDate(event.target.value)}
                      disabled={isSaving}
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    <span className="text-body-xs-medium text-secondary">{t("common.description")}</span>
                    <textarea
                      className={fieldClass}
                      rows={3}
                      maxLength={255}
                      value={description}
                      onChange={(event) => setDescription(event.target.value)}
                      disabled={isSaving}
                    />
                  </label>
                  {errorMessage && (
                    <p role="alert" className="text-body-xs-regular text-danger-primary">
                      {errorMessage}
                    </p>
                  )}
                </div>
              )}
            </DialogBody>
          </DialogMain>
          <DialogActions>
            <Button
              type="button"
              variant="ghost"
              size="md"
              stretch="auto"
              label={t("cancel")}
              disabled={isSaving}
              onClick={onClose}
            />
            <Button
              type="submit"
              variant="primary"
              size="md"
              stretch="auto"
              label={t("save")}
              loading={isSaving}
              disabled={isSaving || !validDuration || !date}
            />
          </DialogActions>
        </form>
      </DialogContent>
    </Dialog>
  );
}
