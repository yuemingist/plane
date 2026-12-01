/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { set } from "lodash-es";
import { observable, action, makeObservable, runInAction, computed } from "mobx";
import { computedFn } from "mobx-utils";
// types
import type { IProjectView, IProjectViewMember, IProjectViewPublishStatus, TViewFilters } from "@plane/types";
import { EViewAccess } from "@plane/types";
// constants
// helpers
import { getValidatedViewFilters, getViewName, orderViews, shouldFilterView } from "@plane/utils";
// services
import { ViewService } from "@/services/view.service";
// store
import type { CoreRootStore } from "./root.store";

export interface IProjectViewStore {
  //Loaders
  loader: boolean;
  fetchedMap: Record<string, boolean>;
  // observables
  viewMap: Record<string, IProjectView>;
  viewMembersMap: Record<string, IProjectViewMember[]>;
  viewPublishStatusMap: Record<string, IProjectViewPublishStatus>;
  filters: TViewFilters;
  // computed
  projectViewIds: string[] | null;
  // computed actions
  getProjectViews: (projectId: string) => IProjectView[] | undefined;
  getFilteredProjectViews: (projectId: string) => IProjectView[] | undefined;
  getViewById: (viewId: string) => IProjectView;
  getViewMembers: (viewId: string) => IProjectViewMember[];
  getViewPublishStatus: (viewId: string) => IProjectViewPublishStatus | undefined;
  // fetch actions
  fetchViews: (workspaceSlug: string, projectId: string) => Promise<undefined | IProjectView[]>;
  fetchViewDetails: (workspaceSlug: string, projectId: string, viewId: string) => Promise<IProjectView>;
  fetchViewMembers: (workspaceSlug: string, projectId: string, viewId: string) => Promise<IProjectViewMember[]>;
  fetchViewPublishStatus: (
    workspaceSlug: string,
    projectId: string,
    viewId: string
  ) => Promise<IProjectViewPublishStatus>;
  // CRUD actions
  createView: (workspaceSlug: string, projectId: string, data: Partial<IProjectView>) => Promise<IProjectView>;
  updateView: (
    workspaceSlug: string,
    projectId: string,
    viewId: string,
    data: Partial<IProjectView>
  ) => Promise<IProjectView>;
  updateViewMembers: (
    workspaceSlug: string,
    projectId: string,
    viewId: string,
    memberIds: string[]
  ) => Promise<IProjectViewMember[]>;
  publishView: (workspaceSlug: string, projectId: string, viewId: string) => Promise<IProjectViewPublishStatus>;
  unpublishView: (workspaceSlug: string, projectId: string, viewId: string) => Promise<void>;
  deleteView: (workspaceSlug: string, projectId: string, viewId: string) => Promise<any>;
  updateFilters: <T extends keyof TViewFilters>(filterKey: T, filterValue: TViewFilters[T]) => void;
  clearAllFilters: () => void;
  // favorites actions
  addViewToFavorites: (workspaceSlug: string, projectId: string, viewId: string) => Promise<any>;
  removeViewFromFavorites: (workspaceSlug: string, projectId: string, viewId: string) => Promise<any>;
}

export class ProjectViewStore implements IProjectViewStore {
  // observables
  loader: boolean = false;
  viewMap: Record<string, IProjectView> = {};
  viewMembersMap: Record<string, IProjectViewMember[]> = {};
  viewPublishStatusMap: Record<string, IProjectViewPublishStatus> = {};
  //loaders
  fetchedMap: Record<string, boolean> = {};
  filters: TViewFilters = { searchQuery: "", sortBy: "desc", sortKey: "updated_at" };
  // root store
  rootStore;
  // services
  viewService;

  constructor(_rootStore: CoreRootStore) {
    makeObservable(this, {
      // observables
      loader: observable.ref,
      viewMap: observable,
      viewMembersMap: observable,
      viewPublishStatusMap: observable,
      fetchedMap: observable,
      filters: observable,
      // computed
      projectViewIds: computed,
      // fetch actions
      fetchViews: action,
      fetchViewDetails: action,
      fetchViewMembers: action,
      fetchViewPublishStatus: action,
      // CRUD actions
      createView: action,
      updateView: action,
      updateViewMembers: action,
      publishView: action,
      unpublishView: action,
      deleteView: action,
      // actions
      updateFilters: action,
      clearAllFilters: action,
      // favorites actions
      addViewToFavorites: action,
      removeViewFromFavorites: action,
    });
    // root store
    this.rootStore = _rootStore;
    // services
    this.viewService = new ViewService();

    this.createView = this.createView.bind(this);
    this.updateView = this.updateView.bind(this);
  }

  /**
   * Returns array of view ids for current project
   */
  get projectViewIds() {
    const projectId = this.rootStore.router.projectId;
    if (!projectId || !this.fetchedMap[projectId]) return null;
    const viewIds = Object.keys(this.viewMap ?? {})?.filter((viewId) => this.viewMap?.[viewId]?.project === projectId);
    return viewIds;
  }

  getProjectViews = computedFn((projectId: string) => {
    if (!this.fetchedMap[projectId]) return undefined;

    const ViewsList = Object.values(this.viewMap ?? {});
    // helps to filter views based on the projectId
    let filteredViews = ViewsList.filter((view) => view?.project === projectId);
    filteredViews = orderViews(filteredViews, this.filters.sortKey, this.filters.sortBy);

    return filteredViews ?? undefined;
  });
  /**
   * returns viewsIds of issues
   */
  getFilteredProjectViews = computedFn((projectId: string) => {
    if (!this.fetchedMap[projectId]) return undefined;

    const ViewsList = Object.values(this.viewMap ?? {});
    // helps to filter views based on the projectId, searchQuery and filters
    let filteredViews = ViewsList.filter(
      (view) =>
        view?.project === projectId &&
        getViewName(view.name).toLowerCase().includes(this.filters.searchQuery.toLowerCase()) &&
        shouldFilterView(view, this.filters.filters)
    );
    filteredViews = orderViews(filteredViews, this.filters.sortKey, this.filters.sortBy);

    return filteredViews ?? undefined;
  });

  /**
   * Returns view details by id
   */
  getViewById = computedFn((viewId: string) => this.viewMap?.[viewId] ?? null);

  /**
   * Updates the filter
   * @param filterKey
   * @param filterValue
   */
  updateFilters = <T extends keyof TViewFilters>(filterKey: T, filterValue: TViewFilters[T]) => {
    runInAction(() => {
      set(this.filters, [filterKey], filterValue);
    });
  };

  /**
   * @description clears all the filters
   */
  clearAllFilters = () =>
    runInAction(() => {
      set(this.filters, ["filters"], {});
    });

  /**
   * Fetches views for current project
   * @param workspaceSlug
   * @param projectId
   * @returns Promise<IProjectView[]>
   */
  fetchViews = async (workspaceSlug: string, projectId: string) => {
    try {
      this.loader = true;
      await this.viewService.getViews(workspaceSlug, projectId).then((response) => {
        runInAction(() => {
          response.forEach((view) => {
            set(this.viewMap, [view.id], view);
          });
          set(this.fetchedMap, projectId, true);
          this.loader = false;
        });
        return response;
      });
    } catch (_error) {
      this.loader = false;
      return undefined;
    }
  };

  /**
   * Fetches view details for a specific view
   * @param workspaceSlug
   * @param projectId
   * @param viewId
   * @returns Promise<IProjectView>
   */
  fetchViewDetails = async (workspaceSlug: string, projectId: string, viewId: string): Promise<IProjectView> =>
    await this.viewService.getViewDetails(workspaceSlug, projectId, viewId).then((response) => {
      runInAction(() => {
        set(this.viewMap, [viewId], response);
      });
      return response;
    });

  /**
   * Creates a new view for a specific project and adds it to the store
   * @param workspaceSlug
   * @param projectId
   * @param data
   * @returns Promise<IProjectView>
   */
  async createView(workspaceSlug: string, projectId: string, data: Partial<IProjectView>): Promise<IProjectView> {
    const response = await this.viewService.createView(workspaceSlug, projectId, getValidatedViewFilters(data));

    runInAction(() => {
      set(this.viewMap, [response.id], response);
    });

    return response;
  }

  /**
   * Updates a view details of specific view and updates it in the store
   * @param workspaceSlug
   * @param projectId
   * @param viewId
   * @param data
   * @returns Promise<IProjectView>
   */
  async updateView(
    workspaceSlug: string,
    projectId: string,
    viewId: string,
    data: Partial<IProjectView>
  ): Promise<IProjectView> {
    const currentView = this.getViewById(viewId);

    runInAction(() => {
      set(this.viewMap, [viewId], { ...currentView, ...data });
    });

    try {
      const response = await this.viewService.patchView(workspaceSlug, projectId, viewId, data);

      runInAction(() => {
        set(this.viewMap, [viewId], { ...currentView, ...response });
        if (response?.access === EViewAccess.PRIVATE || response?.anchor === null) {
          set(this.viewPublishStatusMap, [viewId], {
            published: false,
            anchor: null,
            published_at: null,
          });
        }
      });

      return response;
    } catch (error) {
      runInAction(() => {
        if (currentView) set(this.viewMap, [viewId], currentView);
      });
      throw error;
    }
  }

  getViewMembers = computedFn((viewId: string): IProjectViewMember[] => this.viewMembersMap[viewId] ?? []);

  getViewPublishStatus = computedFn(
    (viewId: string): IProjectViewPublishStatus | undefined => this.viewPublishStatusMap[viewId]
  );

  fetchViewMembers = async (
    workspaceSlug: string,
    projectId: string,
    viewId: string
  ): Promise<IProjectViewMember[]> => {
    const response = await this.viewService.getViewMembers(workspaceSlug, projectId, viewId);
    const members = response?.members ?? [];
    runInAction(() => {
      set(this.viewMembersMap, [viewId], members);
    });
    return members;
  };

  updateViewMembers = async (
    workspaceSlug: string,
    projectId: string,
    viewId: string,
    memberIds: string[]
  ): Promise<IProjectViewMember[]> => {
    const response = await this.viewService.updateViewMembers(workspaceSlug, projectId, viewId, memberIds);
    const members = response?.members ?? [];
    runInAction(() => {
      set(this.viewMembersMap, [viewId], members);
    });
    return members;
  };

  fetchViewPublishStatus = async (
    workspaceSlug: string,
    projectId: string,
    viewId: string
  ): Promise<IProjectViewPublishStatus> => {
    const response = await this.viewService.getViewPublishStatus(workspaceSlug, projectId, viewId);
    runInAction(() => {
      set(this.viewPublishStatusMap, [viewId], response);
      if (this.viewMap[viewId]) {
        set(this.viewMap, [viewId, "anchor"], response.anchor);
      }
    });
    return response;
  };

  publishView = async (
    workspaceSlug: string,
    projectId: string,
    viewId: string
  ): Promise<IProjectViewPublishStatus> => {
    const response = await this.viewService.publishView(workspaceSlug, projectId, viewId);
    runInAction(() => {
      set(this.viewPublishStatusMap, [viewId], response);
      if (this.viewMap[viewId]) {
        set(this.viewMap, [viewId, "anchor"], response.anchor);
      }
    });
    return response;
  };

  unpublishView = async (workspaceSlug: string, projectId: string, viewId: string): Promise<void> => {
    await this.viewService.unpublishView(workspaceSlug, projectId, viewId);
    runInAction(() => {
      set(this.viewPublishStatusMap, [viewId], {
        published: false,
        anchor: null,
        published_at: null,
      });
      if (this.viewMap[viewId]) {
        set(this.viewMap, [viewId, "anchor"], null);
      }
    });
  };

  /**
   * Deletes a view and removes it from the viewMap object
   * @param workspaceSlug
   * @param projectId
   * @param viewId
   * @returns
   */
  deleteView = async (workspaceSlug: string, projectId: string, viewId: string): Promise<any> => {
    await this.viewService.deleteView(workspaceSlug, projectId, viewId);
    runInAction(() => {
      delete this.viewMap[viewId];
      if (this.rootStore.favorite.entityMap[viewId]) this.rootStore.favorite.removeFavoriteFromStore(viewId);
    });
  };

  /**
   * Adds a view to favorites
   * @param workspaceSlug
   * @param projectId
   * @param viewId
   * @returns
   */
  addViewToFavorites = async (workspaceSlug: string, projectId: string, viewId: string) => {
    try {
      const currentView = this.getViewById(viewId);
      if (currentView?.is_favorite) return;
      runInAction(() => {
        set(this.viewMap, [viewId, "is_favorite"], true);
      });
      await this.rootStore.favorite.addFavorite(workspaceSlug.toString(), {
        entity_type: "view",
        entity_identifier: viewId,
        project_id: projectId,
        entity_data: { name: this.viewMap[viewId].name || "" },
      });
    } catch (error) {
      console.error("Failed to add view to favorites in view store", error);
      runInAction(() => {
        set(this.viewMap, [viewId, "is_favorite"], false);
      });
    }
  };

  /**
   * Removes a view from favorites
   * @param workspaceSlug
   * @param projectId
   * @param viewId
   * @returns
   */
  removeViewFromFavorites = async (workspaceSlug: string, projectId: string, viewId: string) => {
    try {
      const currentView = this.getViewById(viewId);
      if (!currentView?.is_favorite) return;
      runInAction(() => {
        set(this.viewMap, [viewId, "is_favorite"], false);
      });
      await this.rootStore.favorite.removeFavoriteEntity(workspaceSlug, viewId);
    } catch (error) {
      console.error("Failed to remove view from favorites in view store", error);
      runInAction(() => {
        set(this.viewMap, [viewId, "is_favorite"], true);
      });
    }
  };
}
