/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { Link } from "react-router";
import {
  ChatOutline,
  CyclesOutline,
  IntakeOutline,
  ModuleOutline,
  PagesOutline,
  ProjectsOutline,
  ViewsOutline,
  WorkItemsOutline,
} from "@makeplane/propel/icons";
import { useTranslation } from "@plane/i18n";
import type { IAdvancedSearchResultItem, TAdvancedSearchEntity } from "@plane/types";
import { calculateTimeAgo } from "@plane/utils";
import { HighlightText } from "./highlight-text";

type EntityKind = Exclude<TAdvancedSearchEntity, "all">;

const ENTITY_ICON_MAP: Record<EntityKind, React.ComponentType<{ className?: string }>> = {
  issue: WorkItemsOutline,
  project: ProjectsOutline,
  page: PagesOutline,
  comment: ChatOutline,
  cycle: CyclesOutline,
  module: ModuleOutline,
  issue_view: ViewsOutline,
  intake: IntakeOutline,
};

type Props = {
  item: IAdvancedSearchResultItem;
  tokens: string[];
};

export function SearchResultCard({ item, tokens }: Props) {
  const { t, currentLocale } = useTranslation();
  const IconComponent = ENTITY_ICON_MAP[item.kind] ?? WorkItemsOutline;
  const issueBadge =
    item.project?.identifier && item.sequence_id
      ? `${item.project.identifier}-${item.sequence_id}`
      : item.project?.identifier;

  return (
    <Link
      to={item.link}
      className="group block rounded-lg border border-subtle bg-surface-1 px-4 py-3 transition-colors hover:border-strong hover:bg-layer-1"
      data-testid={`search-result-card-${item.kind}-${item.id}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md border border-subtle bg-layer-2 text-secondary">
            <IconComponent className="size-4" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              {issueBadge && (
                <span className="font-mono shrink-0 rounded-sm bg-layer-2 px-1.5 py-0.5 text-caption-sm-medium text-tertiary">
                  {issueBadge}
                </span>
              )}
              <span className="shrink-0 rounded-sm border border-subtle px-1.5 py-0.5 text-caption-sm-regular text-tertiary">
                {t(`common.advanced_search.entities.${item.kind}`)}
              </span>
              <h3 className="min-w-0 truncate text-body-sm-medium text-primary group-hover:text-accent-primary">
                <HighlightText text={item.title} tokens={tokens} />
              </h3>
            </div>

            {item.excerpt && (
              <p
                className="mt-1.5 line-clamp-2 text-body-xs-regular text-secondary"
                data-testid="search-result-excerpt"
              >
                <HighlightText text={item.excerpt} tokens={tokens} />
              </p>
            )}
          </div>
        </div>

        <div className="flex shrink-0 flex-col items-end gap-1 text-caption-sm-regular text-tertiary">
          <span>{calculateTimeAgo(item.updated_at, currentLocale)}</span>
          {item.match_source && (
            <span className="text-[11px] text-placeholder">
              {t(`common.advanced_search.match_source.${item.match_source}`)}
            </span>
          )}
        </div>
      </div>
    </Link>
  );
}
