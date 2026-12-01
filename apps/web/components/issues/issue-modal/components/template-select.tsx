/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import useSWR from "swr";
import { useTranslation } from "@plane/i18n";
import type { IIssueTemplate } from "@plane/types";
import { useIssueModal } from "@/hooks/context/use-issue-modal";
import { issueTemplateService, issueTemplatesPath } from "@/services/issue/issue-template.service";

type Props = {
  workspaceSlug: string;
  projectId: string;
  disabled?: boolean;
};

export function IssueTemplateSelect({ workspaceSlug, projectId, disabled = false }: Props) {
  const { t } = useTranslation();
  const { workItemTemplateId, setWorkItemTemplateId, isApplyingTemplate } = useIssueModal();

  const { data: templates } = useSWR<IIssueTemplate[]>(
    workspaceSlug && projectId ? issueTemplatesPath(workspaceSlug, projectId) : null,
    () => issueTemplateService.list(workspaceSlug, projectId)
  );

  if (!templates || templates.length === 0) {
    return null;
  }

  return (
    <select
      aria-label={t("issue_templates.from_template")}
      className="h-7 max-w-44 rounded-md border border-subtle bg-layer-1 px-2 text-caption-sm-medium text-secondary outline-none focus:border-accent-strong"
      value={workItemTemplateId ?? ""}
      disabled={disabled || isApplyingTemplate}
      onChange={(event) => {
        const nextId = event.target.value;
        setWorkItemTemplateId(nextId || null);
      }}
    >
      <option value="">{t("issue_templates.from_template")}</option>
      {templates.map((template) => (
        <option key={template.id} value={template.id}>
          {template.is_default
            ? `${template.name} (${t("project_settings.issue_templates.default_badge")})`
            : template.name}
        </option>
      ))}
    </select>
  );
}
