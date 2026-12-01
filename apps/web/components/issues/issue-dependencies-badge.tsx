/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import { useParams } from "react-router";
import { Popover, PopoverContent, PopoverTrigger } from "@makeplane/propel/components/popover";
import { Tooltip } from "@makeplane/propel/components/tooltip";
import { BlockingOutline, CloseCircleOutline } from "@makeplane/propel/icons";
import { ControlLink } from "@plane/blocks/layout";
import { useTranslation } from "@plane/i18n";
import { EIssueServiceType, type TIssue } from "@plane/types";
import { cn, generateWorkItemLink } from "@plane/utils";
// hooks
import { useIssueDetail } from "@/hooks/store/use-issue-detail";
import { useIssues } from "@/hooks/store/use-issues";
import { useProject } from "@/hooks/store/use-project";
import { usePlatformOS } from "@/hooks/use-platform-os";

type TIssueDependenciesBadgeProps = {
  issue: TIssue;
  isEpic?: boolean;
  className?: string;
};

type TRelatedItemRowProps = {
  issueId: string;
  workspaceSlug: string | undefined;
  fallbackProjectId: string | null | undefined;
};

const RelatedDependencyRow = observer(function RelatedDependencyRow(props: TRelatedItemRowProps) {
  const { issueId, workspaceSlug, fallbackProjectId } = props;
  const { issueMap } = useIssues();
  const { getProjectIdentifierById } = useProject();

  const related = issueMap[issueId];
  const projectId = related?.project_id ?? fallbackProjectId ?? undefined;
  const projectIdentifier = getProjectIdentifierById(projectId);
  const href = generateWorkItemLink({
    workspaceSlug,
    projectId,
    issueId,
    projectIdentifier,
    sequenceId: related?.sequence_id,
  });

  const code = projectIdentifier && related?.sequence_id ? `${projectIdentifier}-${related.sequence_id}` : undefined;

  return (
    <ControlLink
      href={href}
      onClick={(e) => e.stopPropagation()}
      className="flex items-center gap-2 rounded-xs px-2 py-1.5 text-body-xs-regular text-primary hover:bg-layer-transparent-hover"
    >
      {code && <span className="flex-shrink-0 text-caption-sm-medium text-tertiary">{code}</span>}
      <span className="truncate">{related?.name ?? issueId}</span>
    </ControlLink>
  );
});

/**
 * 列表/看板/表格的「依赖」计数徽标与关联项弹层：
 * 显示 blocked_by / blocking 数量，点击弹层列出具体工作项并支持跳转。
 */
export const IssueDependenciesBadge = observer(function IssueDependenciesBadge(props: TIssueDependenciesBadgeProps) {
  const { issue, isEpic = false, className } = props;
  const { t } = useTranslation();
  const { workspaceSlug: routerWorkspaceSlug } = useParams();
  const workspaceSlug = routerWorkspaceSlug?.toString();
  const { isMobile } = usePlatformOS();
  const {
    relation: { getRelationByIssueIdRelationType },
  } = useIssueDetail(isEpic ? EIssueServiceType.EPICS : EIssueServiceType.ISSUES);

  const blockedByIds = getRelationByIssueIdRelationType(issue.id, "blocked_by") ?? [];
  const blockingIds = getRelationByIssueIdRelationType(issue.id, "blocking") ?? [];
  const totalCount = blockedByIds.length + blockingIds.length;

  const summaryLabel =
    totalCount === 0
      ? t("issue.dependencies_column.no_links")
      : [
          blockedByIds.length > 0
            ? t("issue.dependencies_column.blocked_by_count", { count: blockedByIds.length })
            : null,
          blockingIds.length > 0 ? t("issue.dependencies_column.blocking_count", { count: blockingIds.length }) : null,
        ]
          .filter(Boolean)
          .join(" · ");

  return (
    <Popover>
      <Tooltip label={summaryLabel} disabled={isMobile}>
        <PopoverTrigger
          render={
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                e.preventDefault();
              }}
              onFocus={(e) => e.stopPropagation()}
              className={cn(
                "inline-flex h-5 items-center gap-1 rounded-sm border px-1.5 text-caption-sm-medium transition-colors",
                {
                  "border-danger-subtle bg-danger-subtle/60 text-danger-primary": blockedByIds.length > 0,
                  "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400":
                    blockedByIds.length === 0 && blockingIds.length > 0,
                  "border-subtle bg-layer-1 text-tertiary hover:text-secondary": totalCount === 0,
                },
                className
              )}
              aria-label={t("issue.display.properties.dependencies")}
            >
              <BlockingOutline className="size-3 flex-shrink-0" />
              {totalCount === 0 ? (
                <span>0</span>
              ) : (
                <span className="flex items-center gap-1 whitespace-nowrap">
                  {blockedByIds.length > 0 && (
                    <span>{t("issue.dependencies_column.blocked_by_count", { count: blockedByIds.length })}</span>
                  )}
                  {blockedByIds.length > 0 && blockingIds.length > 0 && <span className="opacity-50">/</span>}
                  {blockingIds.length > 0 && (
                    <span>{t("issue.dependencies_column.blocking_count", { count: blockingIds.length })}</span>
                  )}
                </span>
              )}
            </button>
          }
        />
      </Tooltip>

      <PopoverContent side="bottom" align="start" sideOffset={6} onClick={(e) => e.stopPropagation()}>
        <div className="flex max-h-64 w-72 flex-col gap-2 overflow-y-auto p-2">
          {totalCount === 0 ? (
            <div className="px-2 py-2 text-body-xs-regular text-tertiary">{t("issue.dependencies_column.empty")}</div>
          ) : (
            <>
              {blockedByIds.length > 0 && (
                <div className="flex flex-col gap-0.5">
                  <div className="flex items-center gap-1.5 px-2 py-1 text-caption-sm-medium text-danger-primary">
                    <BlockingOutline className="size-3.5" />
                    <span>
                      {t("issue.relation.blocked_by")} ({blockedByIds.length})
                    </span>
                  </div>
                  {blockedByIds.map((relId) => (
                    <RelatedDependencyRow
                      key={`blocked_by-${relId}`}
                      issueId={relId}
                      workspaceSlug={workspaceSlug}
                      fallbackProjectId={issue.project_id}
                    />
                  ))}
                </div>
              )}

              {blockingIds.length > 0 && (
                <div className="flex flex-col gap-0.5">
                  <div className="text-amber-600 dark:text-amber-400 flex items-center gap-1.5 px-2 py-1 text-caption-sm-medium">
                    <CloseCircleOutline className="size-3.5" />
                    <span>
                      {t("issue.relation.blocking")} ({blockingIds.length})
                    </span>
                  </div>
                  {blockingIds.map((relId) => (
                    <RelatedDependencyRow
                      key={`blocking-${relId}`}
                      issueId={relId}
                      workspaceSlug={workspaceSlug}
                      fallbackProjectId={issue.project_id}
                    />
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
});
