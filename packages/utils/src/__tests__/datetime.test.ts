/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { enUS, zhCN } from "date-fns/locale";
import {
  calculateTimeAgo,
  calculateTimeAgoShort,
  formatDateRange,
  renderFormattedDate,
  renderFormattedDateWithoutYear,
  resolveDateFnsLocale,
} from "../datetime";

describe("datetime localization helpers", () => {
  const fixedNow = new Date("2026-12-10T12:00:00.000Z");

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(fixedNow);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("resolves all supported Plane locales and falls back safely to enUS for invalid/unknown inputs", () => {
    expect(resolveDateFnsLocale()).toBe(enUS);
    expect(resolveDateFnsLocale(undefined)).toBe(enUS);
    expect(resolveDateFnsLocale(null)).toBe(enUS);
    expect(resolveDateFnsLocale("")).toBe(enUS);
    expect(resolveDateFnsLocale("   ")).toBe(enUS);
    expect(resolveDateFnsLocale("xx-YY")).toBe(enUS);
    expect(resolveDateFnsLocale("zh-CN")).toBe(zhCN);
    expect(resolveDateFnsLocale("  zh_CN  ")).toBe(zhCN);
    expect(resolveDateFnsLocale(zhCN)).toBe(zhCN);

    const locales = [
      "en",
      "fr",
      "es",
      "ja",
      "zh-CN",
      "zh-TW",
      "ru",
      "it",
      "cs",
      "sk",
      "de",
      "ua",
      "pl",
      "ko",
      "pt-BR",
      "id",
      "ro",
      "vi-VN",
      "tr-TR",
      "ka-ge",
      "nl",
      "bg",
    ];
    for (const code of locales) {
      const resolved = resolveDateFnsLocale(code);
      expect(resolved).toBeDefined();
      expect(typeof resolved.formatDistance).toBe("function");
    }
  });

  it("formats calculateTimeAgo in English by default and localizes for zh-CN, ja, fr, and date-fns Locale", () => {
    const twoHoursAgo = new Date(fixedNow.getTime() - 2 * 60 * 60 * 1000).toISOString();
    const tenSecondsAgo = fixedNow.getTime() - 10 * 1000;
    const thirtySecondsAgo = fixedNow.getTime() - 30 * 1000;

    expect(calculateTimeAgo(twoHoursAgo)).toBe("about 2 hours ago");
    expect(calculateTimeAgo(twoHoursAgo, "en")).toBe("about 2 hours ago");
    expect(calculateTimeAgo(twoHoursAgo, "zh-CN")).toBe("大约 2 小时前");
    expect(calculateTimeAgo(twoHoursAgo, zhCN)).toBe("大约 2 小时前");
    expect(calculateTimeAgo(twoHoursAgo, "ja")).toBe("約2時間前");
    expect(calculateTimeAgo(twoHoursAgo, "fr")).toBe("il y a environ 2 heures");
    expect(calculateTimeAgo(tenSecondsAgo, "zh-CN")).toBe("不到 1 分钟前");
    expect(calculateTimeAgo(thirtySecondsAgo, "zh-CN")).toBe("1 分钟前");
  });

  it("never throws in calculateTimeAgo for empty, unknown locale, or invalid date inputs", () => {
    const twoHoursAgo = new Date(fixedNow.getTime() - 2 * 60 * 60 * 1000).toISOString();

    expect(calculateTimeAgo(null)).toBe("");
    expect(calculateTimeAgo(undefined)).toBe("");
    expect(calculateTimeAgo("")).toBe("");
    expect(calculateTimeAgo("   ")).toBe("");
    expect(calculateTimeAgo("not-a-date")).toBe("");
    expect(calculateTimeAgo("not-a-date", "zh-CN")).toBe("");
    expect(calculateTimeAgo(Number.NaN, "zh-CN")).toBe("");
    expect(calculateTimeAgo(new Date("invalid"))).toBe("");

    expect(calculateTimeAgo(twoHoursAgo, undefined)).toBe("about 2 hours ago");
    expect(calculateTimeAgo(twoHoursAgo, null)).toBe("about 2 hours ago");
    expect(calculateTimeAgo(twoHoursAgo, "")).toBe("about 2 hours ago");
    expect(calculateTimeAgo(twoHoursAgo, "  ")).toBe("about 2 hours ago");
    expect(calculateTimeAgo(twoHoursAgo, "xx-YY")).toBe("about 2 hours ago");
    expect(calculateTimeAgo(twoHoursAgo, "  xx_YY  ")).toBe("about 2 hours ago");
  });

  it("formats calculateTimeAgoShort with optional locale and safe fallbacks", () => {
    const fiveSecondsAgo = new Date(fixedNow.getTime() - 5 * 1000).toISOString();
    const tenMinutesAgo = new Date(fixedNow.getTime() - 10 * 60 * 1000).toISOString();
    const threeHoursAgo = new Date(fixedNow.getTime() - 3 * 60 * 60 * 1000).toISOString();
    const fourDaysAgo = new Date(fixedNow.getTime() - 4 * 24 * 60 * 60 * 1000).toISOString();

    expect(calculateTimeAgoShort(fiveSecondsAgo)).toBe("5s");
    expect(calculateTimeAgoShort(tenMinutesAgo)).toBe("10m");
    expect(calculateTimeAgoShort(threeHoursAgo)).toBe("3h");
    expect(calculateTimeAgoShort(fourDaysAgo)).toBe("4d");

    expect(calculateTimeAgoShort(fiveSecondsAgo, "zh-CN")).toBe("5秒");
    expect(calculateTimeAgoShort(tenMinutesAgo, "zh-CN")).toBe("10分钟");
    expect(calculateTimeAgoShort(threeHoursAgo, "zh-CN")).toBe("3小时");
    expect(calculateTimeAgoShort(fourDaysAgo, "zh-CN")).toBe("4天");
    expect(calculateTimeAgoShort(tenMinutesAgo, "xx-YY")).toBe("10m");

    expect(calculateTimeAgoShort(null)).toBe("");
    expect(calculateTimeAgoShort(undefined)).toBe("");
    expect(calculateTimeAgoShort("")).toBe("");
    expect(calculateTimeAgoShort("invalid-date", "zh-CN")).toBe("");
  });

  it("supports optional locale in renderFormattedDate, renderFormattedDateWithoutYear, and formatDateRange", () => {
    expect(renderFormattedDate("2026-12-10")).toBe("Dec 10, 2026");
    expect(renderFormattedDate("2026-12-10", "MMM dd, yyyy", "zh-CN")).toBe("12月 10, 2026");
    expect(renderFormattedDate("2026-12-10", "MMM dd, yyyy", "xx-YY")).toBe("Dec 10, 2026");
    expect(renderFormattedDate("not-a-date", "MMM dd, yyyy", "zh-CN")).toBeUndefined();

    expect(renderFormattedDateWithoutYear("2026-12-10")).toBe("Dec 10");
    expect(renderFormattedDateWithoutYear("2026-12-10", "zh-CN")).toBe("12月 10");
    expect(renderFormattedDateWithoutYear("not-a-date", "zh-CN")).toBe("");

    expect(formatDateRange(new Date(2026, 11, 1), new Date(2026, 11, 10))).toBe("Dec 01 - 10, 2026");
    expect(formatDateRange(new Date(2026, 11, 1), new Date(2026, 11, 10), "zh-CN")).toBe("12月 01 - 10, 2026");
    expect(formatDateRange(new Date("invalid"), null, "zh-CN")).toBe("");
  });

  it("ignores Object.prototype keys like constructor and toString in locale and short-unit lookups", () => {
    const fiveSecondsAgo = new Date(fixedNow.getTime() - 5 * 1000).toISOString();
    const twoHoursAgo = new Date(fixedNow.getTime() - 2 * 60 * 60 * 1000).toISOString();

    for (const protoKey of ["constructor", "constructor-ZZ", "toString", "valueOf", "__proto__"]) {
      expect(resolveDateFnsLocale(protoKey)).toBe(enUS);
      expect(calculateTimeAgo(twoHoursAgo, protoKey)).toBe("about 2 hours ago");
      expect(calculateTimeAgoShort(fiveSecondsAgo, protoKey)).toBe("5s");
      expect(renderFormattedDate("2026-12-10", undefined, protoKey)).toBe("Dec 10, 2026");
      expect(renderFormattedDateWithoutYear("2026-12-10", protoKey)).toBe("Dec 10");
      expect(formatDateRange(new Date(2026, 11, 1), new Date(2026, 11, 10), protoKey)).toBe("Dec 01 - 10, 2026");
    }
  });

  it("rejects overflowing ISO-like dates such as 2025-02-30 instead of rolling over to Mar 02", () => {
    for (const invalidIso of [
      "2025-02-30",
      "2025-02-30T10:00:00.000Z",
      "2025-02-30 10:00:00",
      "2025-04-31",
      "+012025-02-30T10:00:00.000Z",
      "-002025-02-30T10:00:00.000Z",
      "2025-02-30t10:00:00z",
      "2025-02-30Z",
      "2025-02-30z",
    ]) {
      expect(calculateTimeAgo(invalidIso)).toBe("");
      expect(calculateTimeAgo(invalidIso, "zh-CN")).toBe("");
      expect(calculateTimeAgoShort(invalidIso)).toBe("");
      expect(calculateTimeAgoShort(invalidIso, "zh-CN")).toBe("");
      expect(renderFormattedDate(invalidIso)).toBeUndefined();
      expect(renderFormattedDate(invalidIso, "MMM dd, yyyy", "zh-CN")).toBeUndefined();
      expect(renderFormattedDateWithoutYear(invalidIso)).toBe("");
      expect(renderFormattedDateWithoutYear(invalidIso, "zh-CN")).toBe("");
    }

    const twoHoursAgoLowerIso = new Date(fixedNow.getTime() - 2 * 60 * 60 * 1000).toISOString().toLowerCase();
    expect(calculateTimeAgo(twoHoursAgoLowerIso)).toBe("about 2 hours ago");
    expect(calculateTimeAgoShort(twoHoursAgoLowerIso)).toBe("2h");
  });
});
