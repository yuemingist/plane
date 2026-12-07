/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { LANGUAGE_STORAGE_KEY, useTranslation } from "@plane/i18n";
import type { TPublishedViewPriority, TPublishedViewStateGroup } from "@/services/published-view.service";

export type TPublishedViewLocale = "en" | "zh-CN" | "zh-TW";

export interface IPublishedViewStrings {
  untitledView: string;
  readOnlyBadge: string;
  publishedAtPrefix: string;
  switchToDarkTheme: string;
  switchToLightTheme: string;
  filtersRedactedNotice: string;
  snapshotFiltersLabel: string;
  searchPlaceholder: string;
  clearSearchAriaLabel: string;
  stateGroupLabel: string;
  priorityLabel: string;
  allStateGroups: string;
  allPriorities: string;
  resetFilters: string;
  localFilterScopeHint: (loadedCount: number) => string;
  localFilterMatchCount: (filteredCount: number, loadedCount: number) => string;
  columnKey: string;
  columnWorkItem: string;
  columnState: string;
  columnPriority: string;
  columnDates: string;
  startDatePrefix: string;
  targetDatePrefix: string;
  emptyDate: string;
  loadedCountLabel: (loadedCount: number, totalResults: number | null) => string;
  loadMore: string;
  loadingMore: string;
  loadMoreError: string;
  retry: string;
  emptySnapshotTitle: string;
  emptySnapshotDescription: string;
  noFilterMatchesTitle: string;
  noFilterMatchesDescription: string;
  noFilterMatchesWithMoreDescription: string;
  clearFilters: string;
  notFoundTitle: string;
  notFoundDescription: string;
  serverErrorTitle: string;
  serverErrorDescription: string;
  stateGroups: Record<TPublishedViewStateGroup, string>;
  priorities: Record<TPublishedViewPriority, string>;
}

const EN_STRINGS: IPublishedViewStrings = {
  untitledView: "Untitled view",
  readOnlyBadge: "Read-only snapshot",
  publishedAtPrefix: "Published at",
  switchToDarkTheme: "Switch to dark theme",
  switchToLightTheme: "Switch to light theme",
  filtersRedactedNotice:
    "Some internal filter conditions are hidden. Showing the work item snapshot frozen at publish time.",
  snapshotFiltersLabel: "Snapshot filters",
  searchPlaceholder: "Filter loaded items by title or ID (e.g. PROJ-12)",
  clearSearchAriaLabel: "Clear search",
  stateGroupLabel: "State group",
  priorityLabel: "Priority",
  allStateGroups: "All state groups",
  allPriorities: "All priorities",
  resetFilters: "Reset",
  localFilterScopeHint: (loadedCount) => `Filters apply to loaded items (${loadedCount} loaded)`,
  localFilterMatchCount: (filteredCount, loadedCount) =>
    `${filteredCount} of ${loadedCount} loaded items shown (filters apply to loaded items)`,
  columnKey: "ID",
  columnWorkItem: "Work item",
  columnState: "State",
  columnPriority: "Priority",
  columnDates: "Dates",
  startDatePrefix: "Start",
  targetDatePrefix: "Due",
  emptyDate: "—",
  loadedCountLabel: (loadedCount, totalResults) =>
    totalResults !== null ? `Showing ${loadedCount} of ${totalResults} items` : `Showing ${loadedCount} items`,
  loadMore: "Load more",
  loadingMore: "Loading...",
  loadMoreError: "Failed to load more items.",
  retry: "Retry",
  emptySnapshotTitle: "No work items in this public view",
  emptySnapshotDescription: "This public view snapshot currently contains no work items.",
  noFilterMatchesTitle: "No work items match the current filters",
  noFilterMatchesDescription: "Try adjusting your search or clearing the active filters.",
  noFilterMatchesWithMoreDescription:
    "No loaded items match the current filters. Matching items may be on later pages—you can load more items below or clear the filters.",
  clearFilters: "Clear filters",
  notFoundTitle: "This public view link is invalid or has been unpublished",
  notFoundDescription: "The link may have been revoked, set to private, or removed.",
  serverErrorTitle: "Unable to load public view",
  serverErrorDescription: "Something went wrong while fetching this snapshot. Please try again.",
  stateGroups: {
    backlog: "Backlog",
    unstarted: "Unstarted",
    started: "Started",
    completed: "Completed",
    cancelled: "Cancelled",
  },
  priorities: {
    urgent: "Urgent",
    high: "High",
    medium: "Medium",
    low: "Low",
    none: "None",
  },
};

const ZH_CN_STRINGS: IPublishedViewStrings = {
  untitledView: "未命名视图",
  readOnlyBadge: "只读快照",
  publishedAtPrefix: "发布于",
  switchToDarkTheme: "切换为深色主题",
  switchToLightTheme: "切换为浅色主题",
  filtersRedactedNotice: "部分内部筛选条件已隐去，当前展示发布时刻冻结的工作项快照。",
  snapshotFiltersLabel: "快照筛选",
  searchPlaceholder: "按标题或编号筛选已加载工作项（如 PROJ-12）",
  clearSearchAriaLabel: "清空搜索",
  stateGroupLabel: "状态组",
  priorityLabel: "优先级",
  allStateGroups: "全部状态组",
  allPriorities: "全部优先级",
  resetFilters: "重置",
  localFilterScopeHint: (loadedCount) => `筛选作用于已加载项（当前已加载 ${loadedCount} 条）`,
  localFilterMatchCount: (filteredCount, loadedCount) =>
    `已加载 ${loadedCount} 条中匹配 ${filteredCount} 条（筛选作用于已加载项）`,
  columnKey: "编号",
  columnWorkItem: "工作项",
  columnState: "状态",
  columnPriority: "优先级",
  columnDates: "日期",
  startDatePrefix: "开始",
  targetDatePrefix: "截止",
  emptyDate: "—",
  loadedCountLabel: (loadedCount, totalResults) =>
    totalResults !== null ? `已显示 ${loadedCount} / ${totalResults} 条` : `已显示 ${loadedCount} 条`,
  loadMore: "加载更多",
  loadingMore: "加载中...",
  loadMoreError: "加载更多工作项失败。",
  retry: "重试",
  emptySnapshotTitle: "此公开视图当前没有工作项",
  emptySnapshotDescription: "该视图在发布快照时不包含任何符合条件的工作项。",
  noFilterMatchesTitle: "没有符合当前筛选条件的工作项",
  noFilterMatchesDescription: "请尝试调整关键词或清除筛选条件。",
  noFilterMatchesWithMoreDescription:
    "当前已加载项中没有符合筛选条件的工作项。匹配项可能位于尚未加载的下一页，您可以点击下方「加载更多」继续加载或清除筛选。",
  clearFilters: "清除筛选",
  notFoundTitle: "该公开视图链接无效或已取消发布",
  notFoundDescription: "链接可能已被撤销、视图已设为私有或已被删除。",
  serverErrorTitle: "暂时无法加载公开视图",
  serverErrorDescription: "获取快照数据时发生异常，请稍后重试。",
  stateGroups: {
    backlog: "Backlog",
    unstarted: "未开始",
    started: "进行中",
    completed: "已完成",
    cancelled: "已取消",
  },
  priorities: {
    urgent: "紧急",
    high: "高",
    medium: "中",
    low: "低",
    none: "无",
  },
};

const ZH_TW_STRINGS: IPublishedViewStrings = {
  ...ZH_CN_STRINGS,
  untitledView: "未命名檢視",
  readOnlyBadge: "唯讀快照",
  publishedAtPrefix: "發佈於",
  switchToDarkTheme: "切換為深色主題",
  switchToLightTheme: "切換為淺色主題",
  filtersRedactedNotice: "部分內部篩選條件已隱藏，目前顯示發佈時刻凍結的工作項快照。",
  snapshotFiltersLabel: "快照篩選",
  searchPlaceholder: "依標題或編號篩選已載入工作項（如 PROJ-12）",
  clearSearchAriaLabel: "清空搜尋",
  stateGroupLabel: "狀態組",
  priorityLabel: "優先順序",
  allStateGroups: "全部狀態組",
  allPriorities: "全部優先順序",
  resetFilters: "重設",
  localFilterScopeHint: (loadedCount) => `篩選作用於已載入項目（目前已載入 ${loadedCount} 筆）`,
  localFilterMatchCount: (filteredCount, loadedCount) =>
    `已載入 ${loadedCount} 筆中符合 ${filteredCount} 筆（篩選作用於已載入項目）`,
  columnKey: "編號",
  columnWorkItem: "工作項",
  columnState: "狀態",
  columnPriority: "優先順序",
  columnDates: "日期",
  startDatePrefix: "開始",
  targetDatePrefix: "截止",
  loadedCountLabel: (loadedCount, totalResults) =>
    totalResults !== null ? `已顯示 ${loadedCount} / ${totalResults} 筆` : `已顯示 ${loadedCount} 筆`,
  loadMore: "載入更多",
  loadingMore: "載入中...",
  loadMoreError: "載入更多工作項失敗。",
  retry: "重試",
  emptySnapshotTitle: "此公開檢視目前沒有工作項",
  emptySnapshotDescription: "該檢視在發佈快照時不包含任何符合條件的工作項。",
  noFilterMatchesTitle: "沒有符合目前篩選條件的工作項",
  noFilterMatchesDescription: "請嘗試調整關鍵字或清除篩選條件。",
  noFilterMatchesWithMoreDescription:
    "目前已載入項目中沒有符合篩選條件的工作項。符合項目可能位於尚未載入的下一頁，您可以點擊下方「載入更多」繼續載入或清除篩選。",
  clearFilters: "清除篩選",
  notFoundTitle: "此公開檢視連結無效或已取消發佈",
  notFoundDescription: "連結可能已被撤銷、檢視已設為私人或已被刪除。",
  serverErrorTitle: "暫時無法載入公開檢視",
  serverErrorDescription: "取得快照資料時發生異常，請稍後重試。",
  stateGroups: {
    backlog: "Backlog",
    unstarted: "未開始",
    started: "進行中",
    completed: "已完成",
    cancelled: "已取消",
  },
  priorities: {
    urgent: "緊急",
    high: "高",
    medium: "中",
    low: "低",
    none: "無",
  },
};

const DICTIONARIES: Record<TPublishedViewLocale, IPublishedViewStrings> = {
  en: EN_STRINGS,
  "zh-CN": ZH_CN_STRINGS,
  "zh-TW": ZH_TW_STRINGS,
};

export function normalizePublishedViewLocale(locale: string | null | undefined): TPublishedViewLocale {
  if (!locale) return "en";
  const lower = locale.toLowerCase();
  if (lower === "zh-tw" || lower === "zh-hk" || lower.startsWith("zh-hant")) return "zh-TW";
  if (lower === "zh" || lower === "zh-cn" || lower.startsWith("zh-hans") || lower.startsWith("zh-")) return "zh-CN";
  return "en";
}

export function usePublishedViewStrings(): { locale: TPublishedViewLocale; strings: IPublishedViewStrings } {
  const { currentLocale } = useTranslation();
  const [browserLocale, setBrowserLocale] = useState<TPublishedViewLocale | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const storedLanguage =
      typeof window.localStorage?.getItem === "function" ? window.localStorage.getItem(LANGUAGE_STORAGE_KEY) : null;
    if (storedLanguage) {
      setBrowserLocale(null);
      return;
    }
    const navLocale = navigator.languages?.[0] ?? navigator.language;
    setBrowserLocale(normalizePublishedViewLocale(navLocale));
  }, [currentLocale]);

  const resolvedLocale =
    currentLocale && currentLocale !== "en"
      ? normalizePublishedViewLocale(currentLocale)
      : (browserLocale ?? normalizePublishedViewLocale(currentLocale));

  return {
    locale: resolvedLocale,
    strings: DICTIONARIES[resolvedLocale],
  };
}
