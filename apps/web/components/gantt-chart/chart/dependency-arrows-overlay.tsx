/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useMemo } from "react";
import { observer } from "mobx-react";
// hooks
import { useIssueDetail } from "@/hooks/store/use-issue-detail";
import { useTimeLineChartStore } from "@/hooks/use-timeline-chart";
// local imports
import { BLOCK_HEIGHT } from "../constants";
import type { TGanttDependencyBlock, TGanttDependencyRelation } from "../helpers/dependency-arrows";
import { computeGanttDependencyArrows } from "../helpers/dependency-arrows";

type Props = {
  blockIds: string[];
  showAllBlocks: boolean;
  itemsContainerWidth: number;
};

/**
 * 甘特图 blocked-by 依赖连线图层：
 * 起点为被阻塞项左端（start_date），终点箭头指向阻塞项右端（target_date）。
 */
export const DependencyArrowsOverlay = observer(function DependencyArrowsOverlay(props: Props) {
  const { blockIds, showAllBlocks, itemsContainerWidth } = props;
  // stores
  const { activeBlockId, getBlockById } = useTimeLineChartStore();
  const {
    relation: { getRelationByIssueIdRelationType },
  } = useIssueDetail();

  const { visibleBlocks, relations, rowCount } = useMemo(() => {
    const blocks: TGanttDependencyBlock[] = [];
    const rels: TGanttDependencyRelation[] = [];
    let currentRow = 0;

    for (const blockId of blockIds) {
      const block = getBlockById(blockId);
      const hasDates = !!(block?.start_date || block?.target_date);
      if (!block || !block.data || (!showAllBlocks && !hasDates)) continue;

      blocks.push({
        id: block.id,
        rowIndex: currentRow,
        marginLeft: block.position?.marginLeft ?? 0,
        width: block.position?.width ?? 0,
        hasDates,
      });

      const blockedByIds = getRelationByIssueIdRelationType(block.id, "blocked_by") ?? [];
      for (const blockerId of blockedByIds) {
        rels.push({
          blockedIssueId: block.id,
          blockerIssueId: blockerId,
        });
      }

      currentRow += 1;
    }

    return { visibleBlocks: blocks, relations: rels, rowCount: currentRow };
  }, [blockIds, getBlockById, getRelationByIssueIdRelationType, showAllBlocks]);

  const arrows = computeGanttDependencyArrows({
    blocks: visibleBlocks,
    relations,
    activeBlockId,
    blockHeight: BLOCK_HEIGHT,
  });

  if (arrows.length === 0) return null;

  const baseArrows = arrows.filter((arrow) => !arrow.isHighlighted);
  const activeArrows = arrows.filter((arrow) => arrow.isHighlighted);
  const svgHeight = Math.max(rowCount * BLOCK_HEIGHT, BLOCK_HEIGHT);

  return (
    <svg
      aria-hidden="true"
      className="pointer-events-none absolute top-0 left-0 z-[6] overflow-visible"
      width={itemsContainerWidth}
      height={svgHeight}
    >
      <defs>
        <marker id="gantt-dep-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
          <path d="M 0 1 L 7 4 L 0 7 z" className="fill-amber-500/80" />
        </marker>
        <marker
          id="gantt-dep-arrow-active"
          viewBox="0 0 8 8"
          refX="7"
          refY="4"
          markerWidth="6"
          markerHeight="6"
          orient="auto"
        >
          <path d="M 0 1 L 7 4 L 0 7 z" className="fill-danger-primary" />
        </marker>
      </defs>

      {baseArrows.map((arrow) => (
        <g key={arrow.key}>
          <path
            d={arrow.path}
            fill="none"
            className="stroke-amber-500/60 transition-opacity"
            strokeWidth={1.5}
            markerEnd="url(#gantt-dep-arrow)"
          />
          <circle cx={arrow.startX} cy={arrow.startY} r={2.5} className="fill-amber-500/75" />
        </g>
      ))}

      {activeArrows.map((arrow) => (
        <g key={arrow.key}>
          {/* 底部同色描边垫层，保证交叉连线的高亮层级清晰 */}
          <path d={arrow.path} fill="none" className="stroke-surface-1/80" strokeWidth={4} />
          <path
            d={arrow.path}
            fill="none"
            className="stroke-danger-primary"
            strokeWidth={2}
            markerEnd="url(#gantt-dep-arrow-active)"
          />
          <circle cx={arrow.startX} cy={arrow.startY} r={3} className="fill-danger-primary" />
        </g>
      ))}
    </svg>
  );
});
