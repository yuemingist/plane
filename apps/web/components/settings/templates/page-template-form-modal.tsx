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
import type { EditorRefApi } from "@plane/editor";
import { useTranslation } from "@plane/i18n";
import type { IPageTemplate } from "@plane/types";
import { RichTextEditor } from "@/components/editor/rich-text";
import { useWorkspace } from "@/hooks/store/use-workspace";
import { pageTemplateService } from "@/services/template/page-template.service";
import { extractTemplateErrorMessage, isTemplateContentEmpty } from "./template-helpers";

type Props = {
  isOpen: boolean;
  onClose: () => void;
  onSaved: () => Promise<unknown> | void;
  workspaceSlug: string;
  projectId?: string;
  template?: IPageTemplate | null;
};

export function PageTemplateFormModal({ isOpen, onClose, onSaved, workspaceSlug, projectId, template }: Props) {
  const { t } = useTranslation();
  const { currentWorkspace } = useWorkspace();
  const editorRef = useRef<EditorRefApi | null>(null);

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [pageTitle, setPageTitle] = useState("");
  const [descriptionHtml, setDescriptionHtml] = useState("<p></p>");
  const [nameError, setNameError] = useState<string | null>(null);
  const [contentError, setContentError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setName(template?.name ?? "");
    setDescription(template?.description ?? "");
    setPageTitle(template?.page_title ?? "");
    setDescriptionHtml(template?.description_html || "<p></p>");
    setNameError(null);
    setContentError(null);
    setSubmitError(null);
  }, [isOpen, template]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSaving) return;

    const trimmedName = name.trim();
    if (!trimmedName) {
      setNameError(t("templates.settings.form.page.template.name.validation.required"));
      return;
    }
    if (trimmedName.length > 255) {
      setNameError(t("templates.settings.form.page.template.name.validation.maxLength"));
      return;
    }
    if (isTemplateContentEmpty(descriptionHtml)) {
      setContentError(t("templates.settings.form.page.content.validation.required"));
      return;
    }

    setNameError(null);
    setContentError(null);
    setSubmitError(null);
    setIsSaving(true);

    const payload = {
      name: trimmedName,
      description: description.trim(),
      page_title: pageTitle.trim(),
      description_html: descriptionHtml,
    };

    try {
      if (template) {
        if (projectId) {
          await pageTemplateService.updateProject(workspaceSlug, projectId, template.id, payload);
        } else {
          await pageTemplateService.updateWorkspace(workspaceSlug, template.id, payload);
        }
        setToast({
          type: "success",
          title: t("templates.settings.toasts.update.success.title"),
          message: t("templates.settings.toasts.update.success.message", {
            templateName: trimmedName,
            templateType: t("templates.settings.options.page.label"),
          }),
        });
      } else {
        if (projectId) {
          await pageTemplateService.createProject(workspaceSlug, projectId, payload);
        } else {
          await pageTemplateService.createWorkspace(workspaceSlug, payload);
        }
        setToast({
          type: "success",
          title: t("templates.settings.toasts.create.success.title"),
          message: t("templates.settings.toasts.create.success.message", {
            templateName: trimmedName,
            templateType: t("templates.settings.options.page.label"),
          }),
        });
      }
      await onSaved();
      onClose();
    } catch (error) {
      const fallback = template
        ? t("templates.settings.toasts.update.error.title")
        : t("templates.settings.toasts.create.error.title");
      const message = extractTemplateErrorMessage(error, fallback);
      setSubmitError(message);
      setToast({
        type: "error",
        title: t("toast.error"),
        message,
      });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open && !isSaving) onClose();
      }}
    >
      <DialogContent size="lg">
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
                  {template ? t("templates.settings.edit_page_template") : t("templates.settings.new_page_template")}
                </DialogTitle>
              </DialogHeading>
            </DialogHeader>
            <DialogBody tabIndex={0}>
              <div className="flex flex-col gap-4 text-body-sm-regular">
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="page-template-name" className="text-body-xs-medium text-primary">
                    {t("templates.settings.form.page.template.name.label")} *
                  </label>
                  <Input
                    id="page-template-name"
                    size="md"
                    placeholder={t("templates.settings.form.page.template.name.placeholder")}
                    value={name}
                    disabled={isSaving}
                    onChange={(event) => {
                      setName(event.target.value);
                      setNameError(null);
                    }}
                  />
                  {nameError && (
                    <p role="alert" className="text-body-xs-regular text-danger-primary">
                      {nameError}
                    </p>
                  )}
                </div>

                <div className="flex flex-col gap-1.5">
                  <label htmlFor="page-template-description" className="text-body-xs-medium text-primary">
                    {t("templates.settings.form.page.template.description.label")}
                  </label>
                  <textarea
                    id="page-template-description"
                    rows={2}
                    maxLength={1000}
                    className="w-full rounded-md border border-subtle bg-surface-1 px-3 py-2 text-body-sm-regular text-primary outline-none focus:border-accent-strong"
                    placeholder={t("templates.settings.form.page.template.description.placeholder")}
                    value={description}
                    disabled={isSaving}
                    onChange={(event) => setDescription(event.target.value)}
                  />
                </div>

                <div className="flex flex-col gap-1.5">
                  <label htmlFor="page-template-page-title" className="text-body-xs-medium text-primary">
                    {t("templates.settings.form.page.name.label")}
                  </label>
                  <Input
                    id="page-template-page-title"
                    size="md"
                    placeholder={t("templates.settings.form.page.name.placeholder")}
                    value={pageTitle}
                    disabled={isSaving}
                    onChange={(event) => setPageTitle(event.target.value)}
                  />
                </div>

                <div className="flex flex-col gap-1.5">
                  <span className="text-body-xs-medium text-primary">
                    {t("templates.settings.form.page.content.label")} *
                  </span>
                  <div className="min-h-[200px] rounded-md border border-subtle bg-surface-1 p-2">
                    <RichTextEditor
                      key={`${template?.id ?? "new"}-${isOpen ? "open" : "closed"}`}
                      ref={editorRef}
                      id={`page-template-editor-${template?.id ?? "new"}`}
                      workspaceSlug={workspaceSlug}
                      workspaceId={currentWorkspace?.id ?? ""}
                      projectId={projectId}
                      editable={!isSaving}
                      disabledExtensions={["image", "ai", "collaboration-cursor"]}
                      initialValue={descriptionHtml}
                      placeholder={t("templates.settings.form.page.content.placeholder")}
                      searchMentionCallback={async () => ({})}
                      uploadFile={async () => ""}
                      duplicateFile={async () => ""}
                      onChange={(_json, html) => {
                        setDescriptionHtml(html);
                        setContentError(null);
                      }}
                    />
                  </div>
                  {contentError && (
                    <p role="alert" className="text-body-xs-regular text-danger-primary">
                      {contentError}
                    </p>
                  )}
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
                disabled={isSaving}
                label={t("cancel")}
                onClick={onClose}
              />
              <Button
                type="submit"
                variant="primary"
                size="sm"
                stretch="auto"
                loading={isSaving}
                disabled={isSaving}
                label={
                  template
                    ? t("templates.settings.form.page.button.update")
                    : t("templates.settings.form.page.button.create")
                }
              />
            </DialogActions>
          </DialogMain>
        </form>
      </DialogContent>
    </Dialog>
  );
}
