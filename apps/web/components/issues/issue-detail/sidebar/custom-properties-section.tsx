/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { observer } from "mobx-react";
import useSWR from "swr";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import { cn } from "@plane/utils";
// components
import { IssuePropertyControl } from "@/components/issues/issue-property-controls";
import {
  buildPropertyErrorMap,
  formatRequiredPropertiesAlert,
  isPropertyRequired,
  parseRequiredPropertiesError,
} from "@/components/issues/issue-property-errors";
import { IssueDetailSidebarGroup } from "@/components/issues/issue-detail/sidebar-group";
// hooks
import { useIssueDetail } from "@/hooks/store/use-issue-detail";
import { useIssueProperty } from "@/hooks/store/use-issue-property";
import { useIssueType } from "@/hooks/store/use-issue-type";
import { useProject } from "@/hooks/store/use-project";

type TCustomPropertiesSectionProps = {
  workspaceSlug: string;
  projectId: string;
  issueId: string;
  disabled: boolean;
};

/**
 * 详情侧栏「自定义属性」分区（57 号 D-11 / §3.4 步骤 8）：按工作项类型显示
 * 绑定且已启用的属性（双门控），逐类控件，变更即批量落库（单属性 upsert）。
 */
export const CustomPropertiesSection = observer(function CustomPropertiesSection(props: TCustomPropertiesSectionProps) {
  const { workspaceSlug, projectId, issueId, disabled } = props;
  // states
  const [localValues, setLocalValues] = useState<Record<string, unknown>>({});
  const [saveErrors, setSaveErrors] = useState<Record<string, string>>({});
  const [missingSummary, setMissingSummary] = useState<string | null>(null);
  const [rollbackVersions, setRollbackVersions] = useState<Record<string, number>>({});
  // refs
  const saveSeqRef = useRef<Record<string, number>>({});
  const activeIssueIdRef = useRef(issueId);
  // hooks
  const { t } = useTranslation();
  const {
    issue: { getIssueById },
  } = useIssueDetail();
  const { getTypeById } = useIssueType();
  const { getProjectById } = useProject();
  const {
    fetchTypeProperties,
    getActiveBoundPropertiesByTypeId,
    fetchIssuePropertyValues,
    getValuesByIssueId,
    saveIssuePropertyValues,
  } = useIssueProperty();
  // derived values
  const issue = getIssueById(issueId);
  const issueType = getTypeById(issue?.type_id);
  const projectDetails = getProjectById(projectId);
  const isIssueTypeEnabled = projectDetails?.is_issue_type_enabled === true;
  const boundProperties = issueType ? getActiveBoundPropertiesByTypeId(issueType.id) : [];
  const storedValues = getValuesByIssueId(issueId);

  // fetch bindings for the issue's type and stored values (idempotent via store maps)
  useSWR(
    issueType ? `TYPE_PROPERTIES_${workspaceSlug}_${projectId}_${issueType.id}` : null,
    async () => {
      if (workspaceSlug && projectId && issueType) {
        await fetchTypeProperties(workspaceSlug, projectId, issueType.id);
      }
    },
    { revalidateIfStale: false, revalidateOnFocus: false }
  );
  const { isLoading: isValuesLoading, error: valuesLoadError } = useSWR(
    isIssueTypeEnabled && issueId ? `ISSUE_PROPERTY_VALUES_${workspaceSlug}_${projectId}_${issueId}` : null,
    async () => {
      if (workspaceSlug && projectId && issueId && isIssueTypeEnabled) {
        return await fetchIssuePropertyValues(workspaceSlug, projectId, issueId);
      }
      return undefined;
    },
    { revalidateIfStale: false, revalidateOnFocus: false }
  );

  // 值加载完成前禁止写入，避免绑定已缓存而值请求仍在途时空草稿误覆盖服务端旧值
  const isValuesReady = storedValues !== undefined && !isValuesLoading && !valuesLoadError;

  // 切换工作项时重置本地乐观编辑态、错误提示与序号
  useEffect(() => {
    activeIssueIdRef.current = issueId;
    saveSeqRef.current = {};
    setLocalValues({});
    setSaveErrors({});
    setMissingSummary(null);
    setRollbackVersions({});
  }, [issueId]);

  const valueOf = useMemo(
    () => (propertyId: string) => {
      if (propertyId in localValues) return localValues[propertyId];
      const row = (storedValues ?? []).find((candidate) => candidate.property.id === propertyId);
      return row?.value ?? null;
    },
    [localValues, storedValues]
  );

  if (!isIssueTypeEnabled || boundProperties.length === 0) return null;

  const handleSave = async (propertyId: string, nextValue: unknown) => {
    if (disabled || !isValuesReady) return;

    const targetIssueId = issueId;
    const seq = (saveSeqRef.current[propertyId] ?? 0) + 1;
    saveSeqRef.current[propertyId] = seq;

    setLocalValues((previous) => ({ ...previous, [propertyId]: nextValue }));
    setSaveErrors((previous) => {
      if (!(propertyId in previous)) return previous;
      const next = { ...previous };
      delete next[propertyId];
      return next;
    });

    try {
      await saveIssuePropertyValues(workspaceSlug, projectId, targetIssueId, { [propertyId]: nextValue });
      if (activeIssueIdRef.current !== targetIssueId || saveSeqRef.current[propertyId] !== seq) return;
      setMissingSummary(null);
      setLocalValues((previous) => {
        if (!(propertyId in previous)) return previous;
        const next = { ...previous };
        delete next[propertyId];
        return next;
      });
    } catch (errorData) {
      if (activeIssueIdRef.current !== targetIssueId || saveSeqRef.current[propertyId] !== seq) return;
      const requiredError = parseRequiredPropertiesError(errorData);
      const errorResponse = errorData as { error?: string };
      const fallbackMessage = errorResponse?.error ?? t("common.something_went_wrong");
      setLocalValues((previous) => {
        if (!(propertyId in previous)) return previous;
        const next = { ...previous };
        delete next[propertyId];
        return next;
      });
      setRollbackVersions((previous) => ({
        ...previous,
        [propertyId]: (previous[propertyId] ?? 0) + 1,
      }));
      if (requiredError) {
        const affectedIds = requiredError.propertyIds.length > 0 ? requiredError.propertyIds : [propertyId];
        const summary = formatRequiredPropertiesAlert(
          affectedIds,
          boundProperties,
          requiredError.propertyNames,
          t("common.errors.required_properties_missing")
        );
        setSaveErrors((previous) => ({
          ...previous,
          ...buildPropertyErrorMap(affectedIds, requiredError.message),
        }));
        setMissingSummary(summary);
        setToast({ type: "error", title: t("error"), message: summary });
      } else {
        setMissingSummary(null);
        setSaveErrors((previous) => ({ ...previous, [propertyId]: fallbackMessage }));
        setToast({ type: "error", title: t("error"), message: fallbackMessage });
      }
    }
  };

  return (
    <IssueDetailSidebarGroup label={t("work_item_types.settings.linked_properties.title")}>
      <div className="flex w-full flex-col gap-3 pr-1">
        {valuesLoadError && storedValues === undefined && (
          <span role="alert" className="text-caption-sm-regular text-danger-primary">
            {t("common.something_went_wrong")}
          </span>
        )}
        {missingSummary && (
          <div
            role="alert"
            data-testid="required-properties-alert"
            className="border-danger-primary rounded-md border bg-danger-subtle px-2.5 py-2 text-caption-sm-medium text-danger-primary"
          >
            {missingSummary}
          </div>
        )}
        {boundProperties.map((property) => {
          const currentValue = valueOf(property.id);
          const fieldError = saveErrors[property.id];
          return (
            <div
              key={property.id}
              data-property-id={property.id}
              data-invalid={fieldError ? "true" : undefined}
              className={cn(
                "flex min-w-0 flex-col gap-1",
                fieldError && "border-danger-primary ring-danger-primary/30 rounded-md border p-1.5 ring-1"
              )}
            >
              <span className="text-caption-md-medium text-tertiary">
                {property.name}
                {isPropertyRequired(property) && (
                  <span className="text-danger-primary" aria-label={t("required")}>
                    {" "}
                    *
                  </span>
                )}
              </span>
              <IssuePropertyControl
                property={property}
                value={currentValue}
                projectId={projectId}
                workspaceSlug={workspaceSlug}
                disabled={disabled || !isValuesReady}
                resetKey={rollbackVersions[property.id] ?? 0}
                onChange={(value) => {
                  void handleSave(property.id, value);
                }}
              />
              {fieldError && (
                <span role="alert" className="text-caption-sm-regular text-danger-primary">
                  {fieldError}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </IssueDetailSidebarGroup>
  );
});
