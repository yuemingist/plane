/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { set } from "lodash-es";
import { action, makeObservable, observable, runInAction } from "mobx";
import { computedFn } from "mobx-utils";
import type { IMilestone, IMilestoneFormPayload } from "@plane/types";
import { MilestoneService } from "@/services/milestone.service";
import type { CoreRootStore } from "./root.store";

export interface IMilestoneStore {
  loader: boolean;
  fetchedMap: Record<string, boolean>;
  milestoneMap: Record<string, IMilestone>;
  projectMilestoneIdsMap: Record<string, string[]>;
  getProjectMilestones: (projectId: string) => IMilestone[] | null;
  getMilestoneById: (milestoneId: string) => IMilestone | null;
  fetchMilestones: (workspaceSlug: string, projectId: string) => Promise<IMilestone[]>;
  createMilestone: (workspaceSlug: string, projectId: string, data: IMilestoneFormPayload) => Promise<IMilestone>;
  updateMilestone: (
    workspaceSlug: string,
    projectId: string,
    milestoneId: string,
    data: Partial<IMilestoneFormPayload>
  ) => Promise<IMilestone>;
  deleteMilestone: (workspaceSlug: string, projectId: string, milestoneId: string) => Promise<void>;
  assignIssueMilestone: (
    workspaceSlug: string,
    projectId: string,
    issueId: string,
    milestoneId: string | null
  ) => Promise<{ milestone_id: string | null }>;
}

export class MilestoneStore implements IMilestoneStore {
  loader: boolean = false;
  fetchedMap: Record<string, boolean> = {};
  milestoneMap: Record<string, IMilestone> = {};
  projectMilestoneIdsMap: Record<string, string[]> = {};
  rootStore: CoreRootStore;
  milestoneService: MilestoneService;

  constructor(rootStore: CoreRootStore) {
    makeObservable(this, {
      loader: observable.ref,
      fetchedMap: observable,
      milestoneMap: observable,
      projectMilestoneIdsMap: observable,
      fetchMilestones: action,
      createMilestone: action,
      updateMilestone: action,
      deleteMilestone: action,
      assignIssueMilestone: action,
    });
    this.rootStore = rootStore;
    this.milestoneService = new MilestoneService();
  }

  getProjectMilestones = computedFn((projectId: string): IMilestone[] | null => {
    if (!projectId || !this.fetchedMap[projectId]) return null;
    const ids = this.projectMilestoneIdsMap[projectId] ?? [];
    return ids.map((id) => this.milestoneMap[id]).filter((m): m is IMilestone => Boolean(m));
  });

  getMilestoneById = computedFn((milestoneId: string): IMilestone | null => {
    if (!milestoneId) return null;
    return this.milestoneMap[milestoneId] ?? null;
  });

  fetchMilestones = async (workspaceSlug: string, projectId: string): Promise<IMilestone[]> => {
    runInAction(() => {
      this.loader = true;
    });
    try {
      const response = await this.milestoneService.getMilestones(workspaceSlug, projectId);
      runInAction(() => {
        const ids: string[] = [];
        response.forEach((milestone) => {
          set(this.milestoneMap, [milestone.id], milestone);
          ids.push(milestone.id);
        });
        set(this.projectMilestoneIdsMap, [projectId], ids);
        set(this.fetchedMap, [projectId], true);
        this.loader = false;
      });
      return response;
    } catch (error) {
      runInAction(() => {
        this.loader = false;
      });
      throw error;
    }
  };

  createMilestone = async (
    workspaceSlug: string,
    projectId: string,
    data: IMilestoneFormPayload
  ): Promise<IMilestone> => {
    const response = await this.milestoneService.createMilestone(workspaceSlug, projectId, data);
    runInAction(() => {
      set(this.milestoneMap, [response.id], response);
      const currentIds = this.projectMilestoneIdsMap[projectId] ?? [];
      if (!currentIds.includes(response.id)) {
        set(this.projectMilestoneIdsMap, [projectId], [...currentIds, response.id]);
      }
      set(this.fetchedMap, [projectId], true);
    });
    return response;
  };

  updateMilestone = async (
    workspaceSlug: string,
    projectId: string,
    milestoneId: string,
    data: Partial<IMilestoneFormPayload>
  ): Promise<IMilestone> => {
    const response = await this.milestoneService.updateMilestone(workspaceSlug, projectId, milestoneId, data);
    runInAction(() => {
      set(this.milestoneMap, [milestoneId], response);
    });
    return response;
  };

  deleteMilestone = async (workspaceSlug: string, projectId: string, milestoneId: string): Promise<void> => {
    await this.milestoneService.deleteMilestone(workspaceSlug, projectId, milestoneId);
    runInAction(() => {
      delete this.milestoneMap[milestoneId];
      const currentIds = this.projectMilestoneIdsMap[projectId] ?? [];
      set(
        this.projectMilestoneIdsMap,
        [projectId],
        currentIds.filter((id) => id !== milestoneId)
      );
    });
  };

  assignIssueMilestone = async (
    workspaceSlug: string,
    projectId: string,
    issueId: string,
    milestoneId: string | null
  ): Promise<{ milestone_id: string | null }> => {
    const existingIssue = this.rootStore.issue?.issues?.getIssueById(issueId);
    const previousMilestone = existingIssue?.milestone ?? null;
    const previousMilestoneId = existingIssue?.milestone_id ?? null;

    if (existingIssue) {
      this.rootStore.issue.issues.addIssue([
        {
          ...existingIssue,
          milestone: milestoneId,
          milestone_id: milestoneId,
        },
      ]);
    }

    try {
      const response = await this.milestoneService.updateIssueMilestone(workspaceSlug, projectId, issueId, milestoneId);
      const savedId = response?.milestone_id ?? milestoneId;
      if (existingIssue) {
        this.rootStore.issue.issues.addIssue([
          {
            ...existingIssue,
            milestone: savedId,
            milestone_id: savedId,
          },
        ]);
      }
      if (this.fetchedMap[projectId]) {
        void this.fetchMilestones(workspaceSlug, projectId).catch(() => {});
      }
      return response;
    } catch (error) {
      if (existingIssue) {
        this.rootStore.issue.issues.addIssue([
          {
            ...existingIssue,
            milestone: previousMilestone,
            milestone_id: previousMilestoneId,
          },
        ]);
      }
      throw error;
    }
  };
}
