/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { TLogoProps } from "../common";
import type { EPageAccess } from "../enums";
import type { TPageExtended } from "./extended";

export type TPage = {
  access: EPageAccess | undefined;
  archived_at: string | null | undefined;
  color: string | undefined;
  created_at: Date | undefined;
  created_by: string | undefined;
  description_json: object | undefined;
  description_html: string | undefined;
  id: string | undefined;
  is_favorite: boolean;
  is_locked: boolean;
  label_ids: string[] | undefined;
  wiki_label_ids?: string[] | undefined;
  collection_id?: string | null | undefined;
  parent_id?: string | null | undefined;
  sharing_mode?: TWikiSharingMode | undefined;
  content_revision?: string | undefined;
  capabilities?: Partial<TWikiPageCapabilities> | undefined;
  name: string | undefined;
  owned_by: string | undefined;
  project_ids?: string[] | undefined;
  updated_at: Date | undefined;
  updated_by: string | undefined;
  workspace: string | undefined;
  logo_props: TLogoProps | undefined;
  deleted_at: Date | undefined;
} & TPageExtended;

export type TLiveTokenMode = "viewer" | "editor";

export type TLiveTokenResponse = {
  can_write_schema_v2?: boolean;
  token: string;
  expires_at: string;
  mode: TLiveTokenMode;
  room: string;
  epoch: string;
  content_revision: string;
  protocol: 2;
};

export type TPageAccessChangeStatus = {
  operation_id: string;
  status: "pending" | "applied";
};

export type TWikiPageView = "all" | "shared" | "private" | "archived";
export type TWikiCollectionVisibility = "project" | "restricted";
export type TWikiShareRole = "viewer" | "editor";
export type TWikiSharingMode = "inherit" | "members";

export type TWikiActorSummary = {
  id: string;
  name: string;
  avatar_url: string | null;
};

export type TWikiPageCapabilities = {
  can_read: boolean;
  can_edit: boolean;
  can_comment: boolean;
  can_share: boolean;
  can_subscribe: boolean;
  can_export: boolean;
};

export type TWikiPageListItem = {
  id: string;
  name: string;
  project_id: string;
  collection_id: string | null;
  parent_id: string | null;
  archived_at: string | null;
  updated_at: string;
  owner: TWikiActorSummary | null;
  label_ids: string[];
  capabilities: TWikiPageCapabilities;
};

export type TWikiPageDetail = TWikiPageListItem & {
  content_revision: string;
  wiki_label_ids?: string[];
  sharing_mode?: TWikiSharingMode;
  is_locked?: boolean;
  access?: EPageAccess;
  logo_props?: TLogoProps;
};

export type TWikiCollectionProjection = {
  id: string;
  project_id: string;
  name: string;
  visibility: TWikiCollectionVisibility;
  position: number;
  visible_page_count: number;
  capabilities: {
    can_edit: boolean;
    can_manage: boolean;
  };
};

export type TWikiPageLabel = {
  id: string;
  name: string;
  color: string;
};

export type TWikiShareMember = {
  project_member_id: string;
  user: TWikiActorSummary;
  role: TWikiShareRole;
};

export type TPageSharingResponse = {
  sharing_mode: TWikiSharingMode;
  members: TWikiShareMember[];
};

export type TPageCommentKind = "page" | "inline";
export type TPageCommentState = "open" | "resolved";

export type TPageWorkItemLinkSource = "manual" | "selection" | "embed";

export type TPageWorkItemLink = {
  issue_id: string;
  project_id: string;
  identifier: string;
  title: string;
  sources: TPageWorkItemLinkSource[];
};

export type TWorkItemPageLink = {
  id: string;
  name: string;
  project_id: string;
  sources: TPageWorkItemLinkSource[];
};

export type TPageEmbedRefKind = "issue" | "page";
export type TPageEmbedRef = { ref_id: string; kind: TPageEmbedRefKind };
export type TResolvedPageEmbedRef =
  | { ref_id: string; status: "unavailable" }
  | {
      ref_id: string;
      status: "ok";
      target: {
        id: string;
        kind: TPageEmbedRefKind;
        title: string;
        project_id: string;
        identifier?: string;
        href: string;
      };
    };

export type TCreatePageWorkItem = {
  target_project_id: string;
  selection: TPageCommentSelection;
  title?: string;
  copy_selected_text: boolean;
};

export type TCreatedPageWorkItem = {
  work_item: { id: string; project_id: string; identifier: string; title: string };
  link: { page_id: string; issue_id: string };
  embed_ref_id?: string;
};

export type TPageCommentSelection = {
  revision: string;
  from: string;
  to: string;
  block_id: string;
  quote: string;
  prefix?: string;
  suffix?: string;
};

export type TPageCommentAnchor = {
  anchor_id: string;
  from: string;
  to: string;
  block_id: string;
  quote: string;
  prefix?: string;
  suffix?: string;
  state: "attached" | "orphaned";
};

export type TPageCommentThreadCapabilities = {
  can_reply: boolean;
  can_resolve: boolean;
  can_reopen: boolean;
  can_delete: boolean;
};

export type TPageCommentThread = {
  id: string;
  kind: TPageCommentKind;
  state: TPageCommentState;
  state_revision: string | number;
  anchor: TPageCommentAnchor | null;
  author: TWikiActorSummary | null;
  created_at: string;
  resolved_at: string | null;
  resolved_by: TWikiActorSummary | null;
  last_comment_at: string;
  comment_count?: number;
  preview_comment?: TPageComment | null;
  capabilities: TPageCommentThreadCapabilities;
};

export type TPageCommentCapabilities = {
  can_edit: boolean;
  can_delete: boolean;
};

export type TPageComment = {
  id: string;
  thread_id: string;
  author: TWikiActorSummary | null;
  body: string | null;
  created_at: string;
  updated_at: string;
  deleted: boolean;
  capabilities: TPageCommentCapabilities;
};

export type TWikiCursorPage<T> = {
  results: T[];
  next_cursor: string | null;
};

// page filters
export type TPageNavigationTabs = "public" | "private" | "archived";

export type TPageFiltersSortKey = "name" | "created_at" | "updated_at" | "opened_at";

export type TPageFiltersSortBy = "asc" | "desc";

export type TPageFilterProps = {
  created_at?: string[] | null;
  created_by?: string[] | null;
  favorites?: boolean;
  labels?: string[] | null;
};

export type TPageFilters = {
  searchQuery: string;
  sortKey: TPageFiltersSortKey;
  sortBy: TPageFiltersSortBy;
  filters?: TPageFilterProps;
};

export type TPageEmbedType = "mention" | "issue";

export type TPageVersion = {
  created_at: string;
  created_by: string;
  deleted_at: string | null;
  description_binary?: string | null;
  description_html?: string | null;
  description_json?: object;
  id: string;
  last_saved_at: string;
  owned_by: string;
  page: string;
  updated_at: string;
  updated_by: string | TWikiActorSummary | null;
  workspace: string;
  source_revision?: string | null;
  saved_by?: TWikiActorSummary | null;
  saved_at?: string;
  title?: string | null;
  revision?: string | null;
  contributors?: TWikiActorSummary[];
  attribution_state?: "recorded" | "legacy_unknown";
};

export type TPageAttributionState = "recorded" | "legacy_unknown";

export type TPageVersionSnapshot = {
  id: string | null;
  revision: string | null;
  title: string | null;
  description_json: object;
  description_html: string;
  saved_at: string;
  saved_by: TWikiActorSummary | null;
  updated_by: TWikiActorSummary | null;
  contributors: TWikiActorSummary[];
  attribution_state: TPageAttributionState;
};

export type TWikiVersionDiffSegmentOp = "keep" | "insert" | "delete";

export type TWikiVersionDiffSegment = {
  op: TWikiVersionDiffSegmentOp;
  text: string;
};

export type TWikiVersionDiffChangeOp = "keep" | "insert" | "delete" | "update" | "move";

export type TWikiVersionDiffChange = {
  op: TWikiVersionDiffChangeOp;
  block_id: string;
  base_path?: number[];
  head_path?: number[];
  segments?: TWikiVersionDiffSegment[];
  contributors: TWikiActorSummary[];
  attribution_state: TPageAttributionState;
};

export type TWikiVersionDiffResponse = {
  base: TPageVersionSnapshot;
  head: TPageVersionSnapshot;
  mode: "structured" | "block_only";
  changes: TWikiVersionDiffChange[];
  truncated: boolean;
};

export type TWikiPresenceCursor = {
  anchor: string;
  head: string;
};

export type TWikiPresenceUser = {
  id: string;
  name: string;
  avatar_url: string | null;
  color: string;
};

export type TWikiPresenceEntry = {
  v: 1;
  client_id: number;
  clock: number;
  user: TWikiPresenceUser;
  mode: "viewer" | "editor";
  cursor: TWikiPresenceCursor | null;
};

export type TPageSubscriptionResponse = {
  subscribed: boolean;
};

export type TPageSubscriber = TWikiActorSummary & {
  subscribed_at?: string;
};

export type TWikiExportFormat = "markdown" | "html" | "pdf";

export type TWikiExportStatus = "queued" | "processing" | "completed" | "failed" | "expired";

export type TWikiExportCreatePayload = {
  page_ids: string[];
  include_children?: boolean;
  format: TWikiExportFormat;
  no_assets?: boolean;
};

export type TWikiExportJob = {
  id: string;
  status: TWikiExportStatus;
  format: TWikiExportFormat;
  expires_at: string | null;
  failure_code?: string | null;
  download_url?: string | null;
};

export type TDocumentPayload = {
  description_binary: string;
  description_html: string;
  description_json: object;
};

export type TWebhookConnectionQueryParams = {
  documentType: "project_page" | "team_page" | "workspace_page";
  projectId?: string;
  teamId?: string;
  workspaceSlug: string;
};
