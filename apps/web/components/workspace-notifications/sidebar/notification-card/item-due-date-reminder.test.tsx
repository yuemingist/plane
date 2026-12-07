/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { NotificationItem } from "./item";

const markNotificationAsReadMock = vi.fn().mockResolvedValue(undefined);
const setPeekIssueMock = vi.fn();
const setCurrentSelectedNotificationIdMock = vi.fn();

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => (params?.days !== undefined ? `${key}:${params.days}` : key),
  }),
}));

vi.mock("@/hooks/use-app-router", () => ({
  useAppRouter: () => ({ push: vi.fn() }),
}));

vi.mock("@/hooks/store/notifications", () => ({
  useWorkspaceNotifications: () => ({
    currentSelectedNotificationId: undefined,
    setCurrentSelectedNotificationId: setCurrentSelectedNotificationIdMock,
  }),
}));

let notificationMock: Record<string, unknown> = {
  id: "notif-1",
  entity_name: "issue",
  entity_identifier: "issue-1",
  project: "proj-1",
  sender: "in_app:due_date_reminder:due_soon",
  read_at: null,
  is_inbox_issue: false,
  created_at: "2026-12-08T00:00:00Z",
  data: {
    issue: {
      id: "issue-1",
      identifier: "N03",
      sequence_id: 12,
      name: "Submit release checklist",
    },
    reminder: {
      kind: "due_soon",
      lead_days: 3,
      target_date: "2026-12-11",
    },
  },
};

vi.mock("@/hooks/store/notifications/use-notification", () => ({
  useNotification: () => ({
    asJson: notificationMock,
    markNotificationAsRead: markNotificationAsReadMock,
  }),
}));

vi.mock("@/hooks/store/use-issue-detail", () => ({
  useIssueDetail: () => ({
    getIsIssuePeeked: () => false,
    setPeekIssue: setPeekIssueMock,
  }),
}));

vi.mock("@/hooks/store/use-workspace", () => ({
  useWorkspace: () => ({
    getWorkspaceBySlug: () => ({ id: "ws-1", slug: "team" }),
  }),
}));

vi.mock("./options", () => ({
  NotificationOption: () => null,
}));

describe("NotificationItem due date reminder card", () => {
  it("renders reminder label and issue summary, marks read and opens issue peek on click", async () => {
    render(<NotificationItem workspaceSlug="team" notificationId="notif-1" />);

    const summary = screen.getByText("automations.due_date_reminder_card.due_soon:3");
    expect(summary).toBeTruthy();
    expect(screen.getByText(/N03-12/)).toBeTruthy();
    expect(screen.getByText(/Submit release checklist/)).toBeTruthy();

    fireEvent.click(summary);

    await waitFor(() => expect(markNotificationAsReadMock).toHaveBeenCalledWith("team"));
    expect(setCurrentSelectedNotificationIdMock).toHaveBeenCalledWith("notif-1");
    expect(setPeekIssueMock).toHaveBeenCalledWith({
      workspaceSlug: "team",
      projectId: "proj-1",
      issueId: "issue-1",
    });
  });

  it("uses generic fallback text when reminder_kind is missing or unknown instead of due_tomorrow", () => {
    notificationMock = {
      id: "notif-2",
      entity_name: "issue",
      entity_identifier: "issue-1",
      project: "proj-1",
      sender: "in_app:due_date_reminder:unknown",
      read_at: null,
      is_inbox_issue: false,
      created_at: "2026-12-08T00:00:00Z",
      data: {
        issue: {
          id: "issue-1",
          identifier: "N03",
          sequence_id: 13,
          name: "Fallback check",
        },
      },
    };

    const { rerender } = render(<NotificationItem workspaceSlug="team" notificationId="notif-2" />);
    expect(screen.getByText("automations.due_date_reminder_card.generic")).toBeTruthy();
    expect(screen.queryByText("automations.due_date_reminder_card.due_tomorrow")).toBeNull();

    notificationMock = {
      ...notificationMock,
      data: {
        ...(notificationMock.data as Record<string, unknown>),
        reminder: { kind: "custom_unknown", lead_days: 1 },
      },
    };
    rerender(<NotificationItem workspaceSlug="team" notificationId="notif-2" />);
    expect(screen.getByText("automations.due_date_reminder_card.generic")).toBeTruthy();
    expect(screen.queryByText("automations.due_date_reminder_card.due_tomorrow")).toBeNull();
  });
});
