/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { isEmpty, update, set } from "lodash-es";
import { action, makeObservable, observable, runInAction } from "mobx";
import { computedFn } from "mobx-utils";
// plane imports
import type { TNotificationTab } from "@plane/constants";
import {
  ENotificationTab,
  ENotificationLoader,
  ENotificationOrderBy,
  ENotificationQueryParamType,
  ENotificationEntityFilter,
  ENotificationFilterType,
} from "@plane/constants";
import type {
  TNotification,
  TNotificationFilter,
  TNotificationInboxDefaultView,
  TNotificationInboxOrderBy,
  TNotificationLite,
  TNotificationPaginatedInfo,
  TNotificationPaginatedInfoQueryParams,
  TUnreadNotificationsCount,
} from "@plane/types";
// services
import workspaceNotificationService from "@/services/workspace-notification.service";
// store
import type { INotification } from "@/store/notifications/notification";
import { Notification } from "@/store/notifications/notification";
import type { CoreRootStore } from "@/store/root.store";
import {
  createDefaultInboxFilters,
  isAbortError,
  normalizeInboxFilters,
  resolveInitialInboxView,
} from "./inbox-view.utils";

type TNotificationLoader = ENotificationLoader | undefined;
type TNotificationQueryParamType = ENotificationQueryParamType;

export type TNotificationPaginationOwner = {
  workspaceSlug: string;
  initSeq: number;
  listSessionId: number;
  filterKey: string;
  nextCursor: string | undefined;
};

export interface IWorkspaceNotificationStore {
  // observables
  loader: TNotificationLoader;
  unreadNotificationsCount: TUnreadNotificationsCount;
  notifications: Record<string, INotification>; // notification_id -> notification
  orderedNotificationIds: string[];
  currentNotificationTab: TNotificationTab;
  currentSelectedNotificationId: string | undefined;
  paginationInfo: Omit<TNotificationPaginatedInfo, "results"> | undefined;
  paginationOwner: TNotificationPaginationOwner | undefined;
  filters: TNotificationFilter;
  orderBy: TNotificationInboxOrderBy;
  searchQuery: string;
  isSearchInputOpen: boolean;
  defaultView: TNotificationInboxDefaultView | undefined;
  isSavingDefaultView: boolean;
  activeWorkspaceSlug: string | undefined;
  inboxSessionSeq: number;
  activeListSessionId: number;
  // computed functions
  notificationIdsByWorkspaceId: (workspaceId: string) => string[] | undefined;
  notificationLiteByNotificationId: (notificationId: string | undefined) => TNotificationLite;
  // helper actions
  mutateNotifications: (notifications: TNotification[]) => void;
  updateFilters: <T extends keyof TNotificationFilter>(key: T, value: TNotificationFilter[T]) => void;
  updateBulkFilters: (filters: Partial<TNotificationFilter>) => void;
  // actions
  cancelPendingRequests: () => void;
  resetForWorkspace: (workspaceSlug?: string) => void;
  initializeWorkspaceInbox: (
    workspaceSlug: string,
    urlSearchParams?: URLSearchParams | null
  ) => Promise<TNotificationPaginatedInfo | undefined>;
  setCurrentNotificationTab: (tab: TNotificationTab) => void;
  setCurrentSelectedNotificationId: (notificationId: string | undefined) => void;
  setOrderBy: (orderBy: TNotificationInboxOrderBy) => void;
  setSearchQuery: (searchQuery: string) => void;
  setSearchInputOpen: (isOpen: boolean) => void;
  clearSearchAndFilters: () => void;
  setUnreadNotificationsCount: (type: "increment" | "decrement", newCount?: number) => void;
  getUnreadNotificationsCount: (workspaceSlug: string) => Promise<TUnreadNotificationsCount | undefined>;
  getNotifications: (
    workspaceSlug: string,
    loader?: TNotificationLoader,
    queryCursorType?: TNotificationQueryParamType,
    expectedCursor?: string,
    expectedListSessionId?: number
  ) => Promise<TNotificationPaginatedInfo | undefined>;
  markAllNotificationsAsRead: (workspaceSlug: string) => Promise<void>;
  setDefaultTabPreference: (
    workspaceSlug: string,
    tab: TNotificationTab
  ) => Promise<TNotificationInboxDefaultView | undefined>;
  saveCurrentAsDefaultView: (workspaceSlug: string) => Promise<TNotificationInboxDefaultView | undefined>;
  resetDefaultView: (workspaceSlug: string) => Promise<TNotificationInboxDefaultView | undefined>;
}

export class WorkspaceNotificationStore implements IWorkspaceNotificationStore {
  // constants
  paginatedCount = 300;
  // observables
  loader: TNotificationLoader = undefined;
  unreadNotificationsCount: TUnreadNotificationsCount = {
    total_unread_notifications_count: 0,
    mention_unread_notifications_count: 0,
  };
  notifications: Record<string, INotification> = {};
  orderedNotificationIds: string[] = [];
  currentNotificationTab: TNotificationTab = ENotificationTab.ALL;
  currentSelectedNotificationId: string | undefined = undefined;
  paginationInfo: Omit<TNotificationPaginatedInfo, "results"> | undefined = undefined;
  filters: TNotificationFilter = createDefaultInboxFilters();
  orderBy: TNotificationInboxOrderBy = ENotificationOrderBy.NEWEST_FIRST;
  searchQuery = "";
  isSearchInputOpen = false;
  defaultView: TNotificationInboxDefaultView | undefined = undefined;
  isSavingDefaultView = false;
  activeWorkspaceSlug: string | undefined = undefined;
  inboxSessionSeq = 0;
  activeListSessionId = 0;

  private activeListAbortController: AbortController | null = null;
  private activeDefaultViewAbortController: AbortController | null = null;
  private latestRequestSeq = 0;
  private latestPreferenceSeq = 0;
  private inFlightListQueryType: TNotificationQueryParamType | undefined = undefined;
  paginationOwner: TNotificationPaginationOwner | undefined = undefined;

  constructor(protected store: CoreRootStore) {
    makeObservable(this, {
      // observables
      loader: observable.ref,
      unreadNotificationsCount: observable,
      notifications: observable,
      orderedNotificationIds: observable.ref,
      currentNotificationTab: observable.ref,
      currentSelectedNotificationId: observable,
      paginationInfo: observable,
      paginationOwner: observable.ref,
      filters: observable,
      orderBy: observable.ref,
      searchQuery: observable.ref,
      isSearchInputOpen: observable.ref,
      defaultView: observable,
      isSavingDefaultView: observable.ref,
      activeWorkspaceSlug: observable.ref,
      inboxSessionSeq: observable.ref,
      activeListSessionId: observable.ref,
      // helper actions
      cancelPendingRequests: action,
      resetForWorkspace: action,
      initializeWorkspaceInbox: action,
      setCurrentNotificationTab: action,
      setCurrentSelectedNotificationId: action,
      setOrderBy: action,
      setSearchQuery: action,
      setSearchInputOpen: action,
      clearSearchAndFilters: action,
      setUnreadNotificationsCount: action,
      mutateNotifications: action,
      updateFilters: action,
      updateBulkFilters: action,
      // actions
      getUnreadNotificationsCount: action,
      getNotifications: action,
      markAllNotificationsAsRead: action,
      setDefaultTabPreference: action,
      saveCurrentAsDefaultView: action,
      resetDefaultView: action,
    });
  }

  // computed functions
  /**
   * @description get notification ids by workspace id, preserving server order
   * @param { string } workspaceId
   */
  notificationIdsByWorkspaceId = computedFn((workspaceId: string) => {
    if (!workspaceId || isEmpty(this.notifications)) return undefined;

    const orderedNotifications = this.orderedNotificationIds
      .map((id) => this.notifications[id])
      .filter((n): n is INotification => Boolean(n));

    const sourceList = orderedNotifications.length > 0 ? orderedNotifications : Object.values(this.notifications || []);

    return sourceList
      .filter((n) => n.workspace === workspaceId)
      .filter((n) => {
        if (this.filters.entity === ENotificationEntityFilter.PAGE) return n.entity_name === "page";
        if (this.filters.entity === ENotificationEntityFilter.ISSUE) return n.entity_name === "issue";
        return true;
      })
      .filter((n) =>
        this.currentNotificationTab === ENotificationTab.MENTIONS
          ? n.is_mentioned_notification
          : !n.is_mentioned_notification
      )
      .filter((n) => {
        if (!this.filters.archived && !this.filters.snoozed) {
          return !n.archived_at && !n.snoozed_till;
        }
        if (this.filters.snoozed) return Boolean(n.snoozed_till);
        if (this.filters.archived) return Boolean(n.archived_at);
        return true;
      })
      .map((n) => n.id);
  });

  /**
   * @description get notification lite by notification id
   * @param { string } notificationId
   */
  notificationLiteByNotificationId = computedFn((notificationId: string | undefined) => {
    if (!notificationId) return {} as TNotificationLite;
    const { workspaceSlug } = this.store.router;
    const notification = this.notifications[notificationId];
    if (!notification || !workspaceSlug) return {} as TNotificationLite;
    return {
      workspace_slug: workspaceSlug,
      project_id: notification.project,
      notification_id: notification.id,
      issue_id: notification.data?.issue?.id,
      is_inbox_issue: notification.is_inbox_issue || false,
    };
  });

  // helper functions
  getCurrentFilterKey = (workspaceSlug: string): string =>
    JSON.stringify({
      workspaceSlug,
      tab: this.currentNotificationTab,
      orderBy: this.orderBy,
      search: this.searchQuery.trim(),
      entity: this.filters.entity ?? ENotificationEntityFilter.ALL,
      snoozed: Boolean(this.filters.snoozed),
      archived: Boolean(this.filters.archived),
      read: Boolean(this.filters.read),
      type: {
        assigned: Boolean(this.filters.type?.[ENotificationFilterType.ASSIGNED]),
        created: Boolean(this.filters.type?.[ENotificationFilterType.CREATED]),
        subscribed: Boolean(this.filters.type?.[ENotificationFilterType.SUBSCRIBED]),
      },
    });

  /**
   * @description generate notification query params
   * @returns { object }
   */
  generateNotificationQueryParams = (paramType: TNotificationQueryParamType): TNotificationPaginatedInfoQueryParams => {
    const queryParamsType =
      Object.entries(this.filters.type)
        .filter(([, value]) => value)
        .map(([key]) => key)
        .join(",") || undefined;

    const queryCursorNext =
      paramType === ENotificationQueryParamType.INIT
        ? `${this.paginatedCount}:0:0`
        : paramType === ENotificationQueryParamType.CURRENT
          ? `${this.paginatedCount}:${0}:0`
          : paramType === ENotificationQueryParamType.NEXT && this.paginationInfo
            ? this.paginationInfo?.next_cursor
            : `${this.paginatedCount}:${0}:0`;

    const trimmedSearch = this.searchQuery.trim();
    const entityParam =
      this.filters.entity === ENotificationEntityFilter.PAGE || this.filters.entity === ENotificationEntityFilter.ISSUE
        ? this.filters.entity
        : undefined;
    const queryParams: TNotificationPaginatedInfoQueryParams = {
      type: queryParamsType,
      entity: entityParam,
      snoozed: this.filters.snoozed || false,
      archived: this.filters.archived || false,
      read: this.filters.read === true ? false : undefined,
      order_by: this.orderBy,
      per_page: this.paginatedCount,
      cursor: queryCursorNext,
    };

    if (trimmedSearch) {
      queryParams.search = trimmedSearch;
    }

    if (this.currentNotificationTab === ENotificationTab.MENTIONS) queryParams.mentioned = true;

    return queryParams;
  };

  // helper actions
  cancelPendingRequests = (): void => {
    if (this.activeListAbortController) {
      this.activeListAbortController.abort();
      this.activeListAbortController = null;
    }
    if (this.activeDefaultViewAbortController) {
      this.activeDefaultViewAbortController.abort();
      this.activeDefaultViewAbortController = null;
    }
    this.latestRequestSeq += 1;
    this.inboxSessionSeq += 1;
    this.latestPreferenceSeq += 1;
    this.activeListSessionId += 1;
    this.inFlightListQueryType = undefined;
    this.paginationOwner = undefined;
    this.isSavingDefaultView = false;
    this.loader = undefined;
  };

  resetForWorkspace = (workspaceSlug?: string): void => {
    this.cancelPendingRequests();
    this.activeWorkspaceSlug = workspaceSlug;
    this.notifications = {};
    this.orderedNotificationIds = [];
    this.paginationInfo = undefined;
    this.paginationOwner = undefined;
    this.currentSelectedNotificationId = undefined;
    this.defaultView = undefined;
    this.isSavingDefaultView = false;
    this.searchQuery = "";
    this.isSearchInputOpen = false;
    this.filters = createDefaultInboxFilters();
    this.currentNotificationTab = ENotificationTab.ALL;
    this.orderBy = ENotificationOrderBy.NEWEST_FIRST;
    this.loader = undefined;
  };

  initializeWorkspaceInbox = async (
    workspaceSlug: string,
    urlSearchParams?: URLSearchParams | null
  ): Promise<TNotificationPaginatedInfo | undefined> => {
    if (!workspaceSlug) return undefined;

    if (this.activeWorkspaceSlug !== workspaceSlug) {
      this.resetForWorkspace(workspaceSlug);
    } else {
      this.cancelPendingRequests();
      this.paginationInfo = undefined;
      this.paginationOwner = undefined;
    }

    const initSeq = ++this.inboxSessionSeq;
    const defaultViewController = new AbortController();
    this.activeDefaultViewAbortController = defaultViewController;
    this.loader = ENotificationLoader.INIT_LOADER;

    let savedDefaultView: TNotificationInboxDefaultView | undefined;
    try {
      savedDefaultView = await workspaceNotificationService.fetchDefaultView(
        workspaceSlug,
        defaultViewController.signal
      );
    } catch (error) {
      if (isAbortError(error) || defaultViewController.signal.aborted) {
        return undefined;
      }
      // Degrade safely to system defaults if preference fetch fails
      savedDefaultView = undefined;
    } finally {
      if (this.activeDefaultViewAbortController === defaultViewController) {
        this.activeDefaultViewAbortController = null;
      }
    }

    if (initSeq !== this.inboxSessionSeq || this.activeWorkspaceSlug !== workspaceSlug) {
      return undefined;
    }

    const resolved = resolveInitialInboxView({
      urlSearchParams,
      savedDefaultView,
    });

    runInAction(() => {
      this.defaultView = savedDefaultView;
      this.currentNotificationTab = resolved.tab;
      this.filters = resolved.filters;
      this.orderBy = resolved.orderBy;
      this.searchQuery = resolved.searchQuery;
      this.isSearchInputOpen = resolved.searchQuery.length > 0;
      this.notifications = {};
      this.orderedNotificationIds = [];
    });

    return this.getNotifications(workspaceSlug, ENotificationLoader.INIT_LOADER, ENotificationQueryParamType.INIT);
  };

  /**
   * @description mutate and validate current existing and new notifications
   * @param { TNotification[] } notifications
   */
  mutateNotifications = (notifications: TNotification[]) => {
    (notifications || []).forEach((notification) => {
      if (!notification.id) return;
      if (this.notifications[notification.id]) {
        this.notifications[notification.id].mutateNotification(notification);
      } else {
        set(this.notifications, notification.id, new Notification(this.store, notification));
      }
    });
  };

  private resolveWorkspaceSlug(): string | undefined {
    return this.activeWorkspaceSlug || this.store.router.workspaceSlug;
  }

  private invalidatePaginationState(): void {
    this.notifications = {};
    this.orderedNotificationIds = [];
    this.paginationInfo = undefined;
    this.paginationOwner = undefined;
    this.activeListSessionId += 1;
  }

  /**
   * @description update filters
   * @param { T extends keyof TNotificationFilter } key
   * @param { TNotificationFilter[T] } value
   */
  updateFilters = <T extends keyof TNotificationFilter>(key: T, value: TNotificationFilter[T]) => {
    set(this.filters, key, value);
    const workspaceSlug = this.resolveWorkspaceSlug();
    if (!workspaceSlug) return;

    this.invalidatePaginationState();
    void this.getNotifications(workspaceSlug, ENotificationLoader.INIT_LOADER, ENotificationQueryParamType.INIT);
  };

  /**
   * @description update bulk filters
   * @param { Partial<TNotificationFilter> } filters
   */
  updateBulkFilters = (filters: Partial<TNotificationFilter>) => {
    Object.entries(filters).forEach(([key, value]) => {
      set(this.filters, key, value);
    });

    const workspaceSlug = this.resolveWorkspaceSlug();
    if (!workspaceSlug) return;

    this.invalidatePaginationState();
    void this.getNotifications(workspaceSlug, ENotificationLoader.INIT_LOADER, ENotificationQueryParamType.INIT);
  };

  // actions
  /**
   * @description set notification tab
   * @returns { void }
   */
  setCurrentNotificationTab = (tab: TNotificationTab): void => {
    set(this, "currentNotificationTab", tab);

    const workspaceSlug = this.resolveWorkspaceSlug();
    if (!workspaceSlug) return;

    this.invalidatePaginationState();
    void this.getNotifications(workspaceSlug, ENotificationLoader.INIT_LOADER, ENotificationQueryParamType.INIT);
  };

  /**
   * @description set current selected notification
   * @param { string | undefined } notificationId
   * @returns { void }
   */
  setCurrentSelectedNotificationId = (notificationId: string | undefined): void => {
    set(this, "currentSelectedNotificationId", notificationId);
  };

  setOrderBy = (orderBy: TNotificationInboxOrderBy): void => {
    if (this.orderBy === orderBy) return;
    this.orderBy = orderBy;

    const workspaceSlug = this.resolveWorkspaceSlug();
    if (!workspaceSlug) return;

    this.invalidatePaginationState();
    void this.getNotifications(workspaceSlug, ENotificationLoader.INIT_LOADER, ENotificationQueryParamType.INIT);
  };

  setSearchQuery = (searchQuery: string): void => {
    const normalized = searchQuery;
    if (this.searchQuery === normalized) return;
    this.searchQuery = normalized;

    const workspaceSlug = this.resolveWorkspaceSlug();
    if (!workspaceSlug) return;

    this.invalidatePaginationState();
    void this.getNotifications(workspaceSlug, ENotificationLoader.INIT_LOADER, ENotificationQueryParamType.INIT);
  };

  setSearchInputOpen = (isOpen: boolean): void => {
    this.isSearchInputOpen = isOpen;
  };

  clearSearchAndFilters = (): void => {
    this.searchQuery = "";
    this.isSearchInputOpen = false;
    this.filters = createDefaultInboxFilters();

    const workspaceSlug = this.resolveWorkspaceSlug();
    if (!workspaceSlug) return;

    this.invalidatePaginationState();
    void this.getNotifications(workspaceSlug, ENotificationLoader.INIT_LOADER, ENotificationQueryParamType.INIT);
  };

  /**
   * @description set unread notifications count
   * @param { "increment" | "decrement" } type
   * @returns { void }
   */
  setUnreadNotificationsCount = (type: "increment" | "decrement", newCount: number = 1): void => {
    const validCount = Math.max(0, Math.abs(newCount));

    switch (this.currentNotificationTab) {
      case ENotificationTab.ALL:
        update(
          this.unreadNotificationsCount,
          "total_unread_notifications_count",
          (count: number) => +Math.max(0, type === "increment" ? count + validCount : count - validCount)
        );
        break;
      case ENotificationTab.MENTIONS:
        update(
          this.unreadNotificationsCount,
          "mention_unread_notifications_count",
          (count: number) => +Math.max(0, type === "increment" ? count + validCount : count - validCount)
        );
        break;
      default:
        break;
    }
  };

  /**
   * @description get unread notifications count
   * @param { string } workspaceSlug,
   * @returns { Promise<TUnreadNotificationsCount | undefined> }
   */
  getUnreadNotificationsCount = async (
    workspaceSlug: string,
    signal?: AbortSignal
  ): Promise<TUnreadNotificationsCount | undefined> => {
    const expectedWorkspaceSlug = workspaceSlug;
    const expectedInitSeq = this.inboxSessionSeq;
    try {
      const unreadNotificationCount = await workspaceNotificationService.fetchUnreadNotificationsCount(
        workspaceSlug,
        signal
      );
      if (
        unreadNotificationCount &&
        !signal?.aborted &&
        expectedInitSeq === this.inboxSessionSeq &&
        (!this.activeWorkspaceSlug || this.activeWorkspaceSlug === expectedWorkspaceSlug)
      ) {
        runInAction(() => {
          set(this, "unreadNotificationsCount", unreadNotificationCount);
        });
      }
      return unreadNotificationCount || undefined;
    } catch (error) {
      if (isAbortError(error) || signal?.aborted) {
        return undefined;
      }
      console.error("WorkspaceNotificationStore -> getUnreadNotificationsCount -> error", error);
      throw error;
    }
  };

  /**
   * @description get all workspace notification
   * @param { string } workspaceSlug,
   * @param { TNotificationLoader } loader,
   * @returns { Promise<TNotificationPaginatedInfo | undefined> }
   */
  getNotifications = async (
    workspaceSlug: string,
    loader: TNotificationLoader = ENotificationLoader.INIT_LOADER,
    queryParamType: TNotificationQueryParamType = ENotificationQueryParamType.INIT,
    expectedCursor?: string,
    expectedListSessionId?: number
  ): Promise<TNotificationPaginatedInfo | undefined> => {
    if (!workspaceSlug) {
      return undefined;
    }
    if (this.activeWorkspaceSlug !== undefined && this.activeWorkspaceSlug !== workspaceSlug) {
      return undefined;
    }

    const currentFilterKey = this.getCurrentFilterKey(workspaceSlug);
    const expectedInitSeq = this.inboxSessionSeq;
    let previousPaginationOwner: TNotificationPaginationOwner | undefined = undefined;
    if (queryParamType === ENotificationQueryParamType.NEXT) {
      // Never allow NEXT pagination to abort or supersede an active first-page (INIT/CURRENT) refresh
      if (
        this.inFlightListQueryType === ENotificationQueryParamType.INIT ||
        this.inFlightListQueryType === ENotificationQueryParamType.CURRENT ||
        this.loader === ENotificationLoader.INIT_LOADER ||
        this.loader === ENotificationLoader.MUTATION_LOADER
      ) {
        return undefined;
      }
      if (!this.paginationInfo?.next_page_results || !this.paginationInfo?.next_cursor) {
        return undefined;
      }
      if (expectedCursor !== undefined && this.paginationInfo.next_cursor !== expectedCursor) {
        return undefined;
      }
      if (expectedListSessionId !== undefined && expectedListSessionId !== this.activeListSessionId) {
        return undefined;
      }
      if (
        !this.paginationOwner ||
        this.paginationOwner.workspaceSlug !== workspaceSlug ||
        this.paginationOwner.initSeq !== expectedInitSeq ||
        this.paginationOwner.listSessionId !== this.activeListSessionId ||
        this.paginationOwner.filterKey !== currentFilterKey ||
        this.paginationOwner.nextCursor !== this.paginationInfo.next_cursor
      ) {
        return undefined;
      }
    } else {
      // Preserve a valid CURRENT pagination owner snapshot so no-result/error/abort exits can restore it atomically
      if (
        queryParamType === ENotificationQueryParamType.CURRENT &&
        this.paginationOwner &&
        this.paginationOwner.workspaceSlug === workspaceSlug &&
        this.paginationOwner.initSeq === expectedInitSeq &&
        this.paginationOwner.listSessionId === this.activeListSessionId &&
        this.paginationOwner.filterKey === currentFilterKey &&
        this.paginationInfo?.next_page_results &&
        this.paginationOwner.nextCursor === this.paginationInfo.next_cursor
      ) {
        previousPaginationOwner = { ...this.paginationOwner };
      }
      // Starting a fresh INIT/CURRENT list query advances the list session and invalidates prior NEXT cursors
      this.activeListSessionId += 1;
      this.paginationOwner = undefined;
    }

    if (this.activeListAbortController) {
      this.activeListAbortController.abort();
      this.activeListAbortController = null;
    }

    const controller = new AbortController();
    this.activeListAbortController = controller;
    const requestSeq = ++this.latestRequestSeq;

    if (this.activeWorkspaceSlug === undefined) {
      this.activeWorkspaceSlug = workspaceSlug;
    }

    const expectedWorkspaceSlug = workspaceSlug;
    const requestListSessionId = this.activeListSessionId;
    const expectedFilterKey = currentFilterKey;

    const isScopeAndGenerationCurrent = (): boolean =>
      requestSeq === this.latestRequestSeq &&
      expectedInitSeq === this.inboxSessionSeq &&
      requestListSessionId === this.activeListSessionId &&
      this.activeWorkspaceSlug === expectedWorkspaceSlug &&
      this.getCurrentFilterKey(expectedWorkspaceSlug) === expectedFilterKey;

    const isRequestStillCurrent = (): boolean => !controller.signal.aborted && isScopeAndGenerationCurrent();

    const reconcileNoResponsePagination = (): void => {
      if (queryParamType === ENotificationQueryParamType.NEXT || !isScopeAndGenerationCurrent()) {
        return;
      }
      runInAction(() => {
        if (
          previousPaginationOwner &&
          this.paginationInfo?.next_page_results &&
          this.paginationInfo.next_cursor === previousPaginationOwner.nextCursor
        ) {
          this.paginationOwner = {
            ...previousPaginationOwner,
            listSessionId: requestListSessionId,
          };
        } else {
          this.paginationInfo = undefined;
          this.paginationOwner = undefined;
        }
      });
    };

    this.inFlightListQueryType = queryParamType;
    this.loader = loader;
    try {
      const queryParams = this.generateNotificationQueryParams(queryParamType);
      const [unreadCount, notificationResponse] = await Promise.all([
        this.getUnreadNotificationsCount(workspaceSlug, controller.signal),
        workspaceNotificationService.fetchNotifications(workspaceSlug, queryParams, controller.signal),
      ]);

      void unreadCount;
      if (!isRequestStillCurrent()) {
        reconcileNoResponsePagination();
        return undefined;
      }

      if (notificationResponse) {
        const { results, ...paginationInfo } = notificationResponse;
        runInAction(() => {
          if (!isRequestStillCurrent()) {
            reconcileNoResponsePagination();
            return;
          }
          const nextResults = results || [];
          if (queryParamType !== ENotificationQueryParamType.NEXT) {
            this.notifications = {};
            this.orderedNotificationIds = [];
          }
          if (nextResults.length > 0) {
            this.mutateNotifications(nextResults);
            const incomingIds = nextResults.map((item) => item.id).filter(Boolean);
            if (queryParamType === ENotificationQueryParamType.NEXT) {
              const existing = new Set(this.orderedNotificationIds);
              this.orderedNotificationIds = [
                ...this.orderedNotificationIds,
                ...incomingIds.filter((id) => !existing.has(id)),
              ];
            } else {
              this.orderedNotificationIds = incomingIds;
            }
          }
          set(this, "paginationInfo", paginationInfo);
          this.paginationOwner = {
            workspaceSlug: expectedWorkspaceSlug,
            initSeq: expectedInitSeq,
            listSessionId: requestListSessionId,
            filterKey: expectedFilterKey,
            nextCursor: paginationInfo.next_cursor,
          };
        });
      } else {
        reconcileNoResponsePagination();
      }
      return notificationResponse;
    } catch (error) {
      reconcileNoResponsePagination();
      if (isAbortError(error) || controller.signal.aborted) {
        return undefined;
      }
      console.error("WorkspaceNotificationStore -> getNotifications -> error", error);
      throw error;
    } finally {
      if (this.activeListAbortController === controller) {
        this.activeListAbortController = null;
      }
      if (
        requestSeq === this.latestRequestSeq &&
        expectedInitSeq === this.inboxSessionSeq &&
        requestListSessionId === this.activeListSessionId &&
        this.activeWorkspaceSlug === expectedWorkspaceSlug
      ) {
        this.inFlightListQueryType = undefined;
        runInAction(() => {
          this.loader = undefined;
        });
      }
    }
  };

  /**
   * @description mark all notifications as read (scoped to active tab and filters, excluding search keyword)
   * @param { string } workspaceSlug,
   * @returns { void }
   */
  markAllNotificationsAsRead = async (workspaceSlug: string): Promise<void> => {
    try {
      this.loader = ENotificationLoader.MARK_ALL_AS_READY;
      const queryParams = this.generateNotificationQueryParams(ENotificationQueryParamType.INIT);
      const params: TNotificationPaginatedInfoQueryParams = {
        type: queryParams.type,
        entity: queryParams.entity,
        snoozed: queryParams.snoozed,
        archived: queryParams.archived,
        read: queryParams.read,
        mentioned: this.currentNotificationTab === ENotificationTab.MENTIONS,
      };
      await workspaceNotificationService.markAllNotificationsAsRead(workspaceSlug, params);
      runInAction(() => {
        update(
          this.unreadNotificationsCount,
          this.currentNotificationTab === ENotificationTab.ALL
            ? "total_unread_notifications_count"
            : "mention_unread_notifications_count",
          () => 0
        );
        const nowIso = new Date().toISOString();
        Object.values(this.notifications).forEach((notification) => {
          const matchesTab =
            this.currentNotificationTab === ENotificationTab.MENTIONS
              ? Boolean(notification.is_mentioned_notification)
              : !notification.is_mentioned_notification;
          if (matchesTab && notification.read_at === null) {
            notification.mutateNotification({ read_at: nowIso });
          }
        });
      });
      await this.getUnreadNotificationsCount(workspaceSlug);
      if (this.filters.read || this.orderBy === ENotificationOrderBy.UNREAD_FIRST) {
        await this.getNotifications(
          workspaceSlug,
          ENotificationLoader.MUTATION_LOADER,
          ENotificationQueryParamType.CURRENT
        );
      }
    } catch (error) {
      console.error("WorkspaceNotificationStore -> markAllNotificationsAsRead -> error", error);
      throw error;
    } finally {
      runInAction(() => {
        if (this.loader === ENotificationLoader.MARK_ALL_AS_READY) {
          this.loader = undefined;
        }
      });
    }
  };

  private isPreferenceOpCurrent = (prefSeq: number, initSeq: number, targetWorkspaceSlug: string): boolean =>
    prefSeq === this.latestPreferenceSeq &&
    initSeq === this.inboxSessionSeq &&
    (!this.activeWorkspaceSlug || this.activeWorkspaceSlug === targetWorkspaceSlug);

  setDefaultTabPreference = async (
    workspaceSlug: string,
    tab: TNotificationTab
  ): Promise<TNotificationInboxDefaultView | undefined> => {
    if (!workspaceSlug) return undefined;
    if (this.activeWorkspaceSlug !== undefined && this.activeWorkspaceSlug !== workspaceSlug) {
      return undefined;
    }
    const targetWorkspaceSlug = workspaceSlug;
    const prefSeq = ++this.latestPreferenceSeq;
    const initSeq = this.inboxSessionSeq;
    this.isSavingDefaultView = true;
    try {
      const updated = await workspaceNotificationService.updateDefaultView(targetWorkspaceSlug, {
        default_tab: tab,
      });
      if (!this.isPreferenceOpCurrent(prefSeq, initSeq, targetWorkspaceSlug)) {
        return undefined;
      }
      if (updated) {
        runInAction(() => {
          this.defaultView = updated;
        });
      }
      return updated;
    } finally {
      if (this.isPreferenceOpCurrent(prefSeq, initSeq, targetWorkspaceSlug)) {
        runInAction(() => {
          this.isSavingDefaultView = false;
        });
      }
    }
  };

  saveCurrentAsDefaultView = async (workspaceSlug: string): Promise<TNotificationInboxDefaultView | undefined> => {
    if (!workspaceSlug) return undefined;
    if (this.activeWorkspaceSlug !== undefined && this.activeWorkspaceSlug !== workspaceSlug) {
      return undefined;
    }
    const targetWorkspaceSlug = workspaceSlug;
    const prefSeq = ++this.latestPreferenceSeq;
    const initSeq = this.inboxSessionSeq;
    this.isSavingDefaultView = true;
    try {
      const updated = await workspaceNotificationService.updateDefaultView(targetWorkspaceSlug, {
        default_tab: this.currentNotificationTab,
        default_filters: normalizeInboxFilters(this.filters),
        default_order_by: this.orderBy,
      });
      if (!this.isPreferenceOpCurrent(prefSeq, initSeq, targetWorkspaceSlug)) {
        return undefined;
      }
      if (updated) {
        runInAction(() => {
          this.defaultView = updated;
        });
      }
      return updated;
    } finally {
      if (this.isPreferenceOpCurrent(prefSeq, initSeq, targetWorkspaceSlug)) {
        runInAction(() => {
          this.isSavingDefaultView = false;
        });
      }
    }
  };

  resetDefaultView = async (workspaceSlug: string): Promise<TNotificationInboxDefaultView | undefined> => {
    if (!workspaceSlug) return undefined;
    if (this.activeWorkspaceSlug !== undefined && this.activeWorkspaceSlug !== workspaceSlug) {
      return undefined;
    }
    const targetWorkspaceSlug = workspaceSlug;
    const prefSeq = ++this.latestPreferenceSeq;
    const initSeq = this.inboxSessionSeq;
    this.isSavingDefaultView = true;
    try {
      const reset = await workspaceNotificationService.resetDefaultView(targetWorkspaceSlug);
      if (!this.isPreferenceOpCurrent(prefSeq, initSeq, targetWorkspaceSlug)) {
        return undefined;
      }
      runInAction(() => {
        this.defaultView = reset;
        this.currentNotificationTab = ENotificationTab.ALL;
        this.filters = createDefaultInboxFilters();
        this.orderBy = ENotificationOrderBy.NEWEST_FIRST;
        this.invalidatePaginationState();
      });
      await this.getNotifications(
        targetWorkspaceSlug,
        ENotificationLoader.INIT_LOADER,
        ENotificationQueryParamType.INIT
      );
      if (!this.isPreferenceOpCurrent(prefSeq, initSeq, targetWorkspaceSlug)) {
        return undefined;
      }
      return reset;
    } finally {
      if (this.isPreferenceOpCurrent(prefSeq, initSeq, targetWorkspaceSlug)) {
        runInAction(() => {
          this.isSavingDefaultView = false;
        });
      }
    }
  };
}
