/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { FormEvent } from "react";
import { useState } from "react";
import { observer } from "mobx-react";
import useSWR from "swr";
import { DeleteOutline, EditOutline } from "@makeplane/propel/icons";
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
import { Icon } from "@makeplane/propel/components/icon";
import { IconButton } from "@makeplane/propel/components/icon-button";
import { LabelPill } from "@plane/blocks/property-select";
import { setToast } from "@plane/blocks/toast";
import { EUserPermissions, EUserPermissionsLevel } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import type { TWikiPageLabel } from "@plane/types";
import { useUserPermissions } from "@/hooks/store/user";
import { extractWikiApiError, workspaceWikiService } from "@/services/wiki/workspace-wiki.service";

const LABEL_COLOR_PRESETS = ["#2563EB", "#0EA5E9", "#10B981", "#F59E0B", "#EF4444", "#8B5CF6", "#EC4899", "#64748B"];

type Props = {
  workspaceSlug: string;
  isOpen: boolean;
  onClose: () => void;
  onChanged?: () => Promise<void> | void;
};

export const WikiLabelsModal = observer(function WikiLabelsModal(props: Props) {
  const { workspaceSlug, isOpen, onClose, onChanged } = props;
  const { t } = useTranslation();
  const { allowPermissions } = useUserPermissions();
  const isWorkspaceAdmin = allowPermissions([EUserPermissions.ADMIN], EUserPermissionsLevel.WORKSPACE, workspaceSlug);

  const [editingLabel, setEditingLabel] = useState<TWikiPageLabel | null>(null);
  const [name, setName] = useState("");
  const [color, setColor] = useState(LABEL_COLOR_PRESETS[0]);
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const { data: labels, mutate } = useSWR<TWikiPageLabel[]>(
    isOpen && workspaceSlug ? ["WORKSPACE_WIKI_LABELS", workspaceSlug] : null,
    () => workspaceWikiService.listLabels(workspaceSlug)
  );

  const resetForm = () => {
    setEditingLabel(null);
    setName("");
    setColor(LABEL_COLOR_PRESETS[0]);
    setErrorMessage(null);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || !isWorkspaceAdmin || busy) return;
    if (!/^#[0-9a-fA-F]{6}$/.test(color)) {
      setErrorMessage(t("wiki_labels.invalid_color"));
      return;
    }

    setBusy(true);
    setErrorMessage(null);
    try {
      if (editingLabel) {
        await workspaceWikiService.updateLabel(workspaceSlug, editingLabel.id, {
          name: trimmed,
          color: color.toUpperCase(),
        });
        setToast({ type: "success", title: t("common.success"), message: t("wiki_labels.updated") });
      } else {
        await workspaceWikiService.createLabel(workspaceSlug, {
          name: trimmed,
          color: color.toUpperCase(),
        });
        setToast({ type: "success", title: t("common.success"), message: t("wiki_labels.created") });
      }
      resetForm();
      await mutate();
      await onChanged?.();
    } catch (error) {
      setErrorMessage(extractWikiApiError(error).message || t("common.something_went_wrong"));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (label: TWikiPageLabel) => {
    if (!isWorkspaceAdmin || busy) return;
    setBusy(true);
    setErrorMessage(null);
    try {
      await workspaceWikiService.deleteLabel(workspaceSlug, label.id);
      if (editingLabel?.id === label.id) resetForm();
      await mutate();
      await onChanged?.();
      setToast({ type: "success", title: t("common.success"), message: t("wiki_labels.deleted") });
    } catch (error) {
      setErrorMessage(extractWikiApiError(error).message || t("common.something_went_wrong"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open && !busy) {
          resetForm();
          onClose();
        }
      }}
    >
      <DialogContent size="md">
        <DialogMain>
          <DialogHeader>
            <DialogHeading>
              <DialogTitle>{t("wiki_labels.manage_title")}</DialogTitle>
            </DialogHeading>
          </DialogHeader>
          <DialogBody>
            <div className="space-y-4">
              {errorMessage && (
                <p
                  role="alert"
                  className="rounded-md border border-danger-subtle bg-danger-subtle/20 px-3 py-2 text-body-xs-regular text-danger-primary"
                >
                  {errorMessage}
                </p>
              )}

              {isWorkspaceAdmin && (
                <form
                  onSubmit={(event) => void handleSubmit(event)}
                  className="space-y-2.5 rounded-md border border-subtle bg-layer-1 p-3"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={name}
                      maxLength={80}
                      disabled={busy}
                      placeholder={t("wiki_labels.name_placeholder")}
                      onChange={(event) => setName(event.target.value)}
                      className="min-w-40 flex-1 rounded-md border border-subtle bg-surface-1 px-2.5 py-1.5 text-body-xs-regular text-primary"
                    />
                    <input
                      type="color"
                      aria-label={t("wiki_labels.color_label")}
                      value={color}
                      disabled={busy}
                      onChange={(event) => setColor(event.target.value)}
                      className="h-8 w-10 cursor-pointer rounded border border-subtle bg-surface-1 p-0.5"
                    />
                    <Button
                      type="submit"
                      variant="primary"
                      size="sm"
                      stretch="auto"
                      disabled={!name.trim() || busy}
                      loading={busy}
                      label={editingLabel ? t("common.save") : t("common.create")}
                    />
                    {editingLabel && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        stretch="auto"
                        disabled={busy}
                        label={t("common.cancel")}
                        onClick={resetForm}
                      />
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {LABEL_COLOR_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        aria-label={preset}
                        onClick={() => setColor(preset)}
                        className="size-4 rounded-full border border-subtle"
                        style={{ backgroundColor: preset }}
                      />
                    ))}
                  </div>
                </form>
              )}

              {!labels ? (
                <p role="status" className="text-body-xs-regular text-tertiary">
                  {t("common.loading")}
                </p>
              ) : labels.length === 0 ? (
                <p className="py-4 text-center text-body-xs-regular text-tertiary">{t("wiki_labels.empty")}</p>
              ) : (
                <ul className="max-h-72 divide-y divide-subtle overflow-y-auto">
                  {labels.map((label) => (
                    <li key={label.id} className="flex items-center justify-between gap-2 py-2">
                      <LabelPill label={label} variant="soft" />
                      {isWorkspaceAdmin && (
                        <div className="flex items-center gap-1">
                          <IconButton
                            type="button"
                            variant="ghost"
                            size="xs"
                            disabled={busy}
                            aria-label={`${t("common.edit")}: ${label.name}`}
                            icon={<Icon icon={EditOutline} />}
                            onClick={() => {
                              setEditingLabel(label);
                              setName(label.name);
                              setColor(label.color);
                              setErrorMessage(null);
                            }}
                          />
                          <IconButton
                            type="button"
                            variant="ghost"
                            size="xs"
                            disabled={busy}
                            aria-label={`${t("common.delete")}: ${label.name}`}
                            icon={<Icon icon={DeleteOutline} />}
                            onClick={() => void handleDelete(label)}
                          />
                        </div>
                      )}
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
            disabled={busy}
            label={t("close")}
            onClick={() => {
              resetForm();
              onClose();
            }}
          />
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
});
