/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { AxiosHeaders } from "axios";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";
import { issueVoteService } from "@/services/issue/issue-vote.service";
import { IssueVote } from "./issue-vote";

const toastSpy = vi.hoisted(() => vi.fn());

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key, currentLocale: "en" }),
}));

vi.mock("@plane/blocks/toast", () => ({
  setToast: (args: unknown) => toastSpy(args),
}));

const okResponse = (data: unknown, status = 200) => ({
  data,
  status,
  statusText: "OK",
  headers: {},
  config: { headers: new AxiosHeaders() },
});

const path = "/api/workspaces/team/projects/proj-1/issues/iss-1/vote/";

function mountVote(disabled = false) {
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
      <IssueVote workspaceSlug="team" projectId="proj-1" issueId="iss-1" disabled={disabled} />
    </SWRConfig>
  );
}

afterEach(() => {
  toastSpy.mockReset();
  vi.restoreAllMocks();
});

describe("IssueVote", () => {
  it("loads counts + my_vote highlight and toggles upvote/downvote via POST and DELETE", async () => {
    const get = vi
      .spyOn(issueVoteService, "get")
      .mockResolvedValue(okResponse({ upvotes: 3, downvotes: 1, my_vote: 1 }));
    const del = vi
      .spyOn(issueVoteService, "delete")
      .mockResolvedValue(okResponse({ upvotes: 2, downvotes: 1, my_vote: null }));
    const post = vi
      .spyOn(issueVoteService, "post")
      .mockResolvedValueOnce(okResponse({ upvotes: 2, downvotes: 2, my_vote: -1 }))
      .mockResolvedValueOnce(okResponse({ upvotes: 3, downvotes: 1, my_vote: 1 }));

    mountVote();

    const upvoteButton = await screen.findByRole("button", { name: "issue.votes.upvote" });
    const downvoteButton = screen.getByRole("button", { name: "issue.votes.downvote" });

    await waitFor(() => expect(upvoteButton.getAttribute("aria-pressed")).toBe("true"));
    expect(downvoteButton.getAttribute("aria-pressed")).toBe("false");
    expect(upvoteButton.textContent).toContain("3");
    expect(downvoteButton.textContent).toContain("1");
    expect(get).toHaveBeenCalledWith(path);

    // Click active upvote -> DELETE clears vote
    fireEvent.click(upvoteButton);
    await waitFor(() => expect(del).toHaveBeenCalledWith(path));
    await waitFor(() => expect(upvoteButton.getAttribute("aria-pressed")).toBe("false"));
    expect(upvoteButton.textContent).toContain("2");

    // Click downvote -> POST { vote: -1 }
    fireEvent.click(downvoteButton);
    await waitFor(() => expect(post).toHaveBeenCalledWith(path, { vote: -1 }));
    await waitFor(() => expect(downvoteButton.getAttribute("aria-pressed")).toBe("true"));
    expect(downvoteButton.textContent).toContain("2");

    // Click upvote while downvoted -> POST { vote: 1 } switches vote
    fireEvent.click(upvoteButton);
    await waitFor(() => expect(post).toHaveBeenLastCalledWith(path, { vote: 1 }));
    await waitFor(() => expect(upvoteButton.getAttribute("aria-pressed")).toBe("true"));
    expect(downvoteButton.getAttribute("aria-pressed")).toBe("false");
  });

  it("disables vote buttons when backend returns 403", async () => {
    vi.spyOn(issueVoteService, "get").mockResolvedValue(okResponse({ upvotes: 1, downvotes: 0, my_vote: null }));
    const post = vi.spyOn(issueVoteService, "post").mockRejectedValue({
      response: { status: 403 },
    });

    mountVote();

    const upvoteButton = (await screen.findByRole("button", { name: "issue.votes.upvote" })) as HTMLButtonElement;
    const downvoteButton = screen.getByRole("button", { name: "issue.votes.downvote" }) as HTMLButtonElement;

    await waitFor(() => expect(upvoteButton.disabled).toBe(false));

    fireEvent.click(upvoteButton);
    await waitFor(() => expect(post).toHaveBeenCalledWith(path, { vote: 1 }));
    await waitFor(() => expect(upvoteButton.disabled).toBe(true));
    expect(downvoteButton.disabled).toBe(true);
    expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ type: "error", message: "issue.votes.forbidden" }));
  });
});
