/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

export const BRANCH_NAME_MAX_LENGTH = 60;

/**
 * Builds a git-safe branch name `{sequence_id}-{slug(name)}`, lowercased,
 * with spaces/symbols normalized to `-`, invalid characters stripped, and
 * total length capped at 60 characters without trailing hyphens.
 */
export function buildWorkItemBranchName(sequenceId: number | string | undefined | null, name: string): string {
  const prefix = sequenceId !== undefined && sequenceId !== null ? String(sequenceId).trim() : "";
  const slug = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  const combined = prefix && slug ? `${prefix}-${slug}` : prefix || slug;
  return combined.slice(0, BRANCH_NAME_MAX_LENGTH).replace(/-+$/g, "");
}
