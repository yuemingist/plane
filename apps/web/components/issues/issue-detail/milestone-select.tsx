/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { observer } from "mobx-react";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import { cn } from "@plane/utils";
import { useIssueDetail } from "@/hooks/store/use-issue-detail";
import { useMilestone } from "@/hooks/store/use-milestone";

export type TIssueMilestoneSelectProps = {
  className?: string;
  workspaceSlug: string;
  projectId: string;
  issueId: string;
  disabled?: boolean;
};

export const IssueMilestoneSelect = observer(function IssueMilestoneSelect(props: TIssueMilestoneSelectProps) {
  const { className = "", workspaceSlug, projectId, issueId, disabled = false } = props;
  const { t } = useTranslation();
  const [isUpdating, setIsUpdating] = useState(false);

  const {
    issue: { getIssueById },
  } = useIssueDetail();
  const { fetchMilestones, getProjectMilestones, assignIssueMilestone } = useMilestone();

  const issue = getIssueById(issueId);
  const milestones = getProjectMilestones(projectId);
  const currentMilestoneId = issue?.milestone_id ?? issue?.milestone ?? "";

  useEffect(() => {
    if (!workspaceSlug || !projectId || milestones !== null) return;
    void fetchMilestones(workspaceSlug, projectId).catch(() => {});
  }, [workspaceSlug, projectId, milestones, fetchMilestones]);

  const handleChange = async (nextValue: string) => {
    if (!issue || disabled || isUpdating) return;
    const nextMilestoneId = nextValue || null;
    if ((issue.milestone_id ?? issue.milestone ?? null) === nextMilestoneId) return;

    setIsUpdating(true);
    try {
      await assignIssueMilestone(workspaceSlug, projectId, issueId, nextMilestoneId);
    } catch {
      setToast({
        type: "error",
        title: t("common.error.label"),
        message: t("project_milestones.form.update_failed"),
      });
    } finally {
      setIsUpdating(false);
    }
  };

  return (
    <div className={cn("flex h-full w-full grow items-center", className)}>
      <select
        aria-label={t("milestones")}
        data-testid="issue-milestone-select"
        disabled={disabled || isUpdating}
        value={currentMilestoneId}
        onChange={(e) => void handleChange(e.target.value)}
        className={cn(
          "h-8 w-full rounded-sm border border-transparent bg-transparent px-1.5 text-body-xs-regular text-primary outline-none hover:bg-layer-1 focus:border-subtle",
          disabled && "cursor-not-allowed opacity-70"
        )}
      >
        <option value="">{t("project_milestones.no_milestone")}</option>
        {(milestones ?? []).map((milestone) => (
          <option key={milestone.id} value={milestone.id}>
            {milestone.name}
          </option>
        ))}
      </select>
    </div>
  );
});
