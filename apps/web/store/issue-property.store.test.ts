/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { describe, expect, it, vi } from "vitest";
import type { IIssueProperty, IIssuePropertyValueRow } from "@plane/types";
import { IssuePropertyStore } from "./issue-property.store";
import type { RootStore } from "./root.store";

function createProperty(id: string, name: string): IIssueProperty {
  return {
    id,
    name,
    description: "",
    property_type: "text",
    settings: { display_format: "single-line" },
    is_required: false,
    is_active: true,
    default_value: null,
    sort_order: 1,
    issue_type_bindings_count: 1,
    issue_type_bindings: [],
    project: "proj-1",
    workspace: "ws-1",
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("IssuePropertyStore 并发与乱序响应保护", () => {
  it("同属性连续保存乱序返回时，旧响应不覆盖新值", async () => {
    const propA = createProperty("prop-a", "摘要");
    const store = new IssuePropertyStore({} as RootStore);
    const req1 = createDeferred<IIssuePropertyValueRow[]>();
    const req2 = createDeferred<IIssuePropertyValueRow[]>();

    const saveSpy = vi.fn().mockReturnValueOnce(req1.promise).mockReturnValueOnce(req2.promise);
    store.issuePropertyService.saveIssuePropertyValues = saveSpy;

    const p1 = store.saveIssuePropertyValues("ws-1", "proj-1", "issue-1", { "prop-a": "v1" });
    const p2 = store.saveIssuePropertyValues("ws-1", "proj-1", "issue-1", { "prop-a": "v2" });

    // 第二次请求先返回
    req2.resolve([{ property: propA, value: "v2" }]);
    await p2;
    expect(store.getValuesByIssueId("issue-1")?.find((r) => r.property.id === "prop-a")?.value).toBe("v2");

    // 第一次请求晚到，不应覆盖 "v2"
    req1.resolve([{ property: propA, value: "v1" }]);
    await p1;
    expect(store.getValuesByIssueId("issue-1")?.find((r) => r.property.id === "prop-a")?.value).toBe("v2");
  });

  it("跨属性保存乱序返回时，保留各自最新值", async () => {
    const propA = createProperty("prop-a", "A");
    const propB = createProperty("prop-b", "B");
    const store = new IssuePropertyStore({} as RootStore);
    store.issueValuesMap["issue-1"] = [
      { property: propA, value: "old-a" },
      { property: propB, value: "old-b" },
    ];

    const reqA = createDeferred<IIssuePropertyValueRow[]>();
    const reqB = createDeferred<IIssuePropertyValueRow[]>();
    store.issuePropertyService.saveIssuePropertyValues = vi
      .fn()
      .mockReturnValueOnce(reqA.promise)
      .mockReturnValueOnce(reqB.promise);

    const pA = store.saveIssuePropertyValues("ws-1", "proj-1", "issue-1", { "prop-a": "new-a" });
    const pB = store.saveIssuePropertyValues("ws-1", "proj-1", "issue-1", { "prop-b": "new-b" });

    // reqB 先返回（带着旧的 old-a），propA 仍在途不应被覆盖
    reqB.resolve([
      { property: propA, value: "old-a" },
      { property: propB, value: "new-b" },
    ]);
    await pB;

    // reqA 后返回（带着旧的 old-b），propB 已有更新 seq 不应被覆盖
    reqA.resolve([
      { property: propA, value: "new-a" },
      { property: propB, value: "old-b" },
    ]);
    await pA;

    const rows = store.getValuesByIssueId("issue-1") ?? [];
    expect(rows.find((r) => r.property.id === "prop-a")?.value).toBe("new-a");
    expect(rows.find((r) => r.property.id === "prop-b")?.value).toBe("new-b");
  });

  it("慢 fetch 晚于 save 返回时，不覆盖 save 写入的新值", async () => {
    const propA = createProperty("prop-a", "A");
    const store = new IssuePropertyStore({} as RootStore);
    const fetchReq = createDeferred<IIssuePropertyValueRow[]>();
    const saveReq = createDeferred<IIssuePropertyValueRow[]>();

    store.issuePropertyService.getIssuePropertyValues = vi.fn().mockReturnValueOnce(fetchReq.promise);
    store.issuePropertyService.saveIssuePropertyValues = vi.fn().mockReturnValueOnce(saveReq.promise);

    const pFetch = store.fetchIssuePropertyValues("ws-1", "proj-1", "issue-1");
    const pSave = store.saveIssuePropertyValues("ws-1", "proj-1", "issue-1", { "prop-a": "saved" });

    saveReq.resolve([{ property: propA, value: "saved" }]);
    await pSave;

    fetchReq.resolve([{ property: propA, value: "stale-from-fetch" }]);
    await pFetch;

    expect(store.getValuesByIssueId("issue-1")?.find((r) => r.property.id === "prop-a")?.value).toBe("saved");
  });
});
