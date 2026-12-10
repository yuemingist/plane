/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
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
import { Input } from "@makeplane/propel/components/input";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { IProjectTemplate } from "@plane/types";
import { projectIdentifierSanitizer } from "@plane/utils";
import { useProject } from "@/hooks/store/use-project";
import { useAppRouter } from "@/hooks/use-app-router";
import {
  extractTemplateErrorMessage,
  getProjectTemplateSummaryCounts,
  resolveSessionIdempotencyKey,
} from "./template-helpers";
import type { TIdempotencySessionCache } from "./template-helpers";

type Props = {
  isOpen: boolean;
  onClose: () => void;
  workspaceSlug: string;
  template: IProjectTemplate | null;
};

export function UseProjectTemplateModal({ isOpen, onClose, workspaceSlug, template }: Props) {
  const { t } = useTranslation();
  const router = useAppRouter();
  const { createProjectFromTemplate } = useProject();

  const [name, setName] = useState("");
  const [identifier, setIdentifier] = useState("");
  const [description, setDescription] = useState("");
  const [network, setNetwork] = useState<0 | 2>(2);
  const [autoSyncIdentifier, setAutoSyncIdentifier] = useState(true);
  const [nameError, setNameError] = useState<string | null>(null);
  const [identifierError, setIdentifierError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isApplying, setIsApplying] = useState(false);
  const idempotencyRef = useRef<TIdempotencySessionCache | null>(null);
  const latestTemplateRef = useRef<IProjectTemplate | null>(template);
  latestTemplateRef.current = template;
  const templateId = template?.id ?? null;

  useEffect(() => {
    idempotencyRef.current = null;
    const currentTemplate = latestTemplateRef.current;
    if (!isOpen || !currentTemplate) return;
    const defaultName = currentTemplate.default_project_name || currentTemplate.name;
    setName(defaultName);
    setIdentifier(projectIdentifierSanitizer(defaultName).substring(0, 12));
    setDescription(currentTemplate.default_project_description ?? "");
    setNetwork(currentTemplate.network ?? 2);
    setAutoSyncIdentifier(true);
    setNameError(null);
    setIdentifierError(null);
    setSubmitError(null);
  }, [isOpen, templateId, workspaceSlug]);

  const handleModalClose = () => {
    idempotencyRef.current = null;
    onClose();
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!template || isApplying) return;

    const trimmedName = name.trim();
    const cleanedIdentifier = identifier.trim().toUpperCase();

    if (!trimmedName) {
      setNameError(t("name_is_required"));
      return;
    }
    if (cleanedIdentifier.length < 2 || cleanedIdentifier.length > 12) {
      setIdentifierError(t("project_id_min_char"));
      return;
    }

    setNameError(null);
    setIdentifierError(null);
    setSubmitError(null);
    setIsApplying(true);

    try {
      const trimmedDescription = description.trim();
      const idempotencyKey = resolveSessionIdempotencyKey(idempotencyRef, {
        workspaceSlug,
        templateId: template.id,
        name: trimmedName,
        identifier: cleanedIdentifier,
        description: trimmedDescription,
        coverImage: template.cover_image ?? null,
        network,
        projectLead: null,
      });
      const created = await createProjectFromTemplate(
        workspaceSlug,
        template.id,
        {
          name: trimmedName,
          identifier: cleanedIdentifier,
          description: trimmedDescription,
          cover_image: template.cover_image,
          network,
        },
        idempotencyKey
      );
      idempotencyRef.current = null;
      setToast({
        type: "success",
        title: t("success"),
        message: t("project_created_successfully"),
      });
      handleModalClose();
      if (created?.id) {
        router.push(`/${workspaceSlug}/projects/${created.id}/issues`);
      }
    } catch (error) {
      const record = (error && typeof error === "object" ? error : {}) as Record<string, unknown>;
      const nameErrs = Array.isArray(record.name) ? record.name : [];
      const idErrs = Array.isArray(record.identifier) ? record.identifier : [];
      if (nameErrs.includes("PROJECT_NAME_ALREADY_EXIST")) {
        setNameError(t("project_name_already_taken"));
      } else if (typeof nameErrs[0] === "string") {
        setNameError(nameErrs[0]);
      }
      if (idErrs.includes("PROJECT_IDENTIFIER_ALREADY_EXIST")) {
        setIdentifierError(t("project_identifier_already_taken"));
      } else if (typeof idErrs[0] === "string") {
        setIdentifierError(idErrs[0]);
      }
      if (!nameErrs.length && !idErrs.length) {
        const message = extractTemplateErrorMessage(error, t("something_went_wrong"));
        setSubmitError(message);
        setToast({
          type: "error",
          title: t("toast.error"),
          message,
        });
      }
    } finally {
      setIsApplying(false);
    }
  };

  const counts = template ? getProjectTemplateSummaryCounts(template) : null;

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open && !isApplying) handleModalClose();
      }}
    >
      <DialogContent size="md">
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
                <DialogTitle>{t("templates.settings.use_project_template.title")}</DialogTitle>
              </DialogHeading>
            </DialogHeader>
            <DialogBody tabIndex={0}>
              <div className="flex flex-col gap-4 text-body-sm-regular">
                {template && counts && (
                  <div className="rounded-md border border-subtle bg-layer-1 p-3">
                    <div className="text-body-sm-semibold text-primary">{template.name}</div>
                    <p className="mt-1 text-body-xs-regular text-tertiary">
                      {t("templates.settings.use_project_template.summary", counts)}
                    </p>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="flex flex-col gap-1.5 sm:col-span-2">
                    <label htmlFor="use-proj-tpl-name" className="text-body-xs-medium text-primary">
                      {t("project_name")} *
                    </label>
                    <Input
                      id="use-proj-tpl-name"
                      size="md"
                      value={name}
                      disabled={isApplying}
                      onChange={(e) => {
                        const nextName = e.target.value;
                        setName(nextName);
                        setNameError(null);
                        if (autoSyncIdentifier) {
                          setIdentifier(projectIdentifierSanitizer(nextName).substring(0, 12));
                          setIdentifierError(null);
                        }
                      }}
                    />
                    {nameError && (
                      <p role="alert" className="text-body-xs-regular text-danger-primary">
                        {nameError}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="use-proj-tpl-identifier" className="text-body-xs-medium text-primary">
                      {t("project_id")} *
                    </label>
                    <Input
                      id="use-proj-tpl-identifier"
                      size="md"
                      value={identifier}
                      disabled={isApplying}
                      onChange={(e) => {
                        setAutoSyncIdentifier(false);
                        setIdentifier(projectIdentifierSanitizer(e.target.value).substring(0, 12));
                        setIdentifierError(null);
                      }}
                    />
                    {identifierError && (
                      <p role="alert" className="text-body-xs-regular text-danger-primary">
                        {identifierError}
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex flex-col gap-1.5">
                  <label htmlFor="use-proj-tpl-description" className="text-body-xs-medium text-primary">
                    {t("description")}
                  </label>
                  <textarea
                    id="use-proj-tpl-description"
                    rows={2}
                    className="w-full rounded-md border border-subtle bg-surface-1 px-3 py-2 text-body-sm-regular text-primary outline-none focus:border-accent-strong"
                    value={description}
                    disabled={isApplying}
                    onChange={(e) => setDescription(e.target.value)}
                  />
                </div>

                <div className="flex flex-col gap-1.5">
                  <label htmlFor="use-proj-tpl-network" className="text-body-xs-medium text-primary">
                    {t("templates.settings.form.project.network.label")}
                  </label>
                  <select
                    id="use-proj-tpl-network"
                    className="h-9 w-full rounded-md border border-subtle bg-surface-1 px-3 text-body-sm-regular text-primary outline-none focus:border-accent-strong"
                    value={network}
                    disabled={isApplying}
                    onChange={(e) => setNetwork(Number(e.target.value) as 0 | 2)}
                  >
                    <option value={2}>{t("templates.settings.form.project.network.public")}</option>
                    <option value={0}>{t("templates.settings.form.project.network.secret")}</option>
                  </select>
                </div>

                {submitError && (
                  <p role="alert" className="text-body-xs-regular text-danger-primary">
                    {submitError}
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
                disabled={isApplying}
                label={t("cancel")}
                onClick={handleModalClose}
              />
              <Button
                type="submit"
                variant="primary"
                size="sm"
                stretch="auto"
                loading={isApplying}
                disabled={isApplying}
                label={
                  isApplying
                    ? t("templates.settings.use_template.button.loading")
                    : t("templates.settings.use_template.button.default")
                }
              />
            </DialogActions>
          </DialogMain>
        </form>
      </DialogContent>
    </Dialog>
  );
}
