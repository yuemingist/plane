/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useContext, useEffect } from "react";
import { observer } from "mobx-react";
import { useTranslation } from "@plane/i18n";
// components
import { IssuePropertyControl } from "@/components/issues/issue-property-controls";
import { IssueModalContext } from "@/components/issues/issue-modal/context";
import { formatRequiredPropertiesAlert, isPropertyRequired } from "@/components/issues/issue-property-errors";
// hooks
import { useIssueProperty } from "@/hooks/store/use-issue-property";
import { useIssueType } from "@/hooks/store/use-issue-type";
import { useProject } from "@/hooks/store/use-project";

type TCustomPropertyFieldsProps = {
  workspaceSlug: string;
  projectId: string | null;
  typeId: string | null | undefined;
  disabled?: boolean;
};

/**
 * 新建/更新弹窗的自定义属性字段区（57 号 §3.4 步骤 7/12）：按所选类型渲染
 * 绑定且已启用的属性；值暂存到 issue-property store 的 draftValues，
 * 由 modal provider 的 handleCreateUpdatePropertyValues 在工作项创建/更新成功后落库。
 */
export const CustomPropertyFields = observer(function CustomPropertyFields(props: TCustomPropertyFieldsProps) {
  const { workspaceSlug, projectId, typeId, disabled = false } = props;
  // store hooks
  const { t } = useTranslation();
  // Read via useContext so tests rendering CustomPropertyFields without IssueModalProvider stay safe.
  const modalContext = useContext(IssueModalContext);
  const propertyErrors = modalContext?.issuePropertyValueErrors;
  const setPropertyErrors = modalContext?.setIssuePropertyValueErrors;
  const {
    draftValues,
    getActiveBoundPropertiesByTypeId,
    fetchTypeProperties,
    areTypeBindingsFetched,
    setDraftValue,
    clearDraftValues,
  } = useIssueProperty();
  const { getTypeById } = useIssueType();
  const { getProjectById } = useProject();
  // derived values
  const projectDetails = projectId ? getProjectById(projectId) : undefined;
  const isIssueTypeEnabled = projectDetails?.is_issue_type_enabled === true;
  const issueType = getTypeById(typeId);
  const boundProperties = issueType ? getActiveBoundPropertiesByTypeId(issueType.id) : [];

  // ensure the selected type's bindings are loaded
  useEffect(() => {
    if (workspaceSlug && projectId && issueType && !areTypeBindingsFetched(issueType.id)) {
      void fetchTypeProperties(workspaceSlug, projectId, issueType.id);
    }
  }, [workspaceSlug, projectId, issueType, areTypeBindingsFetched, fetchTypeProperties]);

  // 弹窗卸载时清理未提交的暂存值，避免下次打开串入残留草稿
  useEffect(
    () => () => {
      clearDraftValues();
    },
    [clearDraftValues]
  );

  if (!isIssueTypeEnabled || !issueType || boundProperties.length === 0) return null;

  const missingPropertyIds = Object.keys(propertyErrors ?? {}).filter((id) => Boolean(propertyErrors?.[id]));
  const missingAlertMessage =
    missingPropertyIds.length > 0
      ? formatRequiredPropertiesAlert(
          missingPropertyIds,
          boundProperties,
          [],
          t("common.errors.required_properties_missing")
        )
      : null;

  const handlePropertyValueChange = (propertyId: string, value: unknown) => {
    setDraftValue(propertyId, value);
    if (setPropertyErrors && propertyErrors?.[propertyId]) {
      setPropertyErrors((prev) => {
        if (!prev[propertyId]) return prev;
        const next = { ...prev };
        delete next[propertyId];
        return next;
      });
    }
  };

  return (
    <div className="flex w-full flex-col gap-3 border-t border-subtle pt-3">
      <span className="text-caption-md-medium text-tertiary">
        {t("work_item_types.settings.linked_properties.title")}
      </span>
      {missingAlertMessage && (
        <div
          role="alert"
          data-testid="required-properties-alert"
          className="text-caption-sm rounded-md border border-danger-subtle bg-danger-subtle/20 px-2.5 py-2 text-danger-primary"
        >
          {missingAlertMessage}
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        {boundProperties.map((property) => {
          const propertyError = propertyErrors?.[property.id];
          const errorMessage = typeof propertyError === "string" ? propertyError : null;
          return (
            <div key={property.id} data-testid={`custom-property-field-${property.id}`} className="flex flex-col gap-1">
              <span className="text-caption-md-medium text-tertiary">
                {property.name}
                {isPropertyRequired(property) && (
                  <span className="text-danger-primary" aria-hidden="true">
                    {" "}
                    *
                  </span>
                )}
              </span>
              <div
                data-invalid={errorMessage ? "true" : undefined}
                className={errorMessage ? "border-danger-primary ring-danger-primary rounded-md border ring-1" : ""}
              >
                <IssuePropertyControl
                  property={property}
                  value={draftValues?.[property.id] ?? null}
                  projectId={projectId ?? ""}
                  workspaceSlug={workspaceSlug}
                  disabled={disabled}
                  onChange={(value) => handlePropertyValueChange(property.id, value)}
                />
              </div>
              {errorMessage && (
                <span role="alert" className="text-caption-sm text-danger-primary">
                  {errorMessage}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
});
