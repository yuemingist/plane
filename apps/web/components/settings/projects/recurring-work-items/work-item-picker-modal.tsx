/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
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
import { SearchOutline } from "@makeplane/propel/icons";
import { useTranslation } from "@plane/i18n";
import type { ISearchIssueResponse } from "@plane/types";
import useDebounce from "@/hooks/use-debounce";
import { ProjectService } from "@/services/project";

type Props = {
  isOpen: boolean;
  onClose: () => void;
  workspaceSlug: string;
  projectId: string;
  isSelecting?: boolean;
  onSelect: (issue: ISearchIssueResponse) => Promise<void> | void;
};

const projectService = new ProjectService();

export function RecurringWorkItemPickerModal({
  isOpen,
  onClose,
  workspaceSlug,
  projectId,
  isSelecting = false,
  onSelect,
}: Props) {
  const { t } = useTranslation();
  const [searchTerm, setSearchTerm] = useState("");
  const [issues, setIssues] = useState<ISearchIssueResponse[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [searchError, setSearchError] = useState(false);
  const debouncedSearchTerm = useDebounce(searchTerm, 300);

  useEffect(() => {
    if (!isOpen) {
      setSearchTerm("");
      setSearchError(false);
      return;
    }

    let cancelled = false;
    setIsLoading(true);
    setSearchError(false);

    const searchIssues = async () => {
      try {
        const res = await projectService.projectIssuesSearch(workspaceSlug, projectId, {
          search: debouncedSearchTerm,
          workspace_search: false,
        });
        if (!cancelled) {
          setIssues(Array.isArray(res) ? res : []);
        }
      } catch {
        if (!cancelled) {
          setIssues([]);
          setSearchError(true);
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    };

    void searchIssues();

    return () => {
      cancelled = true;
    };
  }, [debouncedSearchTerm, isOpen, projectId, workspaceSlug]);

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open && !isSelecting) onClose();
      }}
    >
      <DialogContent size="sm">
        <DialogMain>
          <DialogHeader>
            <DialogHeading>
              <DialogTitle>{t("project_settings.recurring_work_items.picker_title")}</DialogTitle>
            </DialogHeading>
          </DialogHeader>
          <DialogBody render={<div className="flex flex-col gap-3" />}>
            <label className="relative flex items-center">
              <SearchOutline
                aria-hidden="true"
                className="pointer-events-none absolute left-2.5 size-4 text-icon-secondary"
              />
              <input
                type="search"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder={t("project_settings.recurring_work_items.search_placeholder")}
                aria-label={t("project_settings.recurring_work_items.search_placeholder")}
                className="h-9 w-full rounded-md border border-subtle bg-surface-1 pr-3 pl-8 text-body-sm-regular text-primary outline-none focus:border-accent-strong"
              />
            </label>

            <div className="max-h-72 overflow-y-auto rounded-md border border-subtle">
              {isLoading ? (
                <p role="status" className="p-4 text-center text-body-xs-regular text-tertiary">
                  {t("common.loading")}
                </p>
              ) : searchError ? (
                <p role="alert" className="p-4 text-center text-body-xs-regular text-danger-primary">
                  {t("common.something_went_wrong")}
                </p>
              ) : issues.length === 0 ? (
                <p className="p-4 text-center text-body-xs-regular text-tertiary">
                  {t("project_settings.recurring_work_items.search_empty")}
                </p>
              ) : (
                <ul className="divide-y divide-subtle">
                  {issues.map((issue) => {
                    const code = issue.project__identifier
                      ? `${issue.project__identifier}-${issue.sequence_id}`
                      : `#${issue.sequence_id}`;
                    return (
                      <li key={issue.id}>
                        <button
                          type="button"
                          disabled={isSelecting}
                          onClick={() => void onSelect(issue)}
                          className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors hover:bg-layer-1-hover disabled:opacity-60"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            {issue.state__color && (
                              <span
                                className="size-2 shrink-0 rounded-full"
                                style={{ backgroundColor: issue.state__color }}
                              />
                            )}
                            <span className="shrink-0 text-caption-sm-medium text-tertiary">{code}</span>
                            <span className="truncate text-body-sm-medium text-primary">{issue.name}</span>
                          </div>
                          {issue.state__name && (
                            <span className="shrink-0 text-caption-sm-regular text-tertiary">{issue.state__name}</span>
                          )}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </DialogBody>
        </DialogMain>
        <DialogActions>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            stretch="auto"
            disabled={isSelecting}
            onClick={onClose}
            label={t("common.cancel")}
          />
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
}
