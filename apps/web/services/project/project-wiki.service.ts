/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { API_BASE_URL } from "@plane/constants";
import type {
  TLogoProps,
  TPageAccessChangeStatus,
  TWikiCollectionVisibility,
  TWikiShareMember,
  TWikiShareRole,
} from "@plane/types";
import { APIService } from "@/services/api.service";
import { workspaceWikiService } from "@/services/wiki/workspace-wiki.service";

export type TWikiCollectionCapabilities = {
  can_edit: boolean;
  can_manage: boolean;
};

export type TWikiCollection = {
  id: string;
  name: string;
  position: number;
  visibility: TWikiCollectionVisibility;
  capabilities: TWikiCollectionCapabilities;
};

export type TWikiNodeCapabilities = {
  can_edit: boolean;
  can_move: boolean;
};

export type TWikiTreeNode = {
  id: string;
  name: string;
  logo_props: TLogoProps | null;
  parent_id: string | null;
  collection_id: string | null;
  position: number;
  capabilities: TWikiNodeCapabilities;
};

export type TWikiTreeResponse = {
  collection_id: string | null;
  nodes: TWikiTreeNode[];
  next_cursor: string | null;
};

export type TWikiCreatePagePayload = {
  name: string;
  collection_id: string;
  parent_id: string | null;
};

export type TWikiMovePagePayload = {
  from: {
    collection_id: string | null;
    parent_id: string | null;
  };
  collection_id: string;
  parent_id: string | null;
  before_id: string | null;
};

export const projectWikiBasePath = (workspaceSlug: string, projectId: string) =>
  `/api/workspaces/${workspaceSlug}/projects/${projectId}/wiki`;

const extractWorkspaceSlugFromBasePath = (basePath: string): string => {
  const match = /^\/api\/workspaces\/([^/]+)\/projects\//.exec(basePath);
  return match?.[1] ?? "";
};

const extractErrorInfo = (error: unknown): { status?: number; code?: string } => {
  if (!error || typeof error !== "object") return {};
  const err = error as {
    status?: number;
    code?: string;
    data?: { code?: string };
    response?: { status?: number; data?: { code?: string } };
  };
  return {
    status: err.response?.status ?? err.status,
    code: err.response?.data?.code ?? err.data?.code ?? err.code,
  };
};

export const isWikiTreeChangedError = (error: unknown): boolean => {
  const { status, code } = extractErrorInfo(error);
  return (
    code === "wiki_tree_changed" ||
    (status === 409 && code !== "collection_not_empty" && code !== "wiki_tree_too_large" && code !== "wiki_page_scope")
  );
};

export const isCollectionNotEmptyError = (error: unknown): boolean => {
  const { code } = extractErrorInfo(error);
  return code === "collection_not_empty";
};

class ProjectWikiService extends APIService {
  constructor() {
    super(API_BASE_URL);
  }

  async listCollections(basePath: string): Promise<TWikiCollection[]> {
    const { data } = await this.get(`${basePath}/collections/`);
    return data as TWikiCollection[];
  }

  async createCollection(
    basePath: string,
    name: string,
    visibility: TWikiCollectionVisibility = "project"
  ): Promise<TWikiCollection> {
    const { data } = await this.post(`${basePath}/collections/`, { name, visibility });
    return data as TWikiCollection;
  }

  async renameCollection(basePath: string, collectionId: string, name: string): Promise<TWikiCollection> {
    const { data } = await this.patch(`${basePath}/collections/${collectionId}/`, { name });
    return data as TWikiCollection;
  }

  async deleteCollection(basePath: string, collectionId: string): Promise<void> {
    await this.delete(`${basePath}/collections/${collectionId}/`);
  }

  async reorderCollections(basePath: string, collectionIds: string[]): Promise<TWikiCollection[]> {
    const { data } = await this.put(`${basePath}/collections/order/`, { collection_ids: collectionIds });
    return data as TWikiCollection[];
  }

  async fetchTree(basePath: string, collectionId?: string | null): Promise<TWikiTreeNode[]> {
    const loadPages = async (cursor?: string, attempt = 0, page = 0): Promise<TWikiTreeNode[]> => {
      if (page >= 50) return [];
      try {
        const params: Record<string, string> = {};
        if (collectionId) params.collection_id = collectionId;
        if (cursor) params.cursor = cursor;
        const { data } = await this.get(`${basePath}/tree/`, { params });
        const payload = data as TWikiTreeResponse;
        const nodes = payload.nodes ?? [];
        if (!payload.next_cursor) return nodes;
        const rest = await loadPages(payload.next_cursor, attempt, page + 1);
        return [...nodes, ...rest];
      } catch (error) {
        if (cursor && attempt === 0 && isWikiTreeChangedError(error)) {
          return loadPages(undefined, 1, 0);
        }
        throw error;
      }
    };
    return loadPages();
  }

  async createPage(basePath: string, payload: TWikiCreatePagePayload): Promise<TWikiTreeNode> {
    const { data } = await this.post(`${basePath}/pages/`, payload);
    return data as TWikiTreeNode;
  }

  async movePage(basePath: string, pageId: string, payload: TWikiMovePagePayload): Promise<TWikiTreeNode> {
    const response = await this.post(`${basePath}/pages/${pageId}/move/`, payload);
    const workspaceSlug = extractWorkspaceSlugFromBasePath(basePath);
    if (response.status === 202 && workspaceSlug) {
      const pending = response.data as Partial<TPageAccessChangeStatus> | undefined;
      if (pending?.operation_id) {
        await workspaceWikiService.waitForAccessChange(workspaceSlug, pending.operation_id);
      }
      return {
        id: pageId,
        name: "",
        logo_props: null,
        parent_id: payload.parent_id,
        collection_id: payload.collection_id,
        position: 0,
        capabilities: { can_edit: true, can_move: true },
      };
    }
    return response.data as TWikiTreeNode;
  }

  async listCollectionMembers(basePath: string, collectionId: string): Promise<TWikiShareMember[]> {
    const { data } = await this.get(`${basePath}/collections/${collectionId}/members/`);
    if (Array.isArray(data)) return data as TWikiShareMember[];
    return ((data as { members?: TWikiShareMember[]; results?: TWikiShareMember[] })?.members ??
      (data as { results?: TWikiShareMember[] })?.results ??
      []) as TWikiShareMember[];
  }

  async upsertCollectionMember(
    basePath: string,
    collectionId: string,
    projectMemberId: string,
    role: TWikiShareRole
  ): Promise<TWikiShareMember | undefined> {
    const response = await this.put(`${basePath}/collections/${collectionId}/members/${projectMemberId}/`, { role });
    const workspaceSlug = extractWorkspaceSlugFromBasePath(basePath);
    if (workspaceSlug) {
      return workspaceWikiService.settleMaybePendingResponse<TWikiShareMember>(workspaceSlug, {
        status: response.status,
        data: response.data as TWikiShareMember | TPageAccessChangeStatus,
      });
    }
    return response.data as TWikiShareMember;
  }

  async removeCollectionMember(basePath: string, collectionId: string, projectMemberId: string): Promise<void> {
    const response = await this.delete(`${basePath}/collections/${collectionId}/members/${projectMemberId}/`);
    const workspaceSlug = extractWorkspaceSlugFromBasePath(basePath);
    if (workspaceSlug) {
      await workspaceWikiService.settleMaybePendingResponse<void>(workspaceSlug, {
        status: response.status,
        data: response.data as TPageAccessChangeStatus,
      });
    }
  }
}

export const projectWikiService = new ProjectWikiService();
