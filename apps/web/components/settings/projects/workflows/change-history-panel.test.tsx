/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("@plane/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key, currentLocale: "zh-CN" }),
}));

import { formatHistoryTimeAgo, getActorInitial } from "./change-history-panel";

const readZhLocale = (filename: string) =>
  JSON.parse(
    readFileSync(
      path.resolve(import.meta.dirname, "../../../../../../packages/i18n/src/locales/zh-CN", filename),
      "utf8"
    )
  );

describe("WorkflowChangeHistoryPanel helpers & P2 i18n fixes", () => {
  it("头像 fallback 仅取首字母大写而非整串用户名", () => {
    expect(getActorInitial("yueming", "Yueming")).toBe("Y");
    expect(getActorInitial("  john yue ", undefined)).toBe("J");
    expect(getActorInitial("", "alice")).toBe("A");
    expect(getActorInitial("", "   ")).toBe("?");
    expect(getActorInitial(undefined, undefined)).toBe("?");
  });

  it("zh-CN 下变更历史相对时间返回中文而非英文 ago", () => {
    const nineteenHoursAgo = new Date(Date.now() - 19 * 60 * 60 * 1000).toISOString();
    const zhText = formatHistoryTimeAgo(nineteenHoursAgo, "zh-CN");
    expect(zhText).toContain("前");
    expect(zhText).not.toContain("ago");

    const enText = formatHistoryTimeAgo(nineteenHoursAgo, "en");
    expect(enText).toContain("ago");
  });

  it("zh-CN 问候语不重复、属性池副标题与启用/活动语义正确", () => {
    const zhCommon = readZhLocale("common.json");
    const zhWorkItemType = readZhLocale("work-item-type.json");

    expect(zhCommon.good).not.toBe(zhCommon.morning);
    expect(`${zhCommon.good} ${zhCommon.morning}`).toBe("您好 早上好");
    expect(zhCommon.common.actions.enable).toBe("启用");
    expect(zhWorkItemType.work_item_types.settings.properties.enable_disable.label).toBe("活动");
    expect(zhWorkItemType.work_item_types.settings.properties.description).toBe("创建和管理自定义属性");
  });
});
