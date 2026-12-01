/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useContext, useMemo, useState } from "react";
import { observer } from "mobx-react";
// plane imports
import { useTranslation } from "@plane/i18n";
import type {
  IFilterOption,
  ISearchIssueResponse,
  SingleOrArray,
  TFilterConditionNodeForDisplay,
  TFilterProperty,
  TProjectIssuesSearchParams,
  TWorkItemSelectFilterFieldConfig,
} from "@plane/types";
import { cn, getFilterValueLength, toFilterArray } from "@plane/utils";
// components
import { ExistingIssuesListModal } from "@/components/core/modals/existing-issues-list-modal";
// services
import { ProjectService } from "@/services/project";
// store
import { StoreContext } from "@/lib/store-context";
// local imports
import { SelectedOptionsDisplay } from "./select/selected-options-display";

const projectService = new ProjectService();

type TWorkItemSelectFilterValueInputProps<P extends TFilterProperty> = {
  config: TWorkItemSelectFilterFieldConfig<string>;
  condition: TFilterConditionNodeForDisplay<P, string>;
  isDisabled?: boolean;
  onChange: (values: SingleOrArray<string>) => void;
};

export const WorkItemSelectFilterValueInput = observer(function WorkItemSelectFilterValueInput<
  P extends TFilterProperty,
>(props: TWorkItemSelectFilterValueInputProps<P>) {
  const { config, condition, isDisabled = false, onChange } = props;
  const { t } = useTranslation();

  // Safely read StoreContext so isolated component/filter tests work without StoreProvider.
  const storeContext = useContext(StoreContext);
  const selectedValues = useMemo(() => toFilterArray(condition.value).map(String), [condition.value]);
  const [isModalOpen, setIsModalOpen] = useState(() => !isDisabled && getFilterValueLength(condition.value) === 0);
  const [selectedCache, setSelectedCache] = useState<Record<string, ISearchIssueResponse>>({});

  const options = useMemo<IFilterOption<string>[]>(
    () =>
      selectedValues.map((issueId) => {
        const cached = selectedCache[issueId];
        const storeIssue = storeContext?.issue?.issueDetail?.issue?.getIssueById(issueId);
        const projectId = cached?.project_id ?? storeIssue?.project_id;
        const projectIdentifier =
          cached?.project__identifier ??
          (projectId ? storeContext?.projectRoot?.project?.getProjectById(projectId)?.identifier : undefined);
        const sequenceId = cached?.sequence_id ?? storeIssue?.sequence_id;
        const issueName = cached?.name ?? storeIssue?.name;

        const keyPrefix = projectIdentifier && sequenceId ? `${projectIdentifier}-${sequenceId}` : undefined;
        const label = keyPrefix && issueName ? `${keyPrefix} ${issueName}` : (issueName ?? keyPrefix ?? issueId);

        return {
          id: issueId,
          label,
          value: issueId,
        };
      }),
    [selectedValues, selectedCache, storeContext]
  );

  const searchCallback = useMemo(() => {
    if (config.projectId || !config.workspaceSlug || !config.projectIds?.length) return undefined;
    const fallbackProjectId = config.projectIds[0];
    const workspaceSlug = config.workspaceSlug;
    return (params: TProjectIssuesSearchParams) =>
      projectService.projectIssuesSearch(workspaceSlug, fallbackProjectId, {
        ...params,
        workspace_search: true,
      });
  }, [config.projectId, config.projectIds, config.workspaceSlug]);

  const handleIssuesSubmit = async (issues: ISearchIssueResponse[]) => {
    setSelectedCache((prev) => {
      const next = { ...prev };
      for (const issue of issues) {
        next[issue.id] = issue;
      }
      return next;
    });
    onChange(issues.map((issue) => issue.id));
  };

  return (
    <>
      <ExistingIssuesListModal
        workspaceSlug={config.workspaceSlug}
        projectId={config.projectId}
        isOpen={isModalOpen}
        handleClose={() => setIsModalOpen(false)}
        searchParams={{}}
        handleOnSubmit={handleIssuesSubmit}
        workspaceLevelToggle={config.workspaceLevelToggle ?? true}
        selectedWorkItemIds={selectedValues}
        workItemSearchServiceCallback={searchCallback}
      />
      <button
        type="button"
        disabled={isDisabled}
        onClick={() => setIsModalOpen(true)}
        data-testid={`work-item-filter-trigger-${condition.property}`}
        aria-label={t("rich_filters.work_item_select.placeholder")}
        className={cn(
          "flex h-7 max-w-none items-center rounded-none border border-subtle bg-surface-1 px-2 text-body-xs-regular text-primary transition-colors outline-none hover:bg-layer-1 focus-visible:border-accent-strong",
          isDisabled && "cursor-not-allowed opacity-60"
        )}
      >
        <SelectedOptionsDisplay<string>
          selectedValue={condition.value}
          options={options}
          emptyValue={t("rich_filters.work_item_select.placeholder")}
        />
      </button>
    </>
  );
});
