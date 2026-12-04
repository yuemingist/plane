/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { Attributes } from "@tiptap/core";
import type { TEmbedRefKind } from "@/types";
import { blockIdentityHTML, sanitizeAssetId, sanitizeBlockId } from "../advanced-block-utils";

export function opaqueEmbedAttributes(kind: TEmbedRefKind): Attributes {
  return {
    ref_id: {
      default: null,
      parseHTML: (element) => sanitizeAssetId(element.getAttribute("data-ref-id")),
      rendered: false,
    },
    kind: { default: kind, parseHTML: () => kind, rendered: false },
    block_id: {
      default: null,
      parseHTML: (element) =>
        sanitizeBlockId(element.getAttribute("data-block-id")) ?? sanitizeBlockId(element.getAttribute("data-id")),
      rendered: false,
    },
  };
}

export function opaqueEmbedHTML(
  kind: TEmbedRefKind,
  attrs: Record<string, unknown>,
  HTMLAttributes: Record<string, unknown>
) {
  const ref = sanitizeAssetId(attrs.ref_id);
  const block = sanitizeBlockId(attrs.block_id);
  return {
    ...blockIdentityHTML(HTMLAttributes),
    ...(ref ? { "data-ref-id": ref, "data-kind": kind } : {}),
    ...(block ? { "data-block-id": block } : {}),
  };
}
