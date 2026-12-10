/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useMemo, useState } from "react";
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
import { EPageAccess, EUserPermissions, EUserPermissionsLevel } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import type { IPageTemplate } from "@plane/types";
import { useProject } from "@/hooks/store/use-project";
import { useUserPermissions } from "@/hooks/store/user";
import { useAppRouter } from "@/hooks/use-app-router";
import { pageTemplateService } from "@/services/template/page-template.service";
import { extractTemplateErrorMessage, stripHtmlToPreview } from "./template-helpers";

type Props = {
  isOpen: boolean;
  onClose: () => void;
  workspaceSlug: string;
  template: IPageTemplate | null;
  fixedProjectId?: string;
  defaultAccess?: 0 | 1;
};

export function UsePageTemplateModal({
  isOpen,
  onClose,
  workspaceSlug,
  template,
  fixedProjectId,
  defaultAccess = EPageAccess.PUBLIC,
}: Props) {
  const { t } = useTranslation();
  const router = useAppRouter();
  const { workspaceProjectIds, getPartialProjectById } = useProject();
  const { allowPermissions } = useUserPermissions();

  const eligibleProjects = useMemo(
    () =>
      (workspaceProjectIds ?? [])
        .map((id) => getPartialProjectById(id))
        .filter(
          (project): project is NonNullable<typeof project> =>
            Boolean(project) &&
            !project?.archived_at &&
            allowPermissions(
              [EUserPermissions.ADMIN, EUserPermissions.MEMBER],
              EUserPermissionsLevel.PROJECT,
              workspaceSlug,
              project?.id
            )
        ),
    [allowPermissions, getPartialProjectById, workspaceProjectIds, workspaceSlug]
  );

  const firstEligibleProjectId = eligibleProjects[0]?.id ?? "";
  const [selectedProjectId, setSelectedProjectId] = useState(fixedProjectId ?? "");
  const [pageTitle, setPageTitle] = useState("");
  const [access, setAccess] = useState<0 | 1>(defaultAccess);
  const [isApplying, setIsApplying] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setSelectedProjectId(fixedProjectId ?? firstEligibleProjectId);
    setPageTitle(template?.page_title ?? "");
    setAccess(defaultAccess);
    setSubmitError(null);
  }, [isOpen, fixedProjectId, firstEligibleProjectId, template, defaultAccess]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!template || isApplying) return;

    const targetProjectId = fixedProjectId || selectedProjectId;
    if (!targetProjectId) {
      setSubmitError(t("templates.settings.no_accessible_projects"));
      return;
    }

    setSubmitError(null);
    setIsApplying(true);

    try {
      const payload = {
        name: pageTitle.trim() || undefined,
        access,
      };
      const createdPage =
        template.scope === "project" || fixedProjectId
          ? await pageTemplateService.instantiateProject(workspaceSlug, targetProjectId, template.id, payload)
          : await pageTemplateService.instantiateWorkspace(workspaceSlug, template.id, {
              ...payload,
              project_id: targetProjectId,
            });
      onClose();
      if (createdPage?.id) {
        router.push(`/${workspaceSlug}/projects/${targetProjectId}/pages/${createdPage.id}`);
      }
    } catch (error) {
      const message = extractTemplateErrorMessage(error, t("common.something_went_wrong"));
      setSubmitError(message);
      setToast({
        type: "error",
        title: t("toast.error"),
        message,
      });
    } finally {
      setIsApplying(false);
    }
  };

  const previewText = stripHtmlToPreview(template?.description_stripped || template?.description_html, 220);

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open && !isApplying) onClose();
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
                <DialogTitle>{t("templates.settings.use_page_template.title")}</DialogTitle>
              </DialogHeading>
            </DialogHeader>
            <DialogBody tabIndex={0}>
              <div className="flex flex-col gap-4 text-body-sm-regular">
                {template && (
                  <div className="rounded-md border border-subtle bg-layer-1 p-3">
                    <div className="text-body-sm-semibold text-primary">{template.name}</div>
                    {previewText && <p className="mt-1 text-body-xs-regular text-tertiary">{previewText}</p>}
                  </div>
                )}

                {!fixedProjectId && (
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="use-page-tpl-project" className="text-body-xs-medium text-primary">
                      {t("templates.settings.use_page_template.select_project")}
                    </label>
                    <select
                      id="use-page-tpl-project"
                      className="h-9 w-full rounded-md border border-subtle bg-surface-1 px-3 text-body-sm-regular text-primary outline-none focus:border-accent-strong"
                      value={selectedProjectId}
                      disabled={isApplying}
                      onChange={(event) => setSelectedProjectId(event.target.value)}
                    >
                      {eligibleProjects.length === 0 ? (
                        <option value="">{t("templates.settings.no_accessible_projects")}</option>
                      ) : (
                        eligibleProjects.map((proj) => (
                          <option key={proj.id} value={proj.id}>
                            {proj.name} ({proj.identifier})
                          </option>
                        ))
                      )}
                    </select>
                  </div>
                )}

                <div className="flex flex-col gap-1.5">
                  <label htmlFor="use-page-tpl-title" className="text-body-xs-medium text-primary">
                    {t("templates.settings.use_page_template.page_title")}
                  </label>
                  <Input
                    id="use-page-tpl-title"
                    size="md"
                    placeholder={t("templates.settings.form.page.name.placeholder")}
                    value={pageTitle}
                    disabled={isApplying}
                    onChange={(event) => setPageTitle(event.target.value)}
                  />
                </div>

                <div className="flex flex-col gap-1.5">
                  <label htmlFor="use-page-tpl-access" className="text-body-xs-medium text-primary">
                    {t("templates.settings.use_page_template.access_label")}
                  </label>
                  <select
                    id="use-page-tpl-access"
                    className="h-9 w-full rounded-md border border-subtle bg-surface-1 px-3 text-body-sm-regular text-primary outline-none focus:border-accent-strong"
                    value={access}
                    disabled={isApplying}
                    onChange={(event) => setAccess(Number(event.target.value) as 0 | 1)}
                  >
                    <option value={EPageAccess.PUBLIC}>{t("templates.settings.form.project.network.public")}</option>
                    <option value={EPageAccess.PRIVATE}>{t("templates.settings.form.project.network.secret")}</option>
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
                onClick={onClose}
              />
              <Button
                type="submit"
                variant="primary"
                size="sm"
                stretch="auto"
                loading={isApplying}
                disabled={isApplying || (!fixedProjectId && eligibleProjects.length === 0)}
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
