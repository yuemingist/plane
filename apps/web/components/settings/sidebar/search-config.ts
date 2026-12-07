/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

export type TSettingsSearchScope = "workspace" | "project" | "profile";

export type TSettingsSearchCategoryInput<TItem extends { key: string; i18n_label: string }> = {
  category: string;
  label: string;
  items: TItem[];
};

const COMMON_SETTINGS_SEARCH_ALIASES: Record<string, readonly string[]> = {
  "billing-and-plans": [
    "billing",
    "plans",
    "billing & plans",
    "subscription",
    "invoice",
    "payment",
    "账单",
    "计划",
    "账单与计划",
    "订阅",
    "套餐",
    "付费",
  ],
  export: ["export", "exports", "csv", "excel", "xlsx", "json", "download", "导出", "数据导出"],
  webhooks: ["webhook", "webhooks", "callback", "events", "回调", "网络钩子"],
  templates: [
    "template",
    "templates",
    "page templates",
    "project templates",
    "work item templates",
    "模板",
    "页面模板",
    "项目模板",
    "工作项模板",
  ],
  features_cycles: ["cycles", "cycle", "sprint", "iteration", "auto-schedule", "周期", "迭代", "冲刺"],
  features_modules: ["modules", "module", "epic", "模块", "功能模块"],
  features_views: ["views", "view", "saved views", "filters", "视图", "筛选视图"],
  features_pages: ["pages", "page", "wiki", "docs", "notes", "页面", "文档", "知识库", "笔记"],
  features_intake: ["intake", "triage", "forms", "收集", "接收", "收集箱", "分诊", "表单"],
  features_time_tracking: ["time tracking", "worklog", "timelog", "hours", "时间跟踪", "工时", "工时记录", "工作日志"],
  work_item_types: [
    "work item types",
    "issue types",
    "custom properties",
    "properties",
    "工作项类型",
    "自定义属性",
    "属性",
  ],
  issue_templates: ["work item templates", "issue templates", "templates", "工作项模板", "模板"],
  states: ["states", "state", "status", "状态", "工作流状态"],
  workflows: ["workflows", "workflow", "transitions", "工作流", "流转", "状态流转"],
  automations: [
    "automations",
    "automation",
    "auto-archive",
    "auto-close",
    "auto-remind",
    "auto-reminders",
    "rules",
    "自动化",
    "自动归档",
    "自动关闭",
    "自动提醒",
    "规则",
  ],
  recurring_work_items: [
    "recurring work items",
    "recurring",
    "repeat",
    "schedule",
    "重复工作项",
    "定期",
    "周期任务",
    "自动重复",
  ],
  sla: ["sla", "service level agreement", "response time", "resolution time", "服务级别协议", "响应时限", "解决时限"],
  labels: ["labels", "label", "tags", "标签"],
  estimates: ["estimates", "estimate", "story points", "points", "估算", "故事点", "点数"],
  preferences: ["preferences", "theme", "language", "timezone", "dark mode", "偏好设置", "主题", "语言", "时区"],
  notifications: ["notifications", "email notifications", "alerts", "通知", "邮件通知", "提醒"],
  security: ["security", "password", "2fa", "sessions", "安全", "密码"],
  "api-tokens": ["api tokens", "personal access tokens", "tokens", "pat", "api key", "个人访问令牌", "令牌", "密钥"],
};

const SCOPED_SETTINGS_SEARCH_ALIASES: Record<TSettingsSearchScope, Record<string, readonly string[]>> = {
  workspace: {
    general: ["general", "workspace", "name", "logo", "timezone", "delete workspace", "常规", "通用", "工作区", "时区"],
    members: ["members", "invite", "users", "roles", "permissions", "成员", "邀请", "用户", "角色", "权限"],
  },
  project: {
    general: [
      "general",
      "project",
      "identifier",
      "timezone",
      "archive",
      "delete project",
      "常规",
      "通用",
      "项目",
      "标识",
      "归档",
    ],
    members: [
      "members",
      "project lead",
      "default assignee",
      "subscribers",
      "guest",
      "invite",
      "成员",
      "负责人",
      "访客",
      "邀请",
    ],
  },
  profile: {
    general: ["profile", "account", "avatar", "email", "name", "个人资料", "账号", "头像", "邮箱"],
  },
};

const SETTINGS_CATEGORY_ALIASES: Record<string, readonly string[]> = {
  "common.administration": ["administration", "admin", "管理"],
  "common.features": ["features", "功能"],
  "common.developer": ["developer", "dev", "开发者"],
  "common.general": ["general", "常规", "通用"],
  "common.work_structure": ["work structure", "工作结构"],
  "common.execution": ["execution", "执行"],
  "common.your_profile": ["your profile", "profile", "您的个人资料", "个人资料"],
};

export function normalizeSettingsSearchText(value: string): string {
  return value
    .replace(/\u3000/g, " ")
    .trim()
    .replace(/\s+/g, " ")
    .toLocaleLowerCase();
}

export function getSettingsSearchAliases(itemKey: string, scope?: TSettingsSearchScope): readonly string[] {
  const common = COMMON_SETTINGS_SEARCH_ALIASES[itemKey] ?? [];
  const scoped = scope ? (SCOPED_SETTINGS_SEARCH_ALIASES[scope]?.[itemKey] ?? []) : [];
  return scoped.length > 0 ? [...scoped, ...common] : common;
}

export function filterSettingsCategories<TItem extends { key: string; i18n_label: string }>(params: {
  categories: readonly TSettingsSearchCategoryInput<TItem>[];
  query: string;
  t: (key: string) => string;
  scope?: TSettingsSearchScope;
}): TSettingsSearchCategoryInput<TItem>[] {
  const { categories, query, t, scope } = params;
  const nonEmptyCategories = categories.filter((category) => category.items.length > 0);
  const normalizedQuery = normalizeSettingsSearchText(query);

  if (!normalizedQuery) {
    return nonEmptyCategories;
  }

  const tokens = normalizedQuery.split(" ").filter(Boolean);
  const filteredCategories: TSettingsSearchCategoryInput<TItem>[] = [];

  for (const category of nonEmptyCategories) {
    const categoryLabel = t(category.label);
    const categoryAliases = SETTINGS_CATEGORY_ALIASES[category.label] ?? [];

    const matchingItems = category.items.filter((item) => {
      const searchableTexts = [
        t(item.i18n_label),
        categoryLabel,
        ...getSettingsSearchAliases(item.key, scope),
        ...categoryAliases,
      ]
        .map(normalizeSettingsSearchText)
        .filter(Boolean);

      if (searchableTexts.some((text) => text.includes(normalizedQuery))) {
        return true;
      }

      return tokens.every((token) => searchableTexts.some((text) => text.includes(token)));
    });

    if (matchingItems.length > 0) {
      filteredCategories.push({
        category: category.category,
        label: category.label,
        items: matchingItems,
      });
    }
  }

  return filteredCategories;
}
