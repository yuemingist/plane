/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { orderBy } from "lodash-es";
import type { TWikiTreeNode } from "@/services/project/project-wiki.service";

export type TWikiTreeBranch = TWikiTreeNode & {
  children: TWikiTreeBranch[];
};

export function buildWikiTree(nodes: TWikiTreeNode[]): TWikiTreeBranch[] {
  const byId = new Map<string, TWikiTreeBranch>();
  const childrenMap = new Map<string | null, TWikiTreeBranch[]>();

  for (const node of nodes) {
    byId.set(node.id, {
      id: node.id,
      name: node.name,
      logo_props: node.logo_props,
      parent_id: node.parent_id,
      collection_id: node.collection_id,
      position: node.position,
      capabilities: node.capabilities,
      children: [],
    });
  }

  for (const node of nodes) {
    const branch = byId.get(node.id)!;
    const parentId = node.parent_id && byId.has(node.parent_id) ? node.parent_id : null;
    const list = childrenMap.get(parentId) ?? [];
    list.push(branch);
    childrenMap.set(parentId, list);
  }

  for (const [parentId, siblings] of childrenMap.entries()) {
    const sorted = orderBy(siblings, ["position", "id"], ["asc", "asc"]);
    if (parentId === null) continue;
    const parent = byId.get(parentId);
    if (parent) parent.children = sorted;
  }

  return orderBy(childrenMap.get(null) ?? [], ["position", "id"], ["asc", "asc"]);
}

export function getSubtreeIds(nodes: TWikiTreeNode[], rootId: string): Set<string> {
  const childrenByParent = new Map<string, string[]>();
  for (const node of nodes) {
    if (!node.parent_id) continue;
    const list = childrenByParent.get(node.parent_id) ?? [];
    list.push(node.id);
    childrenByParent.set(node.parent_id, list);
  }

  const result = new Set<string>();
  const stack = [rootId];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (result.has(current)) continue;
    result.add(current);
    const children = childrenByParent.get(current);
    if (children) stack.push(...children);
  }
  return result;
}

export function swapOrderIds(ids: string[], index: number, direction: "up" | "down"): string[] {
  const targetIndex = direction === "up" ? index - 1 : index + 1;
  if (index < 0 || targetIndex < 0 || index >= ids.length || targetIndex >= ids.length) return ids;
  const next = [...ids];
  const current = next[index]!;
  next[index] = next[targetIndex]!;
  next[targetIndex] = current;
  return next;
}

export function getSiblingBeforeIdAfterStep(
  siblings: TWikiTreeNode[],
  nodeId: string,
  direction: "up" | "down"
): string | null | undefined {
  const ordered = orderBy(siblings, ["position", "id"], ["asc", "asc"]);
  const index = ordered.findIndex((item) => item.id === nodeId);
  if (index === -1) return undefined;
  if (direction === "up") {
    if (index === 0) return undefined;
    return ordered[index - 1]?.id ?? null;
  }
  if (index >= ordered.length - 1) return undefined;
  return ordered[index + 2]?.id ?? null;
}

export function getParentDisplayCandidates(
  nodes: TWikiTreeNode[],
  excludeIds?: Set<string>
): { id: string; label: string }[] {
  const branches = buildWikiTree(nodes);
  const items: { id: string; label: string }[] = [];

  const visit = (branch: TWikiTreeBranch, depth: number) => {
    if (excludeIds?.has(branch.id)) return;
    const indent = depth > 0 ? `${"— ".repeat(depth)}` : "";
    items.push({ id: branch.id, label: `${indent}${branch.name}` });
    for (const child of branch.children) {
      visit(child, depth + 1);
    }
  };

  for (const root of branches) {
    visit(root, 0);
  }
  return items;
}
