/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { useTranslation } from "@plane/i18n";
import type { TPageEmbedRefKind } from "@plane/types";
import { WorkspaceService } from "@/services/workspace.service";

const workspaceService = new WorkspaceService();

export async function searchPageLinkTargets(
  workspaceSlug: string,
  kind: TPageEmbedRefKind,
  query: string,
  sourceId?: string
) {
  const response = await workspaceService.searchEntity(workspaceSlug, { query_type: [kind], count: 10, query });
  if (kind === "page")
    return (response.page ?? []).flatMap(({ id, name }) =>
      id && id !== sourceId ? [{ id, name: name ?? "", projectId: undefined }] : []
    );
  return (response.issue ?? []).flatMap((item) =>
    item.id
      ? [
          {
            id: item.id,
            projectId: item.project_id ?? undefined,
            name: [`${item.project__identifier}-${item.sequence_id}`, item.name].join(" "),
          },
        ]
      : []
  );
}

export function PageLinkTargetPicker({
  workspaceSlug,
  kind,
  sourceId,
  disabled,
  onSelect,
}: {
  workspaceSlug: string;
  kind: TPageEmbedRefKind;
  sourceId?: string;
  disabled?: boolean;
  onSelect: (id: string, projectId?: string) => void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<{ query: string; items?: Awaited<ReturnType<typeof searchPageLinkTargets>> }>({
    query: "",
  });
  const term = query.trim();
  useEffect(() => {
    if (!term || disabled) return;
    let live = true;
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const items = await searchPageLinkTargets(workspaceSlug, kind, term, sourceId);
          if (live) setResult({ query: term, items });
        } catch {
          if (live) setResult({ query: term });
        }
      })();
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [disabled, kind, sourceId, term, workspaceSlug]);
  return (
    <div className="space-y-2">
      <label className="block">
        <span className="text-body-xs-medium">{t("common.search.label")}</span>
        <input
          className="w-full rounded border border-subtle bg-layer-1 p-2"
          type="search"
          value={query}
          maxLength={100}
          onChange={(e) => setQuery(e.target.value)}
          disabled={disabled}
        />
      </label>
      {term && (
        <div aria-live="polite">
          {result.query !== term ? (
            <p>{t("common.loading")}</p>
          ) : !result.items ? (
            <p role="alert">{t("common.something_went_wrong")}</p>
          ) : result.items.length === 0 ? (
            <p>{t("common.search.no_results.title")}</p>
          ) : (
            <ul className="max-h-60 space-y-1 overflow-y-auto">
              {result.items.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => onSelect(item.id, item.projectId)}
                    className="w-full rounded p-2 text-left hover:bg-layer-2"
                  >
                    {item.name || t("wiki_collections.list.untitled")}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
