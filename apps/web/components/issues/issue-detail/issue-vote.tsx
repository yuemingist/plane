/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import useSWR from "swr";
import { ThumbsDownFilled, ThumbsDownOutline, ThumbsUpFilled, ThumbsUpOutline } from "@makeplane/propel/icons";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import { isVoteForbiddenError, issueVotePath, issueVoteService } from "@/services/issue/issue-vote.service";
import type { TIssueVoteSummary, TVoteValue } from "@/services/issue/issue-vote.service";

type Props = {
  workspaceSlug: string;
  projectId: string;
  issueId: string;
  disabled?: boolean;
};

const EMPTY_VOTES: TIssueVoteSummary = { upvotes: 0, downvotes: 0, my_vote: null };

export function IssueVote({ workspaceSlug, projectId, issueId, disabled = false }: Props) {
  const path = issueVotePath(workspaceSlug, projectId, issueId);
  return <IssueVoteControls key={path} path={path} disabled={disabled} />;
}

function IssueVoteControls({ path, disabled }: { path: string; disabled: boolean }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [forbidden, setForbidden] = useState(false);

  const { data, isLoading, mutate } = useSWR(path, async (url) => {
    try {
      return await issueVoteService.load(url);
    } catch (error) {
      if (isVoteForbiddenError(error)) {
        setForbidden(true);
        return EMPTY_VOTES;
      }
      throw error;
    }
  });

  const summary = data ?? EMPTY_VOTES;
  const isDisabled = disabled || busy || forbidden || isLoading;

  const toggleVote = async (value: TVoteValue) => {
    if (isDisabled) return;
    setBusy(true);
    try {
      const next =
        summary.my_vote === value
          ? await issueVoteService.clear(path, summary)
          : await issueVoteService.cast(path, value);
      await mutate(next, { revalidate: false });
    } catch (error) {
      if (isVoteForbiddenError(error)) {
        setForbidden(true);
        setToast({
          type: "error",
          title: t("error"),
          message: t("issue.votes.forbidden"),
        });
      } else {
        setToast({
          type: "error",
          title: t("error"),
          message: t("issue.votes.error"),
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const upvoteActive = summary.my_vote === 1;
  const downvoteActive = summary.my_vote === -1;

  return (
    <div className="flex items-center gap-1.5" role="group" aria-label={t("issue.votes.upvote")}>
      <button
        type="button"
        aria-label={t("issue.votes.upvote")}
        aria-pressed={upvoteActive}
        disabled={isDisabled}
        onClick={() => void toggleVote(1)}
        className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-body-xs-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
          upvoteActive
            ? "border-accent-strong bg-accent-primary/10 text-accent-primary"
            : "border-subtle bg-surface-1 text-secondary hover:bg-layer-1"
        }`}
      >
        {upvoteActive ? (
          <ThumbsUpFilled className="size-3.5 shrink-0" />
        ) : (
          <ThumbsUpOutline className="size-3.5 shrink-0" />
        )}
        <span>{summary.upvotes}</span>
      </button>
      <button
        type="button"
        aria-label={t("issue.votes.downvote")}
        aria-pressed={downvoteActive}
        disabled={isDisabled}
        onClick={() => void toggleVote(-1)}
        className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-body-xs-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
          downvoteActive
            ? "border-danger-strong bg-danger-subtle text-danger-primary"
            : "border-subtle bg-surface-1 text-secondary hover:bg-layer-1"
        }`}
      >
        {downvoteActive ? (
          <ThumbsDownFilled className="size-3.5 shrink-0" />
        ) : (
          <ThumbsDownOutline className="size-3.5 shrink-0" />
        )}
        <span>{summary.downvotes}</span>
      </button>
    </div>
  );
}
