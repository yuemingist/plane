/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import useSWR from "swr";
import { Badge } from "@makeplane/propel/components/badge";
import { Button } from "@makeplane/propel/components/button";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { IProjectTemplate } from "@plane/types";
import { projectTemplateService, projectTemplatesPath } from "@/services/template/project-template.service";
import { DeleteTemplateModal } from "./delete-template-modal";
import { ProjectTemplateFormModal } from "./project-template-form-modal";
import { getProjectTemplateSummaryCounts } from "./template-helpers";
import { UseProjectTemplateModal } from "./use-project-template-modal";

type Props = {
  workspaceSlug: string;
  canManage: boolean;
  showCreateButton?: boolean;
};

export function ProjectTemplatesList({ workspaceSlug, canManage, showCreateButton = true }: Props) {
  const { t } = useTranslation();
  const swrKey = projectTemplatesPath(workspaceSlug);

  const {
    data: templates,
    error,
    mutate,
  } = useSWR<IProjectTemplate[]>(swrKey, () => projectTemplateService.list(workspaceSlug));

  const [isFormOpen, setIsFormOpen] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState<IProjectTemplate | null>(null);
  const [usingTemplate, setUsingTemplate] = useState<IProjectTemplate | null>(null);
  const [deletingTemplate, setDeletingTemplate] = useState<IProjectTemplate | null>(null);

  const handleDeleteConfirm = async () => {
    if (!deletingTemplate) return;
    try {
      await projectTemplateService.deleteTemplate(workspaceSlug, deletingTemplate.id);
      await mutate();
      setToast({
        type: "success",
        title: t("templates.settings.toasts.delete.success.title"),
        message: t("templates.settings.toasts.delete.success.message", {
          templateName: deletingTemplate.name,
          templateType: t("templates.settings.options.project.label"),
        }),
      });
    } catch {
      setToast({
        type: "error",
        title: t("templates.settings.toasts.delete.error.title"),
        message: t("templates.settings.toasts.delete.error.message"),
      });
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {showCreateButton && (
        <div className="flex items-center justify-between gap-3">
          {!canManage && (
            <p className="text-body-xs-regular text-tertiary">
              {t("templates.settings.create_template.no_permission.workspace")}
            </p>
          )}
          {canManage && (
            <div className="ml-auto">
              <Button
                type="button"
                variant="primary"
                size="sm"
                stretch="auto"
                label={t("templates.settings.new_project_template")}
                onClick={() => {
                  setEditingTemplate(null);
                  setIsFormOpen(true);
                }}
              />
            </div>
          )}
        </div>
      )}

      {error && !templates ? (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-lg border border-subtle p-4">
          <span className="text-body-sm-regular text-danger-primary">{t("common.something_went_wrong")}</span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            stretch="auto"
            label={t("common.retry")}
            onClick={() => void mutate()}
          />
        </div>
      ) : !templates ? (
        <div role="status" className="rounded-lg border border-subtle p-6 text-body-sm-regular text-tertiary">
          {t("common.loading")}
        </div>
      ) : templates.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-lg border border-subtle p-6 text-center">
          <p className="text-body-sm-regular text-tertiary">{t("templates.settings.description")}</p>
          {canManage ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              stretch="auto"
              label={t("templates.settings.new_project_template")}
              onClick={() => {
                setEditingTemplate(null);
                setIsFormOpen(true);
              }}
            />
          ) : (
            <p className="text-body-xs-regular text-tertiary">
              {t("templates.settings.create_template.no_permission.workspace")}
            </p>
          )}
        </div>
      ) : (
        <ul className="divide-y divide-subtle rounded-lg border border-subtle">
          {templates.map((template) => {
            const counts = getProjectTemplateSummaryCounts(template);
            return (
              <li key={template.id} className="flex flex-col justify-between gap-3 p-4 sm:flex-row sm:items-center">
                <div className="flex min-w-0 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-body-sm-semibold text-primary">{template.name}</span>
                    <Badge
                      size="xs"
                      variant="neutral"
                      label={
                        template.network === 0
                          ? t("templates.settings.form.project.network.secret")
                          : t("templates.settings.form.project.network.public")
                      }
                    />
                  </div>
                  {template.description && (
                    <p className="text-body-xs-regular text-secondary">{template.description}</p>
                  )}
                  <div className="flex flex-wrap gap-1.5">
                    <Badge
                      size="xs"
                      variant="neutral"
                      label={t("templates.settings.states_count", { count: counts.states })}
                    />
                    <Badge
                      size="xs"
                      variant="neutral"
                      label={t("templates.settings.labels_count", { count: counts.labels })}
                    />
                    <Badge
                      size="xs"
                      variant="neutral"
                      label={t("templates.settings.starter_items_count", { count: counts.starterItems })}
                    />
                  </div>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    stretch="auto"
                    label={t("templates.settings.use_template.button.default")}
                    onClick={() => setUsingTemplate(template)}
                  />
                  {canManage && (
                    <>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        stretch="auto"
                        label={t("common.edit")}
                        onClick={() => {
                          setEditingTemplate(template);
                          setIsFormOpen(true);
                        }}
                      />
                      <Button
                        type="button"
                        variant="danger-outline"
                        size="sm"
                        stretch="auto"
                        label={t("common.delete")}
                        onClick={() => setDeletingTemplate(template)}
                      />
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <ProjectTemplateFormModal
        isOpen={isFormOpen}
        onClose={() => setIsFormOpen(false)}
        onSaved={() => mutate()}
        workspaceSlug={workspaceSlug}
        template={editingTemplate}
      />

      <UseProjectTemplateModal
        isOpen={Boolean(usingTemplate)}
        onClose={() => setUsingTemplate(null)}
        workspaceSlug={workspaceSlug}
        template={usingTemplate}
      />

      <DeleteTemplateModal
        isOpen={Boolean(deletingTemplate)}
        templateName={deletingTemplate?.name ?? ""}
        onClose={() => setDeletingTemplate(null)}
        onConfirm={handleDeleteConfirm}
      />
    </div>
  );
}
