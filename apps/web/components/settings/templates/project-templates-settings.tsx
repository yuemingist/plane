/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { observer } from "mobx-react";
import { useSearchParams } from "next/navigation";
import { EUserPermissions } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import { IssueTemplatesSettings } from "@/components/settings/projects/issue-templates/issue-templates-settings";
import { useUserPermissions } from "@/hooks/store/user";
import { useAppRouter } from "@/hooks/use-app-router";
import { PageTemplatesList } from "./page-templates-list";

export type TProjectTemplatesTab = "work-items" | "pages";

const VALID_TABS = new Set<TProjectTemplatesTab>(["work-items", "pages"]);

type Props = {
  workspaceSlug: string;
  projectId: string;
  defaultTab?: TProjectTemplatesTab;
};

export const ProjectTemplatesSettings = observer(function ProjectTemplatesSettings({
  workspaceSlug,
  projectId,
  defaultTab = "work-items",
}: Props) {
  const { t } = useTranslation();
  const router = useAppRouter();
  const searchParams = useSearchParams();
  const { allowDirectProjectPermissions } = useUserPermissions();

  const isDirectProjectAdmin = allowDirectProjectPermissions([EUserPermissions.ADMIN], workspaceSlug, projectId);

  const rawTab = searchParams.get("tab") as TProjectTemplatesTab | null;
  const resolvedInitialTab = rawTab && VALID_TABS.has(rawTab) ? rawTab : defaultTab;
  const [activeTab, setActiveTab] = useState<TProjectTemplatesTab>(resolvedInitialTab);

  useEffect(() => {
    if (rawTab && VALID_TABS.has(rawTab)) {
      setActiveTab(rawTab);
    }
  }, [rawTab]);

  const handleTabChange = (tab: TProjectTemplatesTab) => {
    setActiveTab(tab);
    router.replace(`/${workspaceSlug}/settings/projects/${projectId}/templates?tab=${tab}`);
  };

  return (
    <div className="flex flex-col gap-5">
      <div
        role="tablist"
        aria-label={t("templates.settings.title")}
        className="flex items-center gap-2 border-b border-subtle pb-3"
      >
        {(
          [
            { key: "work-items", label: t("templates.settings.options.work_item.label") },
            { key: "pages", label: t("templates.settings.options.page.label") },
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

      {activeTab === "work-items" && <IssueTemplatesSettings workspaceSlug={workspaceSlug} projectId={projectId} />}

      {activeTab === "pages" && (
        <PageTemplatesList workspaceSlug={workspaceSlug} projectId={projectId} canManage={isDirectProjectAdmin} />
      )}
    </div>
  );
});
