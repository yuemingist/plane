/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EInboxIssueSource, EInboxIssueStatus } from "@plane/types";
import type { IInboxIssueStore } from "@/store/inbox/inbox-issue.store";
// real locale files
import enCommon from "../../../packages/i18n/src/locales/en/common.json";
import enEmptyState from "../../../packages/i18n/src/locales/en/empty-state.json";
import enInbox from "../../../packages/i18n/src/locales/en/inbox.json";
import enNavigation from "../../../packages/i18n/src/locales/en/navigation.json";
import enPage from "../../../packages/i18n/src/locales/en/page.json";
import enProjectSettings from "../../../packages/i18n/src/locales/en/project-settings.json";
import enSettings from "../../../packages/i18n/src/locales/en/settings.json";
import enTemplate from "../../../packages/i18n/src/locales/en/template.json";
import enTour from "../../../packages/i18n/src/locales/en/tour.json";
import enWorkspace from "../../../packages/i18n/src/locales/en/workspace.json";
import zhCommon from "../../../packages/i18n/src/locales/zh-CN/common.json";
import zhEmptyState from "../../../packages/i18n/src/locales/zh-CN/empty-state.json";
import zhInbox from "../../../packages/i18n/src/locales/zh-CN/inbox.json";
import zhNavigation from "../../../packages/i18n/src/locales/zh-CN/navigation.json";
import zhPage from "../../../packages/i18n/src/locales/zh-CN/page.json";
import zhProjectSettings from "../../../packages/i18n/src/locales/zh-CN/project-settings.json";
import zhSettings from "../../../packages/i18n/src/locales/zh-CN/settings.json";
import zhTemplate from "../../../packages/i18n/src/locales/zh-CN/template.json";
import zhTour from "../../../packages/i18n/src/locales/zh-CN/tour.json";
import zhWorkspace from "../../../packages/i18n/src/locales/zh-CN/workspace.json";

const state = vi.hoisted(() => ({
  locale: "zh-CN" as "en" | "zh-CN",
  setPromiseToast: vi.fn(),
  setToast: vi.fn(),
  updateProject: vi.fn(async (..._args: unknown[]) => ({})),
  updateCurrentUser: vi.fn(async (..._args: unknown[]) => ({})),
  updateUserProfile: vi.fn(async (..._args: unknown[]) => ({})),
  updateDisplayMode: vi.fn(),
  toggleAppRail: vi.fn(),
}));

const dictionaries = {
  en: [
    enCommon,
    enEmptyState,
    enInbox,
    enNavigation,
    enPage,
    enProjectSettings,
    enSettings,
    enTemplate,
    enTour,
    enWorkspace,
  ],
  "zh-CN": [
    zhCommon,
    zhEmptyState,
    zhInbox,
    zhNavigation,
    zhPage,
    zhProjectSettings,
    zhSettings,
    zhTemplate,
    zhTour,
    zhWorkspace,
  ],
} as const;

function lookupTranslation(locale: "en" | "zh-CN", key: string, params?: Record<string, unknown>): string {
  const parts = key.split(".");
  for (const dict of dictionaries[locale]) {
    let cursor: unknown = dict;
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
  }
  return typeof params?.defaultValue === "string" ? params.defaultValue : key;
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
  SUPPORTED_LANGUAGES: [
    { label: "English", value: "en" },
    { label: "简体中文", value: "zh-CN" },
  ],
  getI18n: () => ({
    language: state.locale,
    t: (key: string, params?: Record<string, unknown>) => lookupTranslation(state.locale, key, params),
  }),
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ workspaceSlug: "team-alpha", projectId: "proj-1" }),
  usePathname: () => "/team-alpha/projects/proj-1/pages",
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children?: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("@plane/blocks/toast", () => ({
  setPromiseToast: (...args: unknown[]) => state.setPromiseToast(...args),
  setToast: (...args: unknown[]) => state.setToast(...args),
}));

vi.mock("@/hooks/store/use-project", () => ({
  useProject: () => ({
    getProjectById: () => ({ id: "proj-1", identifier: "PROJ", inbox_view: false }),
    updateProject: (...args: unknown[]) => state.updateProject(...args),
  }),
}));

vi.mock("@/hooks/store/user", () => ({
  useUser: () => ({
    data: { id: "user-1", user_timezone: "Asia/Shanghai" },
    updateCurrentUser: (...args: unknown[]) => state.updateCurrentUser(...args),
    userProfile: { data: { language: null, start_of_the_week: 1, calendar_show_weekends: null } },
  }),
  useUserProfile: () => ({
    data: { language: "zh-CN", start_of_the_week: 1, calendar_show_weekends: null },
    updateUserProfile: (...args: unknown[]) => state.updateUserProfile(...args),
  }),
}));

vi.mock("@/hooks/store/use-member", () => ({
  useMember: () => ({
    getUserDetails: () => ({ id: "user-1", display_name: "Ming", avatar_url: "" }),
  }),
}));

vi.mock("@/hooks/use-navigation-preferences", () => ({
  useAppRailPreferences: () => ({
    preferences: { displayMode: "icon_with_label" },
    updateDisplayMode: state.updateDisplayMode,
  }),
}));

vi.mock("@/lib/app-rail/context", () => ({
  useAppRailVisibility: () => ({
    isCollapsed: true,
    toggleAppRail: state.toggleAppRail,
  }),
}));

vi.mock("@/hooks/use-workspace-paths", () => ({
  useWorkspacePaths: () => ({
    isProjectsPath: true,
    isNotificationsPath: false,
  }),
}));

vi.mock("@/components/navigation/items-root", () => ({
  AppSidebarItemsRoot: () => <div data-testid="mock-rail-items" />,
}));

vi.mock("@/components/sidebar/sidebar-item", () => ({
  AppSidebarItem: ({ item }: { item: { label: string } }) => <div>{item.label}</div>,
}));

vi.mock("@/components/global/timezone-select", () => ({
  TimezoneSelect: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
    <button type="button" data-testid="mock-tz-select" onClick={() => onChange("UTC")}>
      {value}
    </button>
  ),
}));

vi.mock("@/components/settings/profile/content/pages/preferences/calendar-show-weekends-preference", () => ({
  CalendarShowWeekendsPreference: () => <div data-testid="mock-weekends-pref" />,
}));

vi.mock("@makeplane/propel/components/menu", () => ({
  MenuCheckboxItem: ({ label }: { label: string }) => (
    <div role="menuitemcheckbox" aria-checked={false}>
      {label}
    </div>
  ),
  MenuSeparator: () => <hr />,
  MenuSubmenu: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  MenuSubmenuTrigger: ({ label }: { label: string }) => <div>{label}</div>,
  MenuSubmenuContent: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  MenuSearch: ({ placeholder }: { placeholder?: string }) => <input placeholder={placeholder} />,
}));

vi.mock("@makeplane/propel/components/context-menu", () => ({
  ContextMenu: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  ContextMenuTrigger: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  ContextMenuContent: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
  ContextMenuItem: ({ label, onClick }: { label: string; onClick?: () => void }) => (
    <button type="button" onClick={onClick}>
      {label}
    </button>
  ),
  ContextMenuSeparator: () => <hr />,
}));

vi.mock("@/components/common/filters/date-filter-modal-context", () => ({
  useDateFilterModal: () => ({ openDateFilterModal: vi.fn() }),
}));

vi.mock("@makeplane/propel/components/tooltip", () => ({
  Tooltip: ({ label, children }: { label?: string; children?: React.ReactNode }) => (
    <div data-tooltip={label}>{children}</div>
  ),
}));

vi.mock("@/hooks/store/use-label", () => ({
  useLabel: () => ({ projectLabels: [] }),
}));

vi.mock("@/hooks/store/use-project-inbox", () => ({
  useProjectInbox: () => ({
    currentTab: "open",
    loader: "loaded",
    getIssueInboxByIssueId: () => ({
      id: "inbox-1",
      status: -2,
      issue: {
        id: "issue-1",
        sequence_id: 42,
        name: "Intake sample item",
        created_at: "2026-12-10T10:00:00.000Z",
        priority: "none",
        label_ids: [],
        created_by: "user-1",
      },
    }),
  }),
}));

vi.mock("@/hooks/use-platform-os", () => ({
  usePlatformOS: () => ({ isMobile: false }),
}));

vi.mock("@/hooks/store/use-issue-detail", () => ({
  useIssueDetail: () => ({
    removeIssue: vi.fn(),
    archiveIssue: vi.fn(),
  }),
}));

vi.mock("@/hooks/use-reload-confirmation", () => ({
  default: () => ({ setShowAlert: vi.fn() }),
}));

vi.mock("@/components/core/description-versions", () => ({
  DescriptionVersionsRoot: ({ entityInformation }: { entityInformation: { createdByDisplayName?: string } }) => (
    <div data-testid="mock-description-versions">{entityInformation.createdByDisplayName}</div>
  ),
}));

vi.mock("@/components/editor/rich-text/description-input", () => ({
  DescriptionInput: () => <div data-testid="mock-description-input" />,
}));

vi.mock("@/components/editor/rich-text/description-input/loader", () => ({
  DescriptionInputLoader: () => <div data-testid="mock-description-loader" />,
}));

vi.mock("@/components/issues/attachment", () => ({
  IssueAttachmentRoot: () => <div data-testid="mock-attachment-root" />,
}));

vi.mock("@/components/issues/issue-detail/issue-activity", () => ({
  IssueActivity: () => <div data-testid="mock-issue-activity" />,
}));

vi.mock("@/components/issues/issue-detail/reactions", () => ({
  IssueReaction: () => <div data-testid="mock-issue-reaction" />,
}));

vi.mock("@/components/issues/title-input", () => ({
  IssueTitleInput: () => <div data-testid="mock-title-input" />,
}));

vi.mock("@/components/inbox/content/issue-properties", () => ({
  InboxIssueContentProperties: () => <div data-testid="mock-inbox-issue-properties" />,
}));

const { ProjectFiltersSelection } = await import("@/components/project/dropdowns/filters/root");
const { CycleFiltersSelection } = await import("@/components/cycles/dropdowns/filters/root");
const { ModuleFiltersSelection } = await import("@/components/modules/dropdowns/filters/root");
const { PageFiltersSelection } = await import("@/components/pages/list/filters/root");
const { ViewFiltersSelection } = await import("@/components/views/filters/filter-selection");
const { PageTabNavigation } = await import("@/components/pages/list/tab-navigation");
const { ProjectSettingsFeatureControlItem } =
  await import("@/components/settings/project/content/feature-control-item");
const { AppRailRoot } = await import("@/components/navigation/app-rail-root");
const { withDockItems } = await import("@/components/navigation/app-rail-hoc");
const { ProfileSettingsLanguageAndTimezonePreferencesList } =
  await import("@/components/settings/profile/content/pages/preferences/language-and-timezone-list");
const { DeleteTemplateModal } = await import("@/components/settings/templates/delete-template-modal");
const { formatHistoryTimeAgo } = await import("@/components/settings/projects/workflows/change-history-panel");
const { InboxIssueListItem } = await import("@/components/inbox/sidebar/inbox-list-item");
const { DeleteInboxIssueModal } = await import("@/components/inbox/modals/delete-issue-modal");
const { InboxIssueMainContent } = await import("@/components/inbox/content/issue-root");

const noop = () => {};

describe("Step05 C-U03 global localization", () => {
  beforeEach(() => {
    if (typeof window !== "undefined" && typeof window.PointerEvent !== "function") {
      window.PointerEvent = window.MouseEvent as typeof PointerEvent;
    }
    state.locale = "zh-CN";
    state.setPromiseToast.mockReset();
    state.setToast.mockReset();
    state.updateProject.mockClear();
    state.updateCurrentUser.mockClear();
    state.updateUserProfile.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("unifies D1 Intake terminology to 收集 across zh-CN locales while keeping normal verb uses of 接收", () => {
    expect(zhProjectSettings.project_settings.features.intake.title).toBe("收集");
    expect(zhProjectSettings.project_settings.features.intake.short_title).toBe("收集");
    expect(zhProjectSettings.project_settings.features.intake.toggle_title).toBe("启用收集");
    expect(zhProjectSettings.project_settings.features.intake.intake_responsibility).toBe("收集责任");
    expect(zhProjectSettings.project_settings.features.intake.intake_sources).toBe("收集来源");
    expect(zhProjectSettings.project_settings.features.intake.form.toasts.success_create).toBe("收集表单已成功创建");
    expect(zhEmptyState.project_empty_state.intake_sidebar.title).toBe("记录收集请求");
    expect(zhEmptyState.project_empty_state.intake_sidebar.cta_primary).toBe("创建收集请求");
    expect(zhEmptyState.project_empty_state.intake_main.title).toBe("选择一个收集工作项以查看其详细信息");
    expect(zhEmptyState.workspace_empty_state.analytics_no_intake.title).toContain("设置收集");
    expect(zhTour.product_tour.intake.step_zero.title).toBe("使用收集简化请求");
    expect(zhTour.product_tour.intake.step_one.title).toBe("打开/关闭收集请求");
    expect(zhWorkspace.workspace_analytics.intake_trends).toBe("收集趋势");
    expect(zhInbox.inbox_issue.label).toBe("收集");
    expect(zhNavigation.sidebar.intake).toBe("收集");

    // Normal verb semantics remain untouched
    expect(zhProjectSettings.project_settings.members.project_subscribers_description).toContain("接收该项目通知");
    expect(zhSettings.account_settings.profile.change_email_modal.description).toContain("接收验证链接");
    expect(zhSettings.account_settings.notifications.description).toContain("接收通知");
  });

  it("localizes project/cycle/module/page/view filter panels in zh-CN and switches back to English", () => {
    const { rerender } = render(
      <div>
        <ProjectFiltersSelection
          displayFilters={{}}
          filters={{}}
          handleFiltersUpdate={noop}
          handleDisplayFiltersUpdate={noop}
          memberIds={["user-1"]}
        />
        <CycleFiltersSelection filters={{}} handleFiltersUpdate={noop} />
        <ModuleFiltersSelection
          displayFilters={{}}
          filters={{}}
          handleDisplayFiltersUpdate={noop}
          handleFiltersUpdate={noop}
          memberIds={["user-1"]}
        />
        <PageFiltersSelection
          filters={{ searchQuery: "", sortKey: "name", sortBy: "asc", filters: {} }}
          handleFiltersUpdate={noop}
          memberIds={["user-1"]}
        />
        <ViewFiltersSelection
          filters={{ searchQuery: "", sortKey: "name", sortBy: "asc", filters: {} }}
          handleFiltersUpdate={noop}
          memberIds={["user-1"]}
        />
      </div>
    );

    expect(screen.getByText("我的项目")).toBeTruthy();
    expect(screen.getByText("访问权限")).toBeTruthy();
    expect(screen.getAllByText("负责人").length).toBeGreaterThan(0);
    expect(screen.getAllByText("成员").length).toBeGreaterThan(0);
    expect(screen.getAllByText("创建日期").length).toBeGreaterThan(0);
    expect(screen.getByText("周期状态")).toBeTruthy();
    expect(screen.getAllByText("开始日期").length).toBeGreaterThan(0);
    expect(screen.getAllByText("截止日期").length).toBeGreaterThan(0);
    expect(screen.getAllByText("收藏").length).toBeGreaterThan(0);
    expect(screen.getByText("状态")).toBeTruthy();
    expect(screen.getAllByText("创建者").length).toBeGreaterThan(0);
    expect(screen.getAllByText("自定义").length).toBeGreaterThan(0);

    state.locale = "en";
    rerender(
      <div>
        <ProjectFiltersSelection
          displayFilters={{}}
          filters={{}}
          handleFiltersUpdate={noop}
          handleDisplayFiltersUpdate={noop}
          memberIds={["user-1"]}
        />
      </div>
    );
    expect(screen.getByText("My projects")).toBeTruthy();
    expect(screen.getByText("Access")).toBeTruthy();
    expect(screen.getByText("Created date")).toBeTruthy();
  });

  it("localizes Pages list tabs, App Rail, Preferences, feature toggle toast, and template confirmation modal", async () => {
    const DockConsumer = withDockItems(({ dockItems }) => (
      <div>
        {dockItems.map((d) => (
          <span key={d.label}>{d.label}</span>
        ))}
      </div>
    ));

    const { unmount } = render(
      <MemoryRouter>
        <PageTabNavigation workspaceSlug="team-alpha" projectId="proj-1" pageType="public" />
        <AppRailRoot />
        <DockConsumer />
        <ProfileSettingsLanguageAndTimezonePreferencesList />
        <ProjectSettingsFeatureControlItem
          projectId="proj-1"
          featureProperty="inbox_view"
          title="收集"
          value={false}
          workspaceSlug="team-alpha"
        />
      </MemoryRouter>
    );

    // Pages tabs
    expect(screen.getByText("公开")).toBeTruthy();
    expect(screen.getByText("私有")).toBeTruthy();
    expect(screen.getByText("已归档")).toBeTruthy();

    // App Rail & dock item
    expect(screen.getByText("设置")).toBeTruthy();
    expect(screen.getByText("项目")).toBeTruthy();
    expect(screen.getByText("仅图标")).toBeTruthy();
    expect(screen.getByText("图标与名称")).toBeTruthy();
    expect(screen.getByText("固定应用导航栏")).toBeTruthy();

    // Preferences
    expect(screen.getByText("每周起始日")).toBeTruthy();
    expect(screen.getByText("选择语言")).toBeTruthy();
    fireEvent.click(screen.getByTestId("mock-tz-select"));
    await vi.waitFor(() =>
      expect(state.setToast).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "success",
          title: "成功！",
          message: "时区更新成功",
        })
      )
    );

    // Feature toggle toast uses i18n keys
    fireEvent.click(screen.getByRole("switch", { name: "收集" }));
    expect(state.setPromiseToast).toHaveBeenCalledWith(
      expect.any(Promise),
      expect.objectContaining({
        loading: "正在更新项目功能...",
        success: expect.objectContaining({ title: "成功！" }),
        error: expect.objectContaining({ title: "错误！" }),
      })
    );
    const toastOpts = state.setPromiseToast.mock.calls[0][1] as {
      success: { message: () => string };
      error: { message: () => string };
    };
    expect(toastOpts.success.message()).toBe("项目功能更新成功。");
    expect(toastOpts.error.message()).toBe("更新项目功能时出现错误。请重试。");

    // Template delete confirmation renders real Chinese text instead of raw i18n keys
    unmount();
    render(<DeleteTemplateModal isOpen templateName="Sprint" onClose={() => {}} onConfirm={async () => {}} />);
    expect(screen.getByText("删除模板")).toBeTruthy();
    expect(screen.getByText("删除模板不会影响已基于此模板创建的页面或项目。")).toBeTruthy();
  });

  it("formats workflow history relative time in zh-CN and switches back to English", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-10T12:00:00.000Z"));
    const twoHoursAgo = "2026-12-10T10:00:00.000Z";

    expect(formatHistoryTimeAgo(twoHoursAgo, "zh-CN")).toBe("大约 2 小时前");
    expect(formatHistoryTimeAgo(twoHoursAgo, "en")).toBe("about 2 hours ago");
  });

  it("localizes Inbox list item dates, delete confirmation warning, and Intake Form user label", () => {
    const inboxIssueStore = {
      status: EInboxIssueStatus.PENDING,
      source: EInboxIssueSource.FORMS,
      issue: {
        id: "issue-1",
        project_id: "proj-1",
        sequence_id: 42,
        name: "Intake sample item",
        description_html: "<p>hello</p>",
        created_at: "2026-12-10T10:00:00.000Z",
        created_by: "user-1",
      },
      updateIssue: vi.fn(),
    } as unknown as IInboxIssueStore;

    const { unmount, container } = render(
      <div>
        <InboxIssueListItem
          workspaceSlug="team-alpha"
          projectId="proj-1"
          projectIdentifier="PROJ"
          inboxIssueId="inbox-1"
          setIsMobileSidebar={noop}
        />
        <DeleteInboxIssueModal
          isOpen
          data={{ id: "issue-1", project_id: "proj-1", sequence_id: 42 }}
          onClose={noop}
          onSubmit={async () => {}}
        />
        <InboxIssueMainContent
          workspaceSlug="team-alpha"
          projectId="proj-1"
          inboxIssue={inboxIssueStore}
          isEditable
          isSubmitting="saved"
          setIsSubmitting={noop}
        />
      </div>
    );

    expect(screen.getByText("12月 10, 2026")).toBeTruthy();
    expect(container.querySelector('[data-tooltip="创建于 12月 10, 2026"]')).toBeTruthy();
    expect(screen.getByText(/此工作项仅会从收集中删除，且此操作不可撤销。/)).toBeTruthy();
    expect(screen.getByText(/您确定要删除工作项/)).toBeTruthy();
    expect(screen.getByTestId("mock-description-versions").textContent).toBe("收集表单用户");

    unmount();
    state.locale = "en";
    const { container: enContainer } = render(
      <div>
        <InboxIssueListItem
          workspaceSlug="team-alpha"
          projectId="proj-1"
          projectIdentifier="PROJ"
          inboxIssueId="inbox-1"
          setIsMobileSidebar={noop}
        />
        <DeleteInboxIssueModal
          isOpen
          data={{ id: "issue-1", project_id: "proj-1", sequence_id: 42 }}
          onClose={noop}
          onSubmit={async () => {}}
        />
        <InboxIssueMainContent
          workspaceSlug="team-alpha"
          projectId="proj-1"
          inboxIssue={inboxIssueStore}
          isEditable
          isSubmitting="saved"
          setIsSubmitting={noop}
        />
      </div>
    );

    expect(screen.getByText("Dec 10, 2026")).toBeTruthy();
    expect(enContainer.querySelector('[data-tooltip="Created on Dec 10, 2026"]')).toBeTruthy();
    expect(
      screen.getByText(/The work item will only be deleted from the intake and this action cannot be undone\./)
    ).toBeTruthy();
    expect(screen.getByTestId("mock-description-versions").textContent).toBe("Intake Form user");
  });
});
