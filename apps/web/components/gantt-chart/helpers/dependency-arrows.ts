/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { sortBy } from "lodash-es";
import { BLOCK_HEIGHT } from "../constants";

export type TGanttDependencyBlock = {
  id: string;
  rowIndex: number;
  marginLeft: number;
  width: number;
  hasDates: boolean;
};

export type TGanttDependencyRelation = {
  /** 被阻塞项 ID（箭头起点） */
  blockedIssueId: string;
  /** 阻塞项 ID（箭头终点） */
  blockerIssueId: string;
};

export type TGanttDependencyArrowPath = {
  key: string;
  blockedIssueId: string;
  blockerIssueId: string;
  path: string;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  isHighlighted: boolean;
};

const CORNER_RADIUS = 4;
const PORT_STAGGER_PX = 4;
const MAX_PORT_OFFSET_PX = 8;
const MIN_FORWARD_GAP_PX = 20;
const STUB_BASE_PX = 12;
const LANE_STEP_PX = 6;
const LANE_MODULO = 5;

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

const getCenteredOffset = (index: number, total: number): number => {
  if (total <= 1) return 0;
  return clamp((index - (total - 1) / 2) * PORT_STAGGER_PX, -MAX_PORT_OFFSET_PX, MAX_PORT_OFFSET_PX);
};

/**
 * 将正交折线顶点序列转换为带圆角拐点的 SVG path 字符串。
 */
export const buildRoundedOrthogonalPath = (points: { x: number; y: number }[], radius = CORNER_RADIUS): string => {
  if (points.length === 0) return "";
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;

  // 合并共线连续点，避免零长度线段产生畸形拐角
  const compact: { x: number; y: number }[] = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const prev = compact[compact.length - 1];
    const curr = points[i];
    if (Math.abs(curr.x - prev.x) < 0.5 && Math.abs(curr.y - prev.y) < 0.5) continue;
    if (compact.length >= 2) {
      const prev2 = compact[compact.length - 2];
      const sameX = Math.abs(prev2.x - prev.x) < 0.5 && Math.abs(prev.x - curr.x) < 0.5;
      const sameY = Math.abs(prev2.y - prev.y) < 0.5 && Math.abs(prev.y - curr.y) < 0.5;
      if (sameX || sameY) {
        compact[compact.length - 1] = curr;
        continue;
      }
    }
    compact.push(curr);
  }

  if (compact.length <= 2) {
    return compact.map((pt, idx) => `${idx === 0 ? "M" : "L"} ${pt.x} ${pt.y}`).join(" ");
  }

  const commands: string[] = [`M ${compact[0].x} ${compact[0].y}`];
  for (let i = 1; i < compact.length - 1; i++) {
    const prev = compact[i - 1];
    const curr = compact[i];
    const next = compact[i + 1];

    const dx1 = curr.x - prev.x;
    const dy1 = curr.y - prev.y;
    const len1 = Math.hypot(dx1, dy1);

    const dx2 = next.x - curr.x;
    const dy2 = next.y - curr.y;
    const len2 = Math.hypot(dx2, dy2);

    const r = Math.min(radius, len1 / 2, len2 / 2);
    if (r < 0.5) {
      commands.push(`L ${curr.x} ${curr.y}`);
      continue;
    }

    const beforeX = curr.x - (dx1 / len1) * r;
    const beforeY = curr.y - (dy1 / len1) * r;
    const afterX = curr.x + (dx2 / len2) * r;
    const afterY = curr.y + (dy2 / len2) * r;

    commands.push(`L ${beforeX} ${beforeY}`);
    commands.push(`Q ${curr.x} ${curr.y} ${afterX} ${afterY}`);
  }

  const last = compact[compact.length - 1];
  commands.push(`L ${last.x} ${last.y}`);
  return commands.join(" ");
};

/**
 * 计算甘特图依赖连线（blocked-by）：
 * 起点为被阻塞项左端（start_date），终点为阻塞项右端（target_date）。
 * 通过出/入端微错位、水平通道分道与行间空隙绕行，避免重叠并保持交叉层级清晰。
 */
export const computeGanttDependencyArrows = ({
  blocks,
  relations,
  activeBlockId = null,
  blockHeight = BLOCK_HEIGHT,
}: {
  blocks: TGanttDependencyBlock[];
  relations: TGanttDependencyRelation[];
  activeBlockId?: string | null;
  blockHeight?: number;
}): TGanttDependencyArrowPath[] => {
  const blockMap = new Map<string, TGanttDependencyBlock>();
  for (const block of blocks) {
    if (block.hasDates && Number.isFinite(block.marginLeft) && Number.isFinite(block.width)) {
      blockMap.set(block.id, block);
    }
  }

  // 去重并过滤掉任一端不可见或自指的边
  const deduped = new Map<string, TGanttDependencyRelation>();
  for (const rel of relations) {
    if (!rel.blockedIssueId || !rel.blockerIssueId || rel.blockedIssueId === rel.blockerIssueId) continue;
    if (!blockMap.has(rel.blockedIssueId) || !blockMap.has(rel.blockerIssueId)) continue;
    const key = `${rel.blockedIssueId}->${rel.blockerIssueId}`;
    if (!deduped.has(key)) deduped.set(key, rel);
  }

  const validEdges = sortBy(Array.from(deduped.values()), [
    (edge) => blockMap.get(edge.blockedIssueId)!.rowIndex,
    (edge) => blockMap.get(edge.blockerIssueId)!.rowIndex,
  ]);

  // 统计每个块作为起点 / 终点的端口列表，用于分槽防重叠
  const outgoingEdges = new Map<string, string[]>();
  const incomingEdges = new Map<string, string[]>();
  for (const edge of validEdges) {
    const key = `${edge.blockedIssueId}->${edge.blockerIssueId}`;
    const outList = outgoingEdges.get(edge.blockedIssueId) ?? [];
    outList.push(key);
    outgoingEdges.set(edge.blockedIssueId, outList);

    const inList = incomingEdges.get(edge.blockerIssueId) ?? [];
    inList.push(key);
    incomingEdges.set(edge.blockerIssueId, inList);
  }

  return validEdges.map((edge, edgeIdx) => {
    const key = `${edge.blockedIssueId}->${edge.blockerIssueId}`;
    const blocked = blockMap.get(edge.blockedIssueId)!;
    const blocker = blockMap.get(edge.blockerIssueId)!;

    const outList = outgoingEdges.get(edge.blockedIssueId) ?? [key];
    const inList = incomingEdges.get(edge.blockerIssueId) ?? [key];
    const outIdx = outList.indexOf(key);
    const inIdx = inList.indexOf(key);

    const startX = blocked.marginLeft;
    const startY = blocked.rowIndex * blockHeight + blockHeight / 2 + getCenteredOffset(outIdx, outList.length);

    const endX = blocker.marginLeft + blocker.width;
    const endY = blocker.rowIndex * blockHeight + blockHeight / 2 + getCenteredOffset(inIdx, inList.length);

    const lane = edgeIdx % LANE_MODULO;
    const laneOffset = (lane - Math.floor(LANE_MODULO / 2)) * LANE_STEP_PX;

    let points: { x: number; y: number }[];
    if (startX - endX >= MIN_FORWARD_GAP_PX) {
      // 常规顺排（被阻塞项开始于阻塞项结束之后）：3 段 S/Z 形正交折线
      const rawMidX = (startX + endX) / 2 + laneOffset;
      const midX = clamp(rawMidX, endX + 8, startX - 8);
      points = [
        { x: startX, y: startY },
        { x: midX, y: startY },
        { x: midX, y: endY },
        { x: endX, y: endY },
      ];
    } else {
      // 日期交叠或逆序：经由两项各自左/右外侧短桩 + 行间空隙走廊绕行，避免穿过条块本体
      const outX = startX - (STUB_BASE_PX + lane * 4);
      const inX = endX + (STUB_BASE_PX + ((edgeIdx + 2) % LANE_MODULO) * 4);
      const corridorBase =
        blocked.rowIndex < blocker.rowIndex
          ? (blocked.rowIndex + 1) * blockHeight - 3
          : blocked.rowIndex * blockHeight + 3;
      const corridorY = corridorBase + clamp((lane - 2) * 2, -4, 4);

      points = [
        { x: startX, y: startY },
        { x: outX, y: startY },
        { x: outX, y: corridorY },
        { x: inX, y: corridorY },
        { x: inX, y: endY },
        { x: endX, y: endY },
      ];
    }

    const isHighlighted = activeBlockId === edge.blockedIssueId || activeBlockId === edge.blockerIssueId;

    return {
      key,
      blockedIssueId: edge.blockedIssueId,
      blockerIssueId: edge.blockerIssueId,
      path: buildRoundedOrthogonalPath(points),
      startX,
      startY,
      endX,
      endY,
      isHighlighted,
    };
  });
};
