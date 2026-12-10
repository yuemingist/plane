/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useMemo, useState } from "react";
import useSWR from "swr";
import { CloseOutline, SearchOutline } from "@makeplane/propel/icons";
import { Badge } from "@makeplane/propel/components/badge";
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
import { EPageAccess } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import type { IPageTemplate } from "@plane/types";
import { extractTemplateErrorMessage, stripHtmlToPreview } from "@/components/settings/templates/template-helpers";
import { useAppRouter } from "@/hooks/use-app-router";
import {
  pageTemplateService,
  projectPageTemplatesPath,
  workspacePageTemplatesPath,
} from "@/services/template/page-template.service";

type Props = {
  isOpen: boolean;
  onClose: () => void;
  workspaceSlug: string;
  projectId: string;
  defaultAccess?: 0 | 1;
};

export function CreatePageFromTemplateModal({
  isOpen,
  onClose,
  workspaceSlug,
  projectId,
  defaultAccess = EPageAccess.PUBLIC,
}: Props) {
  const { t } = useTranslation();
  const router = useAppRouter();

  const { data: projectTemplates, isLoading: isLoadingProject } = useSWR<IPageTemplate[]>(
    isOpen ? projectPageTemplatesPath(workspaceSlug, projectId) : null,
    () => pageTemplateService.listProject(workspaceSlug, projectId)
  );
  const { data: workspaceTemplates, isLoading: isLoadingWorkspace } = useSWR<IPageTemplate[]>(
    isOpen ? workspacePageTemplatesPath(workspaceSlug) : null,
    () => pageTemplateService.listWorkspace(workspaceSlug)
  );

  const [query, setQuery] = useState("");
  const [selectedTemplate, setSelectedTemplate] = useState<IPageTemplate | null>(null);
  const [pageTitle, setPageTitle] = useState("");
  const [access, setAccess] = useState<0 | 1>(defaultAccess);
  const [isApplying, setIsApplying] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setQuery("");
    setSelectedTemplate(null);
    setPageTitle("");
    setAccess(defaultAccess);
  }, [isOpen, defaultAccess]);

  const normalizedQuery = query.trim().toLowerCase();
  const filteredProjectTemplates = useMemo(
    () =>
      (projectTemplates ?? []).filter(
        (tpl) =>
          !normalizedQuery ||
          tpl.name.toLowerCase().includes(normalizedQuery) ||
          tpl.description.toLowerCase().includes(normalizedQuery)
      ),
    [projectTemplates, normalizedQuery]
  );
  const filteredWorkspaceTemplates = useMemo(
    () =>
      (workspaceTemplates ?? []).filter(
        (tpl) =>
          !normalizedQuery ||
          tpl.name.toLowerCase().includes(normalizedQuery) ||
          tpl.description.toLowerCase().includes(normalizedQuery)
      ),
    [workspaceTemplates, normalizedQuery]
  );

  const activeTemplate = selectedTemplate ?? filteredProjectTemplates[0] ?? filteredWorkspaceTemplates[0] ?? null;

  const handleSelectTemplate = (tpl: IPageTemplate) => {
    setSelectedTemplate(tpl);
    setPageTitle(tpl.page_title ?? "");
  };

  const handleApply = async () => {
    if (!activeTemplate || isApplying) return;
    setIsApplying(true);
    try {
      const created = await pageTemplateService.instantiateProject(workspaceSlug, projectId, activeTemplate.id, {
        name: (selectedTemplate ? pageTitle : activeTemplate.page_title).trim() || undefined,
        access,
      });
      onClose();
      if (created?.id) {
        router.push(`/${workspaceSlug}/projects/${projectId}/pages/${created.id}`);
      }
    } catch (error) {
      setToast({
        type: "error",
        title: t("toast.error"),
        message: extractTemplateErrorMessage(error, t("common.something_went_wrong")),
      });
    } finally {
      setIsApplying(false);
    }
  };

  const isLoading = isLoadingProject || isLoadingWorkspace;
  const hasAny = (projectTemplates?.length ?? 0) > 0 || (workspaceTemplates?.length ?? 0) > 0;
  const hasMatches = filteredProjectTemplates.length > 0 || filteredWorkspaceTemplates.length > 0;

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open && !isApplying) onClose();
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
        <DialogMain>
          <DialogHeader>
            <DialogHeading>
              <DialogTitle>{t("templates.settings.use_page_template.title")}</DialogTitle>
            </DialogHeading>
          </DialogHeader>
          <DialogBody tabIndex={0}>
            <div className="flex flex-col gap-4 text-body-sm-regular">
              <div className="relative flex items-center">
                <SearchOutline className="pointer-events-none absolute left-3 size-4 text-tertiary" />
                <input
                  type="text"
                  className="h-9 w-full rounded-md border border-subtle bg-surface-1 pr-3 pl-9 text-body-sm-regular text-primary outline-none focus:border-accent-strong"
                  placeholder={t("templates.settings.use_page_template.search_placeholder")}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>

              {isLoading ? (
                <div className="rounded-lg border border-subtle p-6 text-center text-tertiary">
                  {t("common.loading")}
                </div>
              ) : !hasAny ? (
                <div className="rounded-lg border border-subtle p-6 text-center">
                  <p className="text-body-sm-semibold text-primary">
                    {t("templates.empty_state.page.no_templates.title")}
                  </p>
                  <p className="mt-1 text-body-xs-regular text-tertiary">
                    {t("templates.empty_state.page.no_templates.description")}
                  </p>
                </div>
              ) : !hasMatches ? (
                <div className="rounded-lg border border-subtle p-6 text-center">
                  <p className="text-body-sm-semibold text-primary">
                    {t("templates.empty_state.page.no_results.title")}
                  </p>
                  <p className="mt-1 text-body-xs-regular text-tertiary">
                    {t("templates.empty_state.page.no_results.description")}
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <div className="flex max-h-72 flex-col gap-3 overflow-y-auto pr-1">
                    {filteredProjectTemplates.length > 0 && (
                      <div className="flex flex-col gap-1.5">
                        <span className="text-body-xs-semibold text-tertiary">
                          {t("templates.settings.use_page_template.project_section")}
                        </span>
                        {filteredProjectTemplates.map((tpl) => {
                          const isSelected = activeTemplate?.id === tpl.id;
                          return (
                            <button
                              key={tpl.id}
                              type="button"
                              onClick={() => handleSelectTemplate(tpl)}
                              className={`flex flex-col items-start gap-1 rounded-md border p-2.5 text-left transition ${
                                isSelected
                                  ? "border-accent-strong bg-accent-subtle/40"
                                  : "border-subtle hover:bg-layer-1"
                              }`}
                            >
                              <span className="text-body-sm-medium text-primary">{tpl.name}</span>
                              {tpl.description && (
                                <span className="line-clamp-1 text-body-xs-regular text-tertiary">
                                  {tpl.description}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {filteredWorkspaceTemplates.length > 0 && (
                      <div className="flex flex-col gap-1.5">
                        <span className="text-body-xs-semibold text-tertiary">
                          {t("templates.settings.use_page_template.workspace_section")}
                        </span>
                        {filteredWorkspaceTemplates.map((tpl) => {
                          const isSelected = activeTemplate?.id === tpl.id;
                          return (
                            <button
                              key={tpl.id}
                              type="button"
                              onClick={() => handleSelectTemplate(tpl)}
                              className={`flex flex-col items-start gap-1 rounded-md border p-2.5 text-left transition ${
                                isSelected
                                  ? "border-accent-strong bg-accent-subtle/40"
                                  : "border-subtle hover:bg-layer-1"
                              }`}
                            >
                              <span className="text-body-sm-medium text-primary">{tpl.name}</span>
                              {tpl.description && (
                                <span className="line-clamp-1 text-body-xs-regular text-tertiary">
                                  {tpl.description}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>

                  {activeTemplate && (
                    <div className="flex flex-col gap-3 rounded-lg border border-subtle bg-layer-1 p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-body-sm-semibold text-primary">{activeTemplate.name}</span>
                        <Badge
                          size="xs"
                          variant="neutral"
                          label={
                            activeTemplate.scope === "project"
                              ? t("templates.settings.template_source.project.info")
                              : t("templates.settings.template_source.workspace.info")
                          }
                        />
                      </div>
                      <p className="text-body-xs-regular text-secondary">
                        {stripHtmlToPreview(
                          activeTemplate.description_stripped || activeTemplate.description_html,
                          240
                        )}
                      </p>

                      <div className="flex flex-col gap-1.5 border-t border-subtle pt-2">
                        <label htmlFor="from-tpl-page-title" className="text-body-xs-medium text-primary">
                          {t("templates.settings.use_page_template.page_title")}
                        </label>
                        <Input
                          id="from-tpl-page-title"
                          size="md"
                          placeholder={t("templates.settings.form.page.name.placeholder")}
                          value={selectedTemplate ? pageTitle : activeTemplate.page_title}
                          onChange={(e) => {
                            if (!selectedTemplate) setSelectedTemplate(activeTemplate);
                            setPageTitle(e.target.value);
                          }}
                        />
                      </div>

                      <div className="flex flex-col gap-1.5">
                        <label htmlFor="from-tpl-page-access" className="text-body-xs-medium text-primary">
                          {t("templates.settings.use_page_template.access_label")}
                        </label>
                        <select
                          id="from-tpl-page-access"
                          className="h-8 w-full rounded-md border border-subtle bg-surface-1 px-2 text-body-xs-regular text-primary outline-none focus:border-accent-strong"
                          value={access}
                          onChange={(e) => setAccess(Number(e.target.value) as 0 | 1)}
                        >
                          <option value={EPageAccess.PUBLIC}>
                            {t("templates.settings.form.project.network.public")}
                          </option>
                          <option value={EPageAccess.PRIVATE}>
                            {t("templates.settings.form.project.network.secret")}
                          </option>
                        </select>
                      </div>
                    </div>
                  )}
                </div>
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
              type="button"
              variant="primary"
              size="sm"
              stretch="auto"
              loading={isApplying}
              disabled={isApplying || !activeTemplate}
              label={
                isApplying
                  ? t("templates.settings.use_template.button.loading")
                  : t("templates.settings.use_template.button.default")
              }
              onClick={() => void handleApply()}
            />
          </DialogActions>
        </DialogMain>
      </DialogContent>
    </Dialog>
  );
}
