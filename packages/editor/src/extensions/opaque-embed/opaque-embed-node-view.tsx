/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { NodeViewProps } from "@tiptap/react";
import { NodeViewWrapper } from "@tiptap/react";
import { LockOutline, PagesOutline, WorkItemsOutline } from "@makeplane/propel/icons";
import React, { useEffect, useState } from "react";
import { useTranslation } from "@plane/i18n";
import { isValidAssetId } from "@plane/utils";
// types
import type { TEmbedHandler, TEmbedRefKind, TEmbedRefResolvedItem } from "@/types";

function safeHref(href: string | undefined) {
  return href && /^\/(?!\/)[^\\\s]*$/u.test(href) ? href : undefined;
}

type OpaqueEmbedNodeViewProps = {
  nodeProps: NodeViewProps;
  kind: TEmbedRefKind;
  embedHandler?: TEmbedHandler;
};

export const OpaqueEmbedNodeView: React.FC<OpaqueEmbedNodeViewProps> = ({ nodeProps, kind, embedHandler }) => {
  const { t } = useTranslation();
  const { node } = nodeProps;
  const refId = typeof node.attrs.ref_id === "string" && isValidAssetId(node.attrs.ref_id) ? node.attrs.ref_id : null;
  const blockId = typeof node.attrs.block_id === "string" ? node.attrs.block_id : undefined;
  const [result, setResult] = useState<{ handler: TEmbedHandler; item: TEmbedRefResolvedItem } | null>(null);

  useEffect(() => {
    if (!refId || !embedHandler) return;
    let generation = 0;
    let disposed = false;
    const refresh = () => {
      if (document.visibilityState === "hidden") return;
      const request = ++generation;
      // Hide any old data on focus or a scheduled ACL check, before waiting for the response.
      setResult(null);
      void (async () => {
        try {
          const resolved = await embedHandler.resolveEmbedRef(refId);
          if (!disposed && request === generation && resolved.ref_id === refId) {
            setResult({ handler: embedHandler, item: resolved });
          }
        } catch {
          if (!disposed && request === generation) {
            setResult({ handler: embedHandler, item: { ref_id: refId, status: "unavailable" } });
          }
        }
      })();
    };
    const visibility = () => {
      if (document.visibilityState === "hidden") {
        generation++;
        setResult(null);
      } else refresh();
    };
    refresh();
    const timer = setInterval(refresh, 30_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      disposed = true;
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [embedHandler, refId]);

  const item = result?.handler === embedHandler && result?.item.ref_id === refId ? result.item : undefined;
  const target = item?.status === "ok" && item.target.kind === kind ? item.target : undefined;
  const href = safeHref(target?.href);
  return (
    <NodeViewWrapper
      as="div"
      data-ref-id={refId ?? undefined}
      data-kind={kind}
      data-block-id={blockId}
      className="my-2 select-none"
    >
      <div contentEditable={false}>
        {refId && embedHandler && !item ? (
          <div className="border-custom-border-200 bg-custom-background-90 text-xs text-custom-text-300 flex items-center gap-2 rounded-lg border px-3 py-2">
            <span className="bg-custom-background-80 h-3 w-3 animate-pulse rounded-full" />
            <span>{t("common.loading")}</span>
          </div>
        ) : target && href ? (
          <a
            href={href}
            className="border-custom-border-200 bg-custom-background-90 hover:border-custom-border-300 hover:bg-custom-background-80 flex items-center justify-between gap-3 rounded-lg border px-3 py-2 no-underline transition-colors"
          >
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="bg-custom-background-100 text-custom-text-200 flex h-6 w-6 shrink-0 items-center justify-center rounded">
                {target.kind === "issue" ? (
                  <WorkItemsOutline className="size-3.5" />
                ) : (
                  <PagesOutline className="size-3.5" />
                )}
              </span>
              {target.identifier && (
                <span className="bg-custom-background-80 text-custom-text-300 shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium">
                  {target.identifier}
                </span>
              )}
              <span className="text-sm text-custom-text-100 truncate font-medium">{target.title}</span>
            </div>
            <span className="text-custom-text-400 shrink-0 text-[11px]">
              {t(kind === "issue" ? "wiki_links.work_items" : "common.pages")}
            </span>
          </a>
        ) : (
          <div className="border-custom-border-200 bg-custom-background-90 text-xs text-custom-text-300 flex items-center gap-2 rounded-lg border px-3 py-2">
            <LockOutline className="text-custom-text-400 size-3.5 shrink-0" />
            <span>{t("wiki_links.unavailable")}</span>
          </div>
        )}
      </div>
    </NodeViewWrapper>
  );
};
