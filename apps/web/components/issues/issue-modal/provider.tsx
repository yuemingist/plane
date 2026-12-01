/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { observer } from "mobx-react";
import { DEFAULT_WORK_ITEM_FORM_VALUES } from "@plane/constants";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { ISearchIssueResponse, TIssue, TIssuePropertyValueErrors } from "@plane/types";
import { IssueModalContext } from "@/components/issues/issue-modal/context";
import type { THandleTemplateChangeProps } from "@/components/issues/issue-modal/context";
import { isTemplateStaleError } from "@/components/settings/projects/issue-templates/template-utils";
import { useIssueProperty } from "@/hooks/store/use-issue-property";
import { useIssueType } from "@/hooks/store/use-issue-type";
import { useUser } from "@/hooks/store/user/user-user";
import { issueTemplateService } from "@/services/issue/issue-template.service";

export type TIssueModalProviderProps = {
  templateId?: string;
  dataForPreload?: Partial<TIssue>;
  allowedProjectIds?: string[];
  children: React.ReactNode;
};

export const IssueModalProvider = observer(function IssueModalProvider(props: TIssueModalProviderProps) {
  const { children, allowedProjectIds, templateId: initialTemplateId, dataForPreload } = props;
  const { t } = useTranslation();

  // states
  const [selectedParentIssue, setSelectedParentIssue] = useState<ISearchIssueResponse | null>(null);
  const [workItemTemplateId, setWorkItemTemplateId] = useState<string | null>(initialTemplateId ?? null);
  const [isApplyingTemplate, setIsApplyingTemplate] = useState(false);
  const [issuePropertyValueErrors, setIssuePropertyValueErrors] = useState<TIssuePropertyValueErrors>({});

  // store hooks
  const { projectsWithCreatePermissions } = useUser();
  const { getDefaultType } = useIssueType();
  const issuePropertyStore = useIssueProperty();
  // derived values
  const projectIdsWithCreatePermissions = Object.keys(projectsWithCreatePermissions ?? {});

  const handleTemplateChange = async ({
    workspaceSlug,
    projectId,
    getValues,
    reset,
    editorRef,
  }: THandleTemplateChangeProps) => {
    if (!workItemTemplateId || !workspaceSlug) return;
    const currentValues = (getValues as (() => TIssue) | undefined)?.() ?? dataForPreload;
    const resolvedProjectId = projectId ?? currentValues?.project_id ?? "";
    if (!resolvedProjectId) return;

    setIsApplyingTemplate(true);
    try {
      const { prefill } = await issueTemplateService.apply(workspaceSlug, resolvedProjectId, workItemTemplateId);
      const nextValues: Partial<TIssue> = {
        ...DEFAULT_WORK_ITEM_FORM_VALUES,
        ...dataForPreload,
        ...currentValues,
        project_id: resolvedProjectId,
        name: prefill.name !== undefined ? prefill.name : (currentValues?.name ?? ""),
        description_html:
          prefill.description_html !== undefined
            ? prefill.description_html
            : (currentValues?.description_html ?? "<p></p>"),
        priority: prefill.priority !== undefined ? prefill.priority : (currentValues?.priority ?? "none"),
        state_id: prefill.state_id !== undefined ? prefill.state_id : currentValues?.state_id,
        type_id: prefill.type_id !== undefined ? prefill.type_id : currentValues?.type_id,
        label_ids: prefill.label_ids !== undefined ? prefill.label_ids : (currentValues?.label_ids ?? []),
        assignee_ids: prefill.assignee_ids !== undefined ? prefill.assignee_ids : (currentValues?.assignee_ids ?? []),
      };
      reset(nextValues as TIssue);
      if (prefill.description_html !== undefined) {
        editorRef.current?.setEditorValue(prefill.description_html || "<p></p>");
      }
      issuePropertyStore.clearDraftValues();
      if (prefill.issue_property_values) {
        for (const [propertyId, value] of Object.entries(prefill.issue_property_values)) {
          issuePropertyStore.setDraftValue(propertyId, value);
        }
      }
    } catch (error) {
      setWorkItemTemplateId(null);
      setToast({
        type: "error",
        title: t("toast.error"),
        message: isTemplateStaleError(error) ? t("issue_templates.stale_error") : t("common.something_went_wrong"),
      });
    } finally {
      setIsApplyingTemplate(false);
    }
  };

  return (
    <IssueModalContext.Provider
      // oxlint-disable-next-line react/jsx-no-constructed-context-values
      value={{
        allowedProjectIds: allowedProjectIds ?? projectIdsWithCreatePermissions,
        workItemTemplateId,
        setWorkItemTemplateId,
        isApplyingTemplate,
        setIsApplyingTemplate,
        selectedParentIssue,
        setSelectedParentIssue,
        issuePropertyValues: {},
        setIssuePropertyValues: () => {},
        issuePropertyValueErrors,
        setIssuePropertyValueErrors,
        // default work item type of the project (B-4: the create modal preselects it)
        getIssueTypeIdOnProjectChange: (projectId) => getDefaultType(projectId)?.id ?? null,
        getActiveAdditionalPropertiesLength: () => 0,
        handlePropertyValuesValidation: () => true,
        // Step02 段 2：自定义属性值落库——create/update 成功后把弹窗暂存的
        // draftValues 批量 upsert（空值清空），随后清空暂存区
        handleCreateUpdatePropertyValues: async ({ issueId, projectId, workspaceSlug }) => {
          setIssuePropertyValueErrors({});
          const draftValues = issuePropertyStore.draftValues;
          if (!draftValues || Object.keys(draftValues).length === 0 || !issueId || !projectId || !workspaceSlug) {
            return;
          }
          await issuePropertyStore.saveIssuePropertyValues(workspaceSlug, projectId, issueId, draftValues);
          issuePropertyStore.clearDraftValues();
        },
        handleProjectEntitiesFetch: () => Promise.resolve(),
        handleTemplateChange,
        handleConvert: () => Promise.resolve(),
        handleCreateSubWorkItem: () => Promise.resolve(),
      }}
    >
      {children}
    </IssueModalContext.Provider>
  );
});
