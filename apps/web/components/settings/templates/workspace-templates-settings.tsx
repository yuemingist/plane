/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { observer } from "mobx-react";
import { useSearchParams } from "next/navigation";
import { ChevronDownOutline } from "@makeplane/propel/icons";
import { Button } from "@makeplane/propel/components/button";
import { EUserPermissions, EUserPermissionsLevel } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import { IssueTemplatesSettings } from "@/components/settings/projects/issue-templates/issue-templates-settings";
import { useProject } from "@/hooks/store/use-project";
import { useUserPermissions } from "@/hooks/store/user";
import { useAppRouter } from "@/hooks/use-app-router";
import { pageTemplateService, workspacePageTemplatesPath } from "@/services/template/page-template.service";
import { projectTemplateService, projectTemplatesPath } from "@/services/template/project-template.service";
import { mutate } from "swr";
import { PageTemplateFormModal } from "./page-template-form-modal";
import { PageTemplatesList } from "./page-templates-list";
import { ProjectTemplateFormModal } from "./project-template-form-modal";
import { ProjectTemplatesList } from "./project-templates-list";

export type TWorkspaceTemplatesTab = "work-items" | "pages" | "projects";

const VALID_TABS = new Set<TWorkspaceTemplatesTab>(["work-items", "pages", "projects"]);

type Props = {
  workspaceSlug: string;
};

export const WorkspaceTemplatesSettings = observer(function WorkspaceTemplatesSettings({ workspaceSlug }: Props) {
  const { t } = useTranslation();
  const router = useAppRouter();
  const searchParams = useSearchParams();
  const { workspaceProjectIds, getPartialProjectById } = useProject();
  const { allowPermissions } = useUserPermissions();

  const isWorkspaceAdmin = allowPermissions([EUserPermissions.ADMIN], EUserPermissionsLevel.WORKSPACE, workspaceSlug);

  const manageableProjects = (workspaceProjectIds ?? [])
    .map((id) => getPartialProjectById(id))
    .filter(
      (proj): proj is NonNullable<typeof proj> =>
        Boolean(proj) &&
        !proj?.archived_at &&
        allowPermissions(
          [EUserPermissions.ADMIN, EUserPermissions.MEMBER],
          EUserPermissionsLevel.PROJECT,
          workspaceSlug,
          proj?.id
        )
    );

  const rawTab = searchParams.get("tab") as TWorkspaceTemplatesTab | null;
  const initialTab: TWorkspaceTemplatesTab = rawTab && VALID_TABS.has(rawTab) ? rawTab : "pages";
  const [activeTab, setActiveTab] = useState<TWorkspaceTemplatesTab>(initialTab);
  const [selectedProjectId, setSelectedProjectId] = useState<string>(() => manageableProjects[0]?.id ?? "");
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isPageTemplateModalOpen, setIsPageTemplateModalOpen] = useState(false);
  const [isProjectTemplateModalOpen, setIsProjectTemplateModalOpen] = useState(false);

  useEffect(() => {
    if (rawTab && VALID_TABS.has(rawTab)) {
      setActiveTab(rawTab);
    }
  }, [rawTab]);

  useEffect(() => {
    if (!selectedProjectId && manageableProjects[0]?.id) {
      setSelectedProjectId(manageableProjects[0].id);
    }
  }, [manageableProjects, selectedProjectId]);

  const handleTabChange = (tab: TWorkspaceTemplatesTab) => {
    setActiveTab(tab);
    router.replace(`/${workspaceSlug}/settings/templates?tab=${tab}`);
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-subtle pb-3">
        <div role="tablist" aria-label={t("templates.settings.title")} className="flex flex-wrap items-center gap-2">
          {(
            [
              { key: "work-items", label: t("templates.settings.options.work_item.label") },
              { key: "pages", label: t("templates.settings.options.page.label") },
              { key: "projects", label: t("templates.settings.options.project.label") },
            ] as const
          ).map((tab) => {
            const isSelected = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={isSelected}
                onClick={() => handleTabChange(tab.key)}
                className={`rounded-md px-3 py-1.5 text-body-xs-medium transition ${
                  isSelected
                    ? "bg-accent-subtle text-accent-primary"
                    : "text-secondary hover:bg-layer-1 hover:text-primary"
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {isWorkspaceAdmin && (
          <div className="relative">
            <Button
              type="button"
              variant="primary"
              size="sm"
              stretch="auto"
              icon={<ChevronDownOutline className="size-3.5" />}
              iconPosition="end"
              label={t("templates.settings.create_template.label")}
              onClick={() => setIsMenuOpen((prev) => !prev)}
            />
            {isMenuOpen && (
              <div
                role="menu"
                className="shadow-lg absolute right-0 z-20 mt-1 flex w-52 flex-col rounded-md border border-subtle bg-surface-1 p-1"
              >
                <button
                  type="button"
                  role="menuitem"
                  className="rounded px-3 py-2 text-left text-body-xs-medium text-primary hover:bg-layer-1"
                  onClick={() => {
                    setIsMenuOpen(false);
                    handleTabChange("pages");
                    setIsPageTemplateModalOpen(true);
                  }}
                >
                  {t("templates.settings.new_page_template")}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="rounded px-3 py-2 text-left text-body-xs-medium text-primary hover:bg-layer-1"
                  onClick={() => {
                    setIsMenuOpen(false);
                    handleTabChange("projects");
                    setIsProjectTemplateModalOpen(true);
                  }}
                >
                  {t("templates.settings.new_project_template")}
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="rounded px-3 py-2 text-left text-body-xs-medium text-primary hover:bg-layer-1"
                  onClick={() => {
                    setIsMenuOpen(false);
                    handleTabChange("work-items");
                  }}
                >
                  {t("templates.settings.new_work_item_template")}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {activeTab === "work-items" && (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <label htmlFor="ws-work-item-tpl-project" className="text-body-xs-medium text-primary">
              {t("templates.settings.work_item_project_label")}
            </label>
            <select
              id="ws-work-item-tpl-project"
              className="h-9 min-w-[220px] rounded-md border border-subtle bg-surface-1 px-3 text-body-sm-regular text-primary outline-none focus:border-accent-strong"
              value={selectedProjectId}
              onChange={(e) => setSelectedProjectId(e.target.value)}
            >
              {manageableProjects.length === 0 ? (
                <option value="">{t("templates.settings.no_accessible_projects")}</option>
              ) : (
                manageableProjects.map((proj) => (
                  <option key={proj.id} value={proj.id}>
                    {proj.name} ({proj.identifier})
                  </option>
                ))
              )}
            </select>
          </div>
          {selectedProjectId ? (
            <IssueTemplatesSettings workspaceSlug={workspaceSlug} projectId={selectedProjectId} />
          ) : (
            <div className="rounded-lg border border-subtle p-6 text-center text-body-sm-regular text-tertiary">
              {t("templates.settings.no_accessible_projects")}
            </div>
          )}
        </div>
      )}

      {activeTab === "pages" && (
        <PageTemplatesList workspaceSlug={workspaceSlug} canManage={isWorkspaceAdmin} showCreateButton={false} />
      )}

      {activeTab === "projects" && (
        <ProjectTemplatesList workspaceSlug={workspaceSlug} canManage={isWorkspaceAdmin} showCreateButton={false} />
      )}

      <PageTemplateFormModal
        isOpen={isPageTemplateModalOpen}
        onClose={() => setIsPageTemplateModalOpen(false)}
        onSaved={() =>
          mutate(workspacePageTemplatesPath(workspaceSlug), pageTemplateService.listWorkspace(workspaceSlug))
        }
        workspaceSlug={workspaceSlug}
      />

      <ProjectTemplateFormModal
        isOpen={isProjectTemplateModalOpen}
        onClose={() => setIsProjectTemplateModalOpen(false)}
        onSaved={() => mutate(projectTemplatesPath(workspaceSlug), projectTemplateService.list(workspaceSlug))}
        workspaceSlug={workspaceSlug}
      />
    </div>
  );
});
