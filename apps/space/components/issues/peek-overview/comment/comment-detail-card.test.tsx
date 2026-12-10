/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { ReactNode } from "react";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TIssuePublicComment } from "@plane/types";
import enCommon from "../../../../../../packages/i18n/src/locales/en/common.json";
import zhCommon from "../../../../../../packages/i18n/src/locales/zh-CN/common.json";

const state = vi.hoisted(() => ({
  locale: "zh-CN" as "en" | "zh-CN",
}));

const dictionaries = {
  en: enCommon,
  "zh-CN": zhCommon,
} as const;

function lookupTranslation(locale: "en" | "zh-CN", key: string, params?: Record<string, unknown>): string {
  const parts = key.split(".");
  let cursor: unknown = dictionaries[locale];
  for (const part of parts) {
    if (cursor && typeof cursor === "object" && part in cursor) {
      cursor = (cursor as Record<string, unknown>)[part];
    } else {
      cursor = undefined;
      break;
    }
  }
  if (typeof cursor === "string") {
    if (!params) return cursor;
    return cursor.replace(/\{(\w+)\}/g, (_m, k) => (k in params ? String(params[k]) : `{${k}}`));
  }
  return key;
}

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => lookupTranslation(state.locale, key, params),
    currentLocale: state.locale,
    changeLanguage: vi.fn(),
    languages: [
      { label: "English", value: "en" },
      { label: "简体中文", value: "zh-CN" },
    ],
  }),
}));

vi.mock("@makeplane/propel/components/avatar", () => ({
  Avatar: ({ alt }: { alt?: string }) => <div data-testid="mock-avatar">{alt}</div>,
}));

vi.mock("@makeplane/propel/components/icon", () => ({
  Icon: () => null,
}));

vi.mock("@makeplane/propel/components/icon-button", () => ({
  IconButton: () => null,
}));

vi.mock("@makeplane/propel/components/menu", () => ({
  Menu: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  MenuTrigger: ({ render: trigger }: { render?: ReactNode }) => <div>{trigger}</div>,
  MenuContent: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  MenuItem: ({ label }: { label: string }) => <button type="button">{label}</button>,
}));

vi.mock("@plane/blocks/activity", () => ({
  ActivityCommentCard: ({
    header,
    children,
    footer,
  }: {
    header?: ReactNode;
    children?: ReactNode;
    footer?: ReactNode;
  }) => (
    <div>
      {header}
      {children}
      {footer}
    </div>
  ),
  ActivityCommentHeader: ({
    author,
    action,
    timestamp,
  }: {
    author?: ReactNode;
    action?: ReactNode;
    timestamp?: ReactNode;
  }) => (
    <div>
      <span>{author}</span>
      <span data-testid="comment-action">{action}</span>
      {timestamp}
    </div>
  ),
  ActivityTimelineTimestamp: ({ tooltip, children }: { tooltip?: string; children?: ReactNode }) => (
    <span data-testid="comment-timestamp" data-tooltip={tooltip}>
      {children}
    </span>
  ),
}));

vi.mock("@/components/editor/lite-text-editor", () => ({
  LiteTextEditor: () => <div data-testid="mock-lite-editor" />,
}));

vi.mock("@/components/issues/peek-overview/comment/comment-reactions", () => ({
  CommentReactions: () => <div data-testid="mock-comment-reactions" />,
}));

vi.mock("@/hooks/store/publish", () => ({
  usePublish: () => ({ workspace: "ws-1" }),
}));

vi.mock("@/hooks/store/use-issue-details", () => ({
  useIssueDetails: () => ({
    peekId: "issue-1",
    deleteIssueComment: vi.fn(),
    updateIssueComment: vi.fn(),
    uploadCommentAsset: vi.fn(),
  }),
}));

vi.mock("@/hooks/store/use-user", () => ({
  useUser: () => ({ data: { id: "user-2" } }),
}));

vi.mock("@/hooks/use-is-in-iframe", () => ({
  default: () => false,
}));

const { CommentCard } = await import("./comment-detail-card");

const mockComment = {
  id: "comment-1",
  comment_html: "<p>Hello</p>",
  comment_stripped: "Hello",
  created_at: new Date("2026-12-10T10:00:00.000Z"),
  updated_at: new Date("2026-12-10T10:00:00.000Z"),
  actor_detail: {
    id: "user-1",
    display_name: "Alice",
    first_name: "Alice",
    last_name: "Smith",
    avatar_url: "",
    is_bot: false,
  },
} as unknown as TIssuePublicComment;

describe("Space CommentCard localization", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-10T12:00:00.000Z"));
    state.locale = "zh-CN";
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("passes currentLocale to relative time and tooltip date and localizes commented/at_time", () => {
    const { unmount } = render(<CommentCard anchor="anchor-1" comment={mockComment} />);

    expect(screen.getByTestId("comment-action").textContent).toBe("评论了");
    const zhTimestamp = screen.getByTestId("comment-timestamp");
    expect(zhTimestamp.textContent).toBe("大约 2 小时前");
    expect(zhTimestamp.getAttribute("data-tooltip")).toContain("12月 10, 2026");
    expect(zhTimestamp.getAttribute("data-tooltip")).not.toContain(" at ");

    unmount();
    state.locale = "en";
    render(<CommentCard anchor="anchor-1" comment={mockComment} />);

    expect(screen.getByTestId("comment-action").textContent).toBe("commented");
    const enTimestamp = screen.getByTestId("comment-timestamp");
    expect(enTimestamp.textContent).toBe("about 2 hours ago");
    expect(enTimestamp.getAttribute("data-tooltip")).toContain("Dec 10, 2026 at ");
  });
});
