/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

export enum EWorkItemEmbedAttributeNames {
  ID = "id",
  ENTITY_IDENTIFIER = "entity_identifier",
  PROJECT_IDENTIFIER = "project_identifier",
  WORKSPACE_IDENTIFIER = "workspace_identifier",
  ENTITY_NAME = "entity_name",
  REF_ID = "ref_id",
  KIND = "kind",
  BLOCK_ID = "block_id",
}

export type TWorkItemEmbedAttributes = {
  [EWorkItemEmbedAttributeNames.ID]: string | undefined;
  [EWorkItemEmbedAttributeNames.ENTITY_IDENTIFIER]: string | undefined;
  [EWorkItemEmbedAttributeNames.PROJECT_IDENTIFIER]: string | undefined;
  [EWorkItemEmbedAttributeNames.WORKSPACE_IDENTIFIER]: string | undefined;
  [EWorkItemEmbedAttributeNames.ENTITY_NAME]: string | undefined;
  [EWorkItemEmbedAttributeNames.REF_ID]?: string | null;
  [EWorkItemEmbedAttributeNames.KIND]?: "issue" | "page";
  [EWorkItemEmbedAttributeNames.BLOCK_ID]?: string | null;
};
