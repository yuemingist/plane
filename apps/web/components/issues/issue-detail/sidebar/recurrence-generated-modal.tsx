/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import useSWR from "swr";
import { Button } from "@makeplane/propel/components/button";
import {
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogHeading,
  DialogMain,
  DialogTitle,
} from "@makeplane/propel/components/dialog";
import { useTranslation } from "@plane/i18n";
import { generateWorkItemLink } from "@plane/utils";
import { useProject } from "@/hooks/store/use-project";
import { useAppRouter } from "@/hooks/use-app-router";
import { issueRecurrenceGeneratedPath, issueRecurrenceService } from "@/services/issue/issue-recurrence.service";

type Props = {
  isOpen: boolean;
  onClose: () => void;
  workspaceSlug: string;
  projectId: string;
  issueId: string;
};

export const RecurrenceGeneratedModal = observer(function RecurrenceGeneratedModal(props: Props) {
  const { isOpen, onClose, workspaceSlug, projectId, issueId } = props;
  const { t } = useTranslation();
  const router = useAppRouter();
  const { getProjectIdentifierById } = useProject();
  const projectIdentifier = getProjectIdentifierById(projectId);

  const generatedPath = isOpen ? issueRecurrenceGeneratedPath(workspaceSlug, projectId, issueId) : null;
  const { data, error, isLoading } = useSWR(generatedPath, (url) => issueRecurrenceService.listGenerated(url));

  const handleOpenIssue = (targetIssueId: string, sequenceId: number) => {
    const href = generateWorkItemLink({
      workspaceSlug,
      projectId,
      issueId: targetIssueId,
      projectIdentifier,
      sequenceId,
    });
    onClose();
    router.push(href);
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="sm">
        <DialogMain>
          <DialogHeader>
            <DialogHeading>
              <DialogTitle>{t("issue.recurrence.generated_title")}</DialogTitle>
            </DialogHeading>
          </DialogHeader>
          <DialogBody render={<div className="flex max-h-80 flex-col gap-2 overflow-y-auto" />}>
            {isLoading ? (
              <p className="py-3 text-body-xs-regular text-tertiary">{t("common.loading")}</p>
            ) : error ? (
              <p className="py-3 text-body-xs-regular text-danger-primary">{t("common.something_went_wrong")}</p>
            ) : !data || data.length === 0 ? (
              <p className="py-3 text-body-xs-regular text-tertiary">{t("issue.recurrence.generated_empty")}</p>
            ) : (
              <ul className="divide-y divide-subtle">
                {data.map((item) => {
                  const code = projectIdentifier ? `${projectIdentifier}-${item.sequence_id}` : `#${item.sequence_id}`;
                  return (
                    <li key={item.issue_id} className="py-1.5">
                      <button
                        type="button"
                        onClick={() => handleOpenIssue(item.issue_id, item.sequence_id)}
                        className="flex w-full items-center justify-between gap-2 rounded-sm px-2 py-1.5 text-left hover:bg-layer-transparent-hover"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="flex-shrink-0 text-caption-sm-medium text-tertiary">{code}</span>
                          <span className="truncate text-body-xs-medium text-primary">{item.name}</span>
                        </div>
                        <span className="flex-shrink-0 text-caption-sm-regular text-tertiary">
                          {item.scheduled_date}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </DialogBody>
        </DialogMain>
        <DialogActions>
          <Button type="button" variant="secondary" size="sm" stretch="auto" onClick={onClose} label={t("close")} />
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
});
