/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { FormEvent } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { observer } from "mobx-react";
import useSWR from "swr";
import { DeleteOutline, EditOutline, TickOutline } from "@makeplane/propel/icons";
import { Avatar } from "@makeplane/propel/components/avatar";
import { Badge } from "@makeplane/propel/components/badge";
import { Button } from "@makeplane/propel/components/button";
import { Icon } from "@makeplane/propel/components/icon";
import { IconButton } from "@makeplane/propel/components/icon-button";
import { Tooltip } from "@makeplane/propel/components/tooltip";
import type { EditorRefApi, TInlineCommentCaptureResult, TInlineCommentHighlightItem } from "@plane/editor";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TPageComment, TPageCommentState, TPageCommentThread, TWikiCursorPage } from "@plane/types";
import { getFileURL, renderFormattedDate } from "@plane/utils";
import { useUserProfile } from "@/hooks/store/user";
import {
  getCommentShortcutCopy,
  isComposingKeyboardEvent,
  shouldSubmitCommentOnKeyDown,
} from "@/lib/preferences/comment-shortcuts";
import { PageSelectionNotReady, prepareCommittedPageSelection } from "@/services/wiki/committed-page-selection";
import { extractWikiApiError, workspaceWikiService } from "@/services/wiki/workspace-wiki.service";
import type { TPageInstance } from "@/store/pages/base-page";

export type TPageCommentsExtensionData = {
  workspaceSlug: string;
  editorRef: React.RefObject<EditorRefApi | null>;
  canComment: boolean;
  isRevoked: boolean;
  pendingInlineCapture: TInlineCommentCaptureResult | null;
  onClearPendingInlineCapture: () => void;
  activeThreadId: string | null;
  onSelectThreadId: (threadId: string | null) => void;
};

type ThreadCardProps = {
  workspaceSlug: string;
  pageId: string;
  thread: TPageCommentThread;
  isActive: boolean;
  isArchived: boolean;
  editorRef: React.RefObject<EditorRefApi | null>;
  onSelect: () => void;
  onMutateThreads: () => Promise<unknown>;
};

const ThreadCard = observer(function ThreadCard(props: ThreadCardProps) {
  const { workspaceSlug, pageId, thread, isActive, isArchived, editorRef, onSelect, onMutateThreads } = props;
  const { t } = useTranslation();
  const { data: userProfile } = useUserProfile();
  const submitOnEnter = Boolean(userProfile?.submit_on_enter);
  const { submitTooltip, activeShortcut, ariaKeyShortcuts } = getCommentShortcutCopy(submitOnEnter, t);

  const [expanded, setExpanded] = useState(isActive);
  const [replyBody, setReplyBody] = useState("");
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editingBody, setEditingBody] = useState("");
  const [busy, setBusy] = useState(false);
  const editComposingRef = useRef(false);
  const replyComposingRef = useRef(false);

  useEffect(() => {
    if (isActive) setExpanded(true);
  }, [isActive]);

  const { data: commentsPage, mutate: mutateComments } = useSWR<TWikiCursorPage<TPageComment>>(
    expanded ? ["PAGE_THREAD_COMMENTS", workspaceSlug, pageId, thread.id] : null,
    () => workspaceWikiService.listThreadComments(workspaceSlug, pageId, thread.id)
  );

  const comments = commentsPage?.results ?? (thread.preview_comment ? [thread.preview_comment] : []);

  const handleToggleState = async () => {
    if (busy || isArchived) return;
    const nextState: TPageCommentState = thread.state === "open" ? "resolved" : "open";
    setBusy(true);
    try {
      await workspaceWikiService.updateCommentThreadState(workspaceSlug, pageId, thread.id, {
        state: nextState,
        if_state_revision: thread.state_revision,
      });
      await onMutateThreads();
    } catch (error) {
      const parsed = extractWikiApiError(error);
      await onMutateThreads();
      setToast({
        type: "error",
        title: t("common.error.label"),
        message:
          parsed.status === 409
            ? t("wiki_comments.state_conflict")
            : parsed.message || t("common.something_went_wrong"),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteThread = async () => {
    if (busy || isArchived) return;
    setBusy(true);
    try {
      await workspaceWikiService.deleteCommentThread(workspaceSlug, pageId, thread.id);
      await onMutateThreads();
    } catch (error) {
      setToast({
        type: "error",
        title: t("common.error.label"),
        message: extractWikiApiError(error).message || t("common.something_went_wrong"),
      });
    } finally {
      setBusy(false);
    }
  };

  const submitReply = async () => {
    const trimmed = replyBody.trim();
    if (!trimmed || busy || isArchived || thread.state !== "open") return;
    setBusy(true);
    try {
      await workspaceWikiService.createThreadComment(workspaceSlug, pageId, thread.id, trimmed);
      setReplyBody("");
      setExpanded(true);
      await Promise.all([mutateComments(), onMutateThreads()]);
    } catch (error) {
      setToast({
        type: "error",
        title: t("common.error.label"),
        message: extractWikiApiError(error).message || t("common.something_went_wrong"),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleReplySubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    await submitReply();
  };

  const handleSaveCommentEdit = async (commentId: string) => {
    const trimmed = editingBody.trim();
    if (!trimmed || busy || isArchived) return;
    setBusy(true);
    try {
      await workspaceWikiService.updateThreadComment(workspaceSlug, pageId, thread.id, commentId, trimmed);
      setEditingCommentId(null);
      setEditingBody("");
      await Promise.all([mutateComments(), onMutateThreads()]);
    } catch (error) {
      setToast({
        type: "error",
        title: t("common.error.label"),
        message: extractWikiApiError(error).message || t("common.something_went_wrong"),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteComment = async (commentId: string) => {
    if (busy || isArchived) return;
    setBusy(true);
    try {
      await workspaceWikiService.deleteThreadComment(workspaceSlug, pageId, thread.id, commentId);
      await Promise.all([mutateComments(), onMutateThreads()]);
    } catch (error) {
      setToast({
        type: "error",
        title: t("common.error.label"),
        message: extractWikiApiError(error).message || t("common.something_went_wrong"),
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className={`space-y-2.5 rounded-md border p-3 transition-colors ${
        isActive ? "border-accent-strong bg-layer-1" : "border-subtle bg-surface-1"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge
            size="sm"
            variant={thread.kind === "inline" ? "brand" : "neutral"}
            label={t(`wiki_comments.kind.${thread.kind}`)}
          />
          {thread.state === "resolved" && (
            <Badge size="sm" variant="success" label={t("wiki_comments.state.resolved")} />
          )}
          {thread.kind === "inline" && thread.anchor?.state === "orphaned" && (
            <Badge size="sm" variant="warning" label={t("wiki_comments.orphaned_badge")} />
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {!isArchived &&
            ((thread.state === "open" && thread.capabilities.can_resolve) ||
              (thread.state === "resolved" && thread.capabilities.can_reopen)) && (
              <IconButton
                type="button"
                variant="ghost"
                size="xs"
                disabled={busy}
                aria-label={t(thread.state === "open" ? "wiki_comments.resolve" : "wiki_comments.reopen")}
                icon={<Icon icon={TickOutline} />}
                onClick={() => void handleToggleState()}
              />
            )}
          {!isArchived && thread.capabilities.can_delete && (
            <IconButton
              type="button"
              variant="ghost"
              size="xs"
              disabled={busy}
              aria-label={t("wiki_comments.delete_thread")}
              icon={<Icon icon={DeleteOutline} />}
              onClick={() => void handleDeleteThread()}
            />
          )}
        </div>
      </div>

      {thread.kind === "inline" && thread.anchor && (
        <button
          type="button"
          disabled={thread.anchor.state === "orphaned"}
          onClick={() => {
            onSelect();
            if (thread.anchor && thread.anchor.state !== "orphaned") {
              editorRef.current?.scrollToInlineComment?.(thread.anchor);
            }
          }}
          className="w-full rounded border-l-2 border-accent-strong bg-layer-2 px-2 py-1 text-left text-caption-sm-regular text-secondary hover:bg-layer-2-hover disabled:cursor-default disabled:opacity-75"
        >
          “{thread.anchor.quote}”
        </button>
      )}

      <div className="space-y-2">
        {comments.map((comment) => {
          const authorName = comment.author?.name ?? t("common.deactivated_user");
          const isEditing = editingCommentId === comment.id;
          return (
            <div key={comment.id} className="space-y-1 text-body-xs-regular">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <Avatar
                    alt={authorName}
                    fallback={authorName[0]?.toUpperCase()}
                    src={getFileURL(comment.author?.avatar_url ?? "")}
                    size="2xs"
                  />
                  <span className="truncate font-medium text-primary">{authorName}</span>
                  <span className="shrink-0 text-caption-sm-regular text-tertiary">
                    {renderFormattedDate(comment.created_at)}
                  </span>
                </div>
                {!isArchived && !comment.deleted && (
                  <div className="flex shrink-0 items-center gap-0.5">
                    {comment.capabilities.can_edit && (
                      <IconButton
                        type="button"
                        variant="ghost"
                        size="xs"
                        aria-label={t("common.edit")}
                        icon={<Icon icon={EditOutline} />}
                        onClick={() => {
                          setEditingCommentId(comment.id);
                          setEditingBody(comment.body ?? "");
                        }}
                      />
                    )}
                    {comment.capabilities.can_delete && (
                      <IconButton
                        type="button"
                        variant="ghost"
                        size="xs"
                        aria-label={t("common.delete")}
                        icon={<Icon icon={DeleteOutline} />}
                        onClick={() => void handleDeleteComment(comment.id)}
                      />
                    )}
                  </div>
                )}
              </div>

              {comment.deleted || comment.body === null ? (
                <p className="text-tertiary italic">{t("wiki_comments.deleted_placeholder")}</p>
              ) : isEditing ? (
                <div className="space-y-1.5">
                  <textarea
                    value={editingBody}
                    maxLength={8000}
                    rows={2}
                    onCompositionStart={() => {
                      editComposingRef.current = true;
                    }}
                    onCompositionEnd={() => {
                      editComposingRef.current = false;
                    }}
                    onKeyDown={(event) => {
                      if (
                        shouldSubmitCommentOnKeyDown(event, {
                          submitOnEnter,
                          isComposing: editComposingRef.current,
                        })
                      ) {
                        event.preventDefault();
                        void handleSaveCommentEdit(comment.id);
                      }
                    }}
                    onChange={(event) => setEditingBody(event.target.value)}
                    className="w-full rounded border border-subtle bg-surface-1 px-2 py-1 text-body-xs-regular text-primary"
                  />
                  <div className="flex items-center gap-1">
                    <Tooltip label={submitTooltip} shortcut={activeShortcut}>
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        stretch="auto"
                        disabled={busy || !editingBody.trim()}
                        label={t("common.save")}
                        title={submitTooltip}
                        aria-keyshortcuts={ariaKeyShortcuts}
                        onClick={() => void handleSaveCommentEdit(comment.id)}
                      />
                    </Tooltip>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      stretch="auto"
                      disabled={busy}
                      label={t("common.cancel")}
                      onClick={() => {
                        setEditingCommentId(null);
                        setEditingBody("");
                      }}
                    />
                  </div>
                </div>
              ) : (
                <p className="break-words whitespace-pre-wrap text-primary">{comment.body}</p>
              )}
            </div>
          );
        })}
      </div>

      {!expanded && (thread.comment_count ?? comments.length) > comments.length && (
        <button
          type="button"
          className="text-caption-sm-medium text-accent-primary hover:underline"
          onClick={() => setExpanded(true)}
        >
          {t("wiki_comments.view_replies", { count: thread.comment_count ?? comments.length })}
        </button>
      )}

      {!isArchived && thread.state === "open" && thread.capabilities.can_reply && (
        <form onSubmit={(event) => void handleReplySubmit(event)} className="flex items-center gap-1.5 pt-1">
          <input
            type="text"
            value={replyBody}
            maxLength={8000}
            disabled={busy}
            placeholder={t("wiki_comments.reply_placeholder")}
            onCompositionStart={() => {
              replyComposingRef.current = true;
            }}
            onCompositionEnd={() => {
              replyComposingRef.current = false;
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                if (isComposingKeyboardEvent(event, replyComposingRef.current)) {
                  event.preventDefault();
                  return;
                }
                if (
                  shouldSubmitCommentOnKeyDown(event, {
                    submitOnEnter,
                    isComposing: replyComposingRef.current,
                  })
                ) {
                  event.preventDefault();
                  void submitReply();
                } else {
                  event.preventDefault();
                }
              }
            }}
            onChange={(event) => setReplyBody(event.target.value)}
            className="min-w-0 flex-1 rounded-md border border-subtle bg-surface-1 px-2 py-1 text-body-xs-regular text-primary"
          />
          <Tooltip label={submitTooltip} shortcut={activeShortcut}>
            <Button
              type="submit"
              variant="secondary"
              size="sm"
              stretch="auto"
              disabled={!replyBody.trim() || busy}
              loading={busy}
              label={t("wiki_comments.reply")}
              title={submitTooltip}
              aria-keyshortcuts={ariaKeyShortcuts}
            />
          </Tooltip>
        </form>
      )}

      {thread.state === "resolved" && (
        <p className="text-caption-sm-regular text-tertiary">{t("wiki_comments.reopen_to_reply")}</p>
      )}
    </div>
  );
});

export const PageCommentsPane = observer(function PageCommentsPane(props: {
  page: TPageInstance;
  extensionData?: TPageCommentsExtensionData;
}) {
  const { page, extensionData } = props;
  const { t } = useTranslation();
  const { data: userProfile } = useUserProfile();
  const submitOnEnter = Boolean(userProfile?.submit_on_enter);
  const { hintText, submitTooltip, activeShortcut, ariaKeyShortcuts } = getCommentShortcutCopy(submitOnEnter, t);

  const workspaceSlug = extensionData?.workspaceSlug ?? "";
  const pageId = page.id ?? "";
  const isArchived = Boolean(page.archived_at);
  const canComment = Boolean(extensionData?.canComment && !isArchived && !extensionData?.isRevoked);

  const [stateFilter, setStateFilter] = useState<TPageCommentState | "all">("open");
  const [composerBody, setComposerBody] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const activeSubmit = useRef<AbortController | null>(null);
  const composerComposingRef = useRef(false);
  useEffect(() => {
    setSubmitting(false);
    return () => {
      activeSubmit.current?.abort();
      activeSubmit.current = null;
    };
  }, [workspaceSlug, pageId, canComment]);

  const swrKey =
    workspaceSlug && pageId && !extensionData?.isRevoked
      ? ["PAGE_COMMENT_THREADS", workspaceSlug, pageId, stateFilter]
      : null;

  const {
    data: threadsPage,
    error,
    mutate,
  } = useSWR<TWikiCursorPage<TPageCommentThread>>(swrKey, () =>
    workspaceWikiService.listCommentThreads(workspaceSlug, pageId, { state: stateFilter })
  );

  const threads = useMemo(() => threadsPage?.results ?? [], [threadsPage?.results]);

  // Sync ProseMirror Decoration highlights whenever threads or activeThreadId change
  useEffect(() => {
    const editorRef = extensionData?.editorRef.current;
    if (!editorRef) return;
    if (extensionData?.isRevoked) {
      editorRef.setInlineCommentHighlights?.([]);
      editorRef.setActiveInlineCommentThread?.(null);
      return;
    }
    const items: TInlineCommentHighlightItem[] = threads
      .filter(
        (item): item is TPageCommentThread & { anchor: NonNullable<TPageCommentThread["anchor"]> } =>
          item.kind === "inline" && Boolean(item.anchor)
      )
      .map((item) => ({
        id: item.id,
        state: item.state,
        anchor: item.anchor,
      }));
    editorRef.setInlineCommentHighlights?.(items);
  }, [threads, extensionData?.editorRef, extensionData?.isRevoked]);

  useEffect(() => {
    extensionData?.editorRef.current?.setActiveInlineCommentThread?.(extensionData?.activeThreadId ?? null);
  }, [extensionData?.activeThreadId, extensionData?.editorRef]);

  if (extensionData?.isRevoked) {
    return (
      <div className="px-4 py-6 text-body-xs-regular text-tertiary">{t("wiki_acl.access_revoked_description")}</div>
    );
  }

  const pendingInline = extensionData?.pendingInlineCapture;
  const isInlineReady = pendingInline?.ok === true;
  const isCrossBlockGuide = pendingInline?.ok === false;

  const submitComposer = async () => {
    const trimmed = composerBody.trim();
    if (!trimmed || !canComment || activeSubmit.current) return;
    const request = new AbortController();
    activeSubmit.current = request;
    const { signal } = request;
    setSubmitting(true);
    try {
      const inlineSelection = isInlineReady
        ? await prepareCommittedPageSelection(
            pendingInline.selection,
            () => extensionData?.editorRef.current ?? null,
            (detailSignal) => workspaceWikiService.fetchPageDetail(workspaceSlug, pageId, detailSignal),
            signal
          )
        : null;
      const created = await workspaceWikiService.createCommentThread(
        workspaceSlug,
        pageId,
        inlineSelection
          ? { kind: "inline", body: trimmed, selection: inlineSelection.selection }
          : { kind: "page", body: trimmed },
        signal
      );
      if (signal.aborted) return;
      setComposerBody("");
      extensionData?.onClearPendingInlineCapture();
      extensionData?.onSelectThreadId(created.id);
      if (stateFilter === "resolved") setStateFilter("open");
      await mutate();
    } catch (submitError) {
      if (signal.aborted) return;
      const parsed = extractWikiApiError(submitError);
      setToast({
        type: "error",
        title: t("common.error.label"),
        message:
          submitError instanceof PageSelectionNotReady
            ? t(submitError.reason === "pending" ? "wiki_comments.selection_pending" : "wiki_comments.anchor_stale")
            : parsed.code === "anchor_stale"
              ? t("wiki_comments.anchor_stale")
              : parsed.message || t("common.something_went_wrong"),
      });
    } finally {
      if (activeSubmit.current === request) {
        activeSubmit.current = null;
        setSubmitting(false);
      }
    }
  };

  const handleCreateThread = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    await submitComposer();
  };

  return (
    <div className="flex h-full flex-col gap-3 px-3.5 pb-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-body-sm-medium text-primary">{t("page_navigation_pane.tabs.comments.label")}</h2>
        <select
          aria-label={t("wiki_comments.filter_state")}
          value={stateFilter}
          onChange={(event) => setStateFilter(event.target.value as TPageCommentState | "all")}
          className="rounded-md border border-subtle bg-surface-1 px-2 py-1 text-caption-md-regular text-primary"
        >
          <option value="open">{t("wiki_comments.state.open")}</option>
          <option value="resolved">{t("wiki_comments.state.resolved")}</option>
          <option value="all">{t("wiki_comments.state.all")}</option>
        </select>
      </div>

      {canComment && (
        <form
          onSubmit={(event) => void handleCreateThread(event)}
          className="space-y-2 rounded-md border border-subtle bg-layer-1 p-2.5"
        >
          {isInlineReady && (
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-caption-sm-medium text-accent-primary">{t("wiki_comments.inline_selected")}</span>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={extensionData?.onClearPendingInlineCapture}
                  className="text-caption-sm-regular text-tertiary hover:text-primary"
                >
                  {t("common.cancel")}
                </button>
              </div>
              <p className="line-clamp-2 rounded border-l-2 border-accent-strong bg-surface-1 px-2 py-1 text-caption-sm-regular text-secondary">
                “{pendingInline.selection.quote}”
              </p>
            </div>
          )}

          {isCrossBlockGuide && (
            <div className="flex items-start justify-between gap-2 rounded bg-surface-1 px-2 py-1.5 text-caption-sm-regular text-secondary">
              <span>{t("wiki_comments.single_block_only")}</span>
              <button
                type="button"
                onClick={extensionData?.onClearPendingInlineCapture}
                className="shrink-0 text-tertiary hover:text-primary"
              >
                {t("close")}
              </button>
            </div>
          )}

          <textarea
            value={composerBody}
            maxLength={8000}
            rows={2}
            disabled={submitting}
            placeholder={t(isInlineReady ? "wiki_comments.inline_placeholder" : "wiki_comments.page_placeholder")}
            onCompositionStart={() => {
              composerComposingRef.current = true;
            }}
            onCompositionEnd={() => {
              composerComposingRef.current = false;
            }}
            onKeyDown={(event) => {
              if (
                shouldSubmitCommentOnKeyDown(event, {
                  submitOnEnter,
                  isComposing: composerComposingRef.current,
                })
              ) {
                event.preventDefault();
                void submitComposer();
              }
            }}
            onChange={(event) => setComposerBody(event.target.value)}
            className="w-full rounded-md border border-subtle bg-surface-1 px-2 py-1.5 text-body-xs-regular text-primary"
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-caption-sm-regular text-tertiary">{hintText}</span>
            <Tooltip label={submitTooltip} shortcut={activeShortcut}>
              <Button
                type="submit"
                variant="primary"
                size="sm"
                stretch="auto"
                disabled={!composerBody.trim() || submitting}
                loading={submitting}
                label={t("wiki_comments.submit")}
                title={submitTooltip}
                aria-keyshortcuts={ariaKeyShortcuts}
              />
            </Tooltip>
          </div>
        </form>
      )}

      <div className="vertical-scrollbar flex-1 space-y-2.5 overflow-y-auto">
        {error ? (
          <p role="alert" className="text-body-xs-regular text-danger-primary">
            {extractWikiApiError(error).message || t("common.something_went_wrong")}
          </p>
        ) : !threadsPage ? (
          <p role="status" className="text-body-xs-regular text-tertiary">
            {t("common.loading")}
          </p>
        ) : threads.length === 0 ? (
          <div className="py-8 text-center">
            <p className="text-body-xs-medium text-primary">
              {t("page_navigation_pane.tabs.comments.empty_state.title")}
            </p>
            <p className="mt-1 text-caption-sm-regular text-tertiary">
              {t("page_navigation_pane.tabs.comments.empty_state.description")}
            </p>
          </div>
        ) : (
          threads.map((thread) => (
            <ThreadCard
              key={thread.id}
              workspaceSlug={workspaceSlug}
              pageId={pageId}
              thread={thread}
              isActive={extensionData?.activeThreadId === thread.id}
              isArchived={isArchived}
              editorRef={extensionData!.editorRef}
              onSelect={() => extensionData?.onSelectThreadId(thread.id)}
              onMutateThreads={mutate}
            />
          ))
        )}
      </div>
    </div>
  );
});
