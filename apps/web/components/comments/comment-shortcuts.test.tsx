/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import enCommon from "../../../../packages/i18n/src/locales/en/common.json";
import { EPageAccess } from "@plane/constants";
import type { TCommentsOperations, TIssueComment, TPageCommentThread } from "@plane/types";
import { CommentCardEditForm } from "@/components/comments/card/edit-form";
import { CommentCreate } from "@/components/comments/comment-create";
import { PageCommentsPane } from "@/components/pages/comments/page-comments-pane";
import { workspaceWikiService } from "@/services/wiki/workspace-wiki.service";
import type { TPageInstance } from "@/store/pages/base-page";

const mocks = vi.hoisted(() => ({
  submitOnEnter: false,
  isDropbarOpen: false,
  createComment: vi.fn(),
  updateComment: vi.fn(),
}));

function lookupCommon(key: string, options?: Record<string, unknown>): string {
  const parts = key.split(".");
  let cur: unknown = enCommon;
  for (const part of parts) {
    if (cur && typeof cur === "object" && part in cur) {
      cur = (cur as Record<string, unknown>)[part];
    } else {
      cur = undefined;
      break;
    }
  }
  if (typeof cur !== "string") return key;
  if (!options) return cur;
  return Object.entries(options).reduce((acc, [k, v]) => acc.replaceAll(`{${k}}`, String(v)), cur);
}

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => lookupCommon(key, options),
  }),
}));

vi.mock("@plane/blocks/toast", () => ({
  setToast: vi.fn(),
}));

vi.mock("@/hooks/store/use-workspace", () => ({
  useWorkspace: () => ({
    getWorkspaceBySlug: () => ({ id: "ws-1" }),
  }),
}));

vi.mock("@/hooks/store/user", () => ({
  useUserProfile: () => ({
    data: { submit_on_enter: mocks.submitOnEnter },
  }),
  useUserPermissions: () => ({
    allowPermissions: () => true,
  }),
}));

vi.mock("@/components/editor/lite-text/toolbar", () => ({
  IssueCommentToolbar: () => <div role="toolbar" aria-label="Formatting" />,
}));

vi.mock("@/components/editor/lite-text", () => ({
  LiteTextEditor: React.forwardRef(function MockLiteTextEditor(
    props: {
      id: string;
      initialValue?: string;
      onChange?: (json: object, html: string) => void;
      handleEditorReady?: (ready: boolean) => void;
    },
    ref: React.ForwardedRef<unknown>
  ) {
    const [text, setText] = React.useState(props.initialValue ?? "");
    React.useImperativeHandle(ref, () => ({
      isEditorReadyToDiscard: () => true,
      isAnyDropbarOpen: () => mocks.isDropbarOpen,
      clearEditor: () => setText(""),
      setEditorValue: (html: string) => setText(html),
      executeMenuItemCommand: vi.fn(),
      onStateChange: () => () => {},
    }));
    React.useEffect(() => {
      props.handleEditorReady?.(true);
    }, [props]);
    return (
      <textarea
        data-testid={`mock-editor-${props.id}`}
        aria-label="Comment editor"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          props.onChange?.({}, `<p>${e.target.value}</p>`);
        }}
      />
    );
  }),
}));

const makeOperations = (): TCommentsOperations => ({
  copyCommentLink: vi.fn(),
  createComment: mocks.createComment,
  updateComment: mocks.updateComment,
  removeComment: vi.fn(),
  uploadCommentAsset: vi.fn(),
  duplicateCommentAsset: vi.fn(),
  addCommentReaction: vi.fn(),
  deleteCommentReaction: vi.fn(),
  react: vi.fn(),
  reactionIds: vi.fn(),
  userReactions: vi.fn(),
  getReactionUsers: vi.fn(),
});

describe("Comment submit_on_enter, IME guard, and dynamic hints/tooltips", () => {
  beforeEach(() => {
    mocks.submitOnEnter = false;
    mocks.isDropbarOpen = false;
    mocks.createComment.mockResolvedValue({ id: "c-new" });
    mocks.updateComment.mockResolvedValue({});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    mocks.createComment.mockReset();
    mocks.updateComment.mockReset();
  });

  it("uses Mod+Enter by default on CommentCreate with OS-specific label and blocks IME composition Enter", async () => {
    Object.defineProperty(window.navigator, "userAgent", {
      value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      configurable: true,
    });

    const { unmount } = render(
      <CommentCreate workspaceSlug="team" entityId="issue-1" activityOperations={makeOperations()} />
    );

    expect(screen.getByText("⌘ + Enter to submit")).toBeTruthy();
    const submitBtn = screen.getByRole("button", { name: "Comment" });
    expect(submitBtn.getAttribute("aria-keyshortcuts")).toBe("Meta+Enter");

    const editor = screen.getByTestId("mock-editor-add_comment_issue-1");
    fireEvent.change(editor, { target: { value: "Hello" } });

    // Plain Enter does NOT submit when submit_on_enter is false
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(mocks.createComment).not.toHaveBeenCalled();

    // IME composing Cmd+Enter does NOT submit
    fireEvent.keyDown(editor, { key: "Enter", metaKey: true, keyCode: 229 });
    expect(mocks.createComment).not.toHaveBeenCalled();

    // Valid Cmd+Enter submits
    fireEvent.keyDown(editor, { key: "Enter", metaKey: true });
    await waitFor(() => expect(mocks.createComment).toHaveBeenCalledTimes(1));

    unmount();

    // Windows platform shows Ctrl + Enter
    Object.defineProperty(window.navigator, "userAgent", {
      value: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
      configurable: true,
    });
    render(<CommentCreate workspaceSlug="team" entityId="issue-1" activityOperations={makeOperations()} />);
    expect(screen.getByText("Ctrl + Enter to submit")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Comment" }).getAttribute("aria-keyshortcuts")).toBe("Control+Enter");
  });

  it("submits on Enter and inserts newline on Shift+Enter when submit_on_enter is true, strictly guarding CJK IME states", async () => {
    mocks.submitOnEnter = true;

    render(<CommentCreate workspaceSlug="team" entityId="issue-2" activityOperations={makeOperations()} />);

    expect(screen.getByText("Enter to submit · Shift + Enter for new line")).toBeTruthy();
    const editor = screen.getByTestId("mock-editor-add_comment_issue-2");
    fireEvent.change(editor, { target: { value: "你好" } });

    // Shift+Enter must NOT submit
    fireEvent.keyDown(editor, { key: "Enter", shiftKey: true });
    expect(mocks.createComment).not.toHaveBeenCalled();

    // 1. nativeEvent.isComposing === true must NOT submit
    const nativeComposingEvent = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    Object.defineProperty(nativeComposingEvent, "isComposing", { value: true });
    editor.dispatchEvent(nativeComposingEvent);
    expect(mocks.createComment).not.toHaveBeenCalled();

    // 2. keyCode === 229 must NOT submit
    fireEvent.keyDown(editor, { key: "Enter", keyCode: 229 });
    expect(mocks.createComment).not.toHaveBeenCalled();

    // 3. Active compositionStart (composingRef) must NOT submit until compositionEnd
    fireEvent.compositionStart(editor);
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(mocks.createComment).not.toHaveBeenCalled();
    fireEvent.compositionEnd(editor);

    // 4. Open mention/slash dropbar must NOT submit
    mocks.isDropbarOpen = true;
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(mocks.createComment).not.toHaveBeenCalled();
    mocks.isDropbarOpen = false;

    // 5. Real non-composing Enter submits
    fireEvent.keyDown(editor, { key: "Enter" });
    await waitFor(() => expect(mocks.createComment).toHaveBeenCalledTimes(1));
  });

  it("respects submit_on_enter and IME guard in CommentCardEditForm", async () => {
    mocks.submitOnEnter = true;
    const comment = { id: "c-1", comment_html: "<p>Old</p>" } as TIssueComment;

    render(
      <CommentCardEditForm
        activityOperations={makeOperations()}
        comment={comment}
        isEditing
        readOnlyEditorRef={null}
        setIsEditing={vi.fn()}
        workspaceId="ws-1"
        workspaceSlug="team"
      />
    );

    expect(screen.getByText("Enter to submit · Shift + Enter for new line")).toBeTruthy();
    const editor = screen.getByTestId("mock-editor-c-1");
    fireEvent.change(editor, { target: { value: "Updated" } });

    fireEvent.compositionStart(editor);
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(mocks.updateComment).not.toHaveBeenCalled();
    fireEvent.compositionEnd(editor);

    fireEvent.keyDown(editor, { key: "Enter" });
    await waitFor(() => expect(mocks.updateComment).toHaveBeenCalledWith("c-1", { comment_html: "<p>Updated</p>" }));
  });

  it("applies submit_on_enter and IME guard to PageCommentsPane composer and thread reply", async () => {
    mocks.submitOnEnter = false;
    Object.defineProperty(window.navigator, "userAgent", {
      value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      configurable: true,
    });

    const thread: TPageCommentThread = {
      id: "thread-1",
      kind: "page",
      state: "open",
      state_revision: 1,
      author: { id: "u-1", name: "Alice", avatar_url: null },
      created_at: "2026-12-01T10:00:00Z",
      resolved_at: null,
      resolved_by: null,
      last_comment_at: "2026-12-01T10:00:00Z",
      anchor: null,
      comment_count: 1,
      capabilities: { can_reply: true, can_resolve: false, can_reopen: false, can_delete: false },
      preview_comment: {
        id: "pc-1",
        thread_id: "thread-1",
        author: { id: "u-1", name: "Alice", avatar_url: null },
        body: "Initial",
        deleted: false,
        created_at: "2026-12-01T10:00:00Z",
        updated_at: "2026-12-01T10:00:00Z",
        capabilities: { can_edit: false, can_delete: false },
      },
    };

    vi.spyOn(workspaceWikiService, "listCommentThreads").mockResolvedValue({
      results: [thread],
      next_cursor: null,
    });
    vi.spyOn(workspaceWikiService, "listThreadComments").mockResolvedValue({
      results: [thread.preview_comment!],
      next_cursor: null,
    });
    const createThreadSpy = vi.spyOn(workspaceWikiService, "createCommentThread").mockResolvedValue(thread);
    const createReplySpy = vi
      .spyOn(workspaceWikiService, "createThreadComment")
      .mockResolvedValue(thread.preview_comment!);

    const page = { id: "page-1", archived_at: null, access: EPageAccess.PUBLIC } as unknown as TPageInstance;
    const editorRef = { current: null };

    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <PageCommentsPane
          page={page}
          extensionData={{
            workspaceSlug: "team",
            editorRef,
            canComment: true,
            isRevoked: false,
            pendingInlineCapture: null,
            onClearPendingInlineCapture: vi.fn(),
            activeThreadId: null,
            onSelectThreadId: vi.fn(),
          }}
        />
      </SWRConfig>
    );

    expect(screen.getByText("⌘ + Enter to submit")).toBeTruthy();

    const composer = screen.getByPlaceholderText("wiki_comments.page_placeholder");
    fireEvent.change(composer, { target: { value: "Page note" } });

    // Plain Enter does NOT submit when submitOnEnter is false
    fireEvent.keyDown(composer, { key: "Enter" });
    expect(createThreadSpy).not.toHaveBeenCalled();

    // IME composition Cmd+Enter does NOT submit
    fireEvent.keyDown(composer, { key: "Enter", metaKey: true, keyCode: 229 });
    expect(createThreadSpy).not.toHaveBeenCalled();

    // Cmd+Enter submits
    fireEvent.keyDown(composer, { key: "Enter", metaKey: true });
    await waitFor(() => expect(createThreadSpy).toHaveBeenCalledTimes(1));

    // Thread reply textarea guards plain Enter & IME without blocking IME composition or newlines when submitOnEnter is false
    const replyInput = await screen.findByPlaceholderText("wiki_comments.reply_placeholder");
    expect(replyInput.tagName).toBe("TEXTAREA");
    fireEvent.change(replyInput, { target: { value: "Reply text" } });

    fireEvent.compositionStart(replyInput);
    const imeModEnterEvent = new KeyboardEvent("keydown", {
      key: "Enter",
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    replyInput.dispatchEvent(imeModEnterEvent);
    expect(imeModEnterEvent.defaultPrevented).toBe(false);
    expect(createReplySpy).not.toHaveBeenCalled();
    fireEvent.compositionEnd(replyInput);

    const plainEnterEvent = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    replyInput.dispatchEvent(plainEnterEvent);
    expect(plainEnterEvent.defaultPrevented).toBe(false);
    expect(createReplySpy).not.toHaveBeenCalled();

    const shiftEnterEvent = new KeyboardEvent("keydown", {
      key: "Enter",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    replyInput.dispatchEvent(shiftEnterEvent);
    expect(shiftEnterEvent.defaultPrevented).toBe(false);
    expect(createReplySpy).not.toHaveBeenCalled();

    fireEvent.keyDown(replyInput, { key: "Enter", metaKey: true });
    await waitFor(() => expect(createReplySpy).toHaveBeenCalledWith("team", "page-1", "thread-1", "Reply text"));
  });

  it("allows Shift+Enter newlines and non-blocking CJK IME Enter in PageCommentsPane thread reply when submit_on_enter is true", async () => {
    mocks.submitOnEnter = true;

    const thread: TPageCommentThread = {
      id: "thread-2",
      kind: "page",
      state: "open",
      state_revision: 1,
      author: { id: "u-1", name: "Alice", avatar_url: null },
      created_at: "2026-12-01T10:00:00Z",
      resolved_at: null,
      resolved_by: null,
      last_comment_at: "2026-12-01T10:00:00Z",
      anchor: null,
      comment_count: 1,
      capabilities: { can_reply: true, can_resolve: false, can_reopen: false, can_delete: false },
      preview_comment: {
        id: "pc-2",
        thread_id: "thread-2",
        author: { id: "u-1", name: "Alice", avatar_url: null },
        body: "Initial",
        deleted: false,
        created_at: "2026-12-01T10:00:00Z",
        updated_at: "2026-12-01T10:00:00Z",
        capabilities: { can_edit: false, can_delete: false },
      },
    };

    vi.spyOn(workspaceWikiService, "listCommentThreads").mockResolvedValue({
      results: [thread],
      next_cursor: null,
    });
    vi.spyOn(workspaceWikiService, "listThreadComments").mockResolvedValue({
      results: [thread.preview_comment!],
      next_cursor: null,
    });
    const createReplySpy = vi
      .spyOn(workspaceWikiService, "createThreadComment")
      .mockResolvedValue(thread.preview_comment!);

    const page = { id: "page-2", archived_at: null, access: EPageAccess.PUBLIC } as unknown as TPageInstance;

    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <PageCommentsPane
          page={page}
          extensionData={{
            workspaceSlug: "team",
            editorRef: { current: null },
            canComment: true,
            isRevoked: false,
            pendingInlineCapture: null,
            onClearPendingInlineCapture: vi.fn(),
            activeThreadId: null,
            onSelectThreadId: vi.fn(),
          }}
        />
      </SWRConfig>
    );

    const replyTextarea = await screen.findByPlaceholderText("wiki_comments.reply_placeholder");
    expect(replyTextarea.tagName).toBe("TEXTAREA");
    fireEvent.change(replyTextarea, { target: { value: "Line 1" } });

    // Shift+Enter must NOT be prevented or submit (allows newline in textarea)
    const shiftEnterEvent = new KeyboardEvent("keydown", {
      key: "Enter",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    replyTextarea.dispatchEvent(shiftEnterEvent);
    expect(shiftEnterEvent.defaultPrevented).toBe(false);
    expect(createReplySpy).not.toHaveBeenCalled();

    // IME composition Enter must safely exit without submitting AND without calling preventDefault
    fireEvent.compositionStart(replyTextarea);
    const imeCompositionEnter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    replyTextarea.dispatchEvent(imeCompositionEnter);
    expect(imeCompositionEnter.defaultPrevented).toBe(false);
    expect(createReplySpy).not.toHaveBeenCalled();
    fireEvent.compositionEnd(replyTextarea);

    const nativeImeEvent = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    Object.defineProperty(nativeImeEvent, "isComposing", { value: true });
    replyTextarea.dispatchEvent(nativeImeEvent);
    expect(nativeImeEvent.defaultPrevented).toBe(false);
    expect(createReplySpy).not.toHaveBeenCalled();

    const keyCode229Event = new KeyboardEvent("keydown", {
      key: "Enter",
      keyCode: 229,
      bubbles: true,
      cancelable: true,
    });
    replyTextarea.dispatchEvent(keyCode229Event);
    expect(keyCode229Event.defaultPrevented).toBe(false);
    expect(createReplySpy).not.toHaveBeenCalled();

    // Real multiline value + non-composing Enter submits cleanly
    fireEvent.change(replyTextarea, { target: { value: "Line 1\nLine 2" } });
    fireEvent.keyDown(replyTextarea, { key: "Enter" });
    await waitFor(() => expect(createReplySpy).toHaveBeenCalledWith("team", "page-2", "thread-2", "Line 1\nLine 2"));
  });
});
