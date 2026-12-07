/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { NodeViewProps } from "@tiptap/react";
import { NodeViewWrapper, ReactNodeViewRenderer } from "@tiptap/react";
import { useEffect, useId, useState } from "react";
import { useTranslation } from "@plane/i18n";
import { generateRandomUUID } from "@plane/utils";
import { useSchemaV2Editable } from "@/hooks/use-schema-v2-editable";
import {
  clampTextLength,
  extractMermaidSandboxSvg,
  isSafeMermaidSource,
  MAX_MERMAID_CODE_LENGTH,
} from "../advanced-block-utils";
import { canWriteSchemaV2 } from "../schema-v2";
import { MermaidExtensionConfig } from "./extension-config";

export function MermaidNodeView({ node, editor, updateAttributes }: NodeViewProps) {
  const { t } = useTranslation();
  const id = useId().replace(/[^\w-]/gu, "");
  const canEdit = useSchemaV2Editable(editor);
  const code = clampTextLength(node.attrs.code, MAX_MERMAID_CODE_LENGTH);
  const [draft, setDraft] = useState<{ base: string; value: string } | null>(null);
  const [rendered, setRendered] = useState<{ code: string; image: string } | null>(null);
  const editing = draft !== null && canEdit;
  const safeDraft = draft === null || isSafeMermaidSource(draft.value);
  useEffect(() => {
    if (editing || !code.trim() || !isSafeMermaidSource(code)) return;
    let active = true;
    void (async () => {
      try {
        const { default: mermaid } = await import("mermaid");
        if (!active) return;
        // Unlike loose/strict in-page rendering, sandbox mode isolates Mermaid's temporary DOM.
        // Source restrictions above remove all directives, links, HTML and external resources.
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "sandbox",
          htmlLabels: false,
          flowchart: { htmlLabels: false },
          maxTextSize: MAX_MERMAID_CODE_LENGTH,
          maxEdges: 150,
          suppressErrorRendering: true,
        });
        const { svg } = await mermaid.render(`plane-mermaid-${id}-${generateRandomUUID()}`, code);
        const vector = extractMermaidSandboxSvg(svg);
        if (active && vector) setRendered({ code, image: `data:image/svg+xml,${encodeURIComponent(vector)}` });
      } catch {
        // Unsupported/malformed/resource-limited diagrams remain readable as text.
      }
    })();
    return () => {
      active = false;
    };
  }, [code, editing, id]);

  const save = () => {
    if (!draft || !safeDraft || !canWriteSchemaV2(editor) || draft.base !== code) return;
    updateAttributes({ code: draft.value });
    setDraft(null);
  };

  return (
    <NodeViewWrapper as="div" data-type="mermaid" className="my-3 rounded border border-subtle bg-layer-1 p-3">
      <div contentEditable={false} className="space-y-2">
        <div className="flex items-center justify-between">
          <span>Mermaid</span>
          {canEdit && !editing && (
            <button type="button" onClick={() => setDraft({ base: code, value: code })}>
              {t("common.edit")}
            </button>
          )}
        </div>
        {editing ? (
          <>
            <textarea
              aria-label="Mermaid"
              rows={6}
              maxLength={MAX_MERMAID_CODE_LENGTH}
              value={draft.value}
              className="font-mono w-full rounded border border-subtle bg-layer-1 p-2"
              onChange={(event) => setDraft({ ...draft, value: event.target.value })}
            />
            {(!safeDraft || draft.base !== code) && <p role="alert">{t("wiki_links.invalid_source")}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setDraft(null)}>
                {t("common.cancel")}
              </button>
              <button type="button" disabled={!safeDraft || draft.base !== code} onClick={save}>
                {t("common.save")}
              </button>
            </div>
          </>
        ) : rendered?.code === code ? (
          <img src={rendered.image} alt="Mermaid" onError={() => setRendered(null)} className="h-auto max-w-full" />
        ) : (
          <pre className="overflow-x-auto whitespace-pre-wrap">
            <code>{code || "Mermaid"}</code>
          </pre>
        )}
      </div>
    </NodeViewWrapper>
  );
}

export const MermaidExtension = MermaidExtensionConfig.extend({
  addNodeView() {
    return ReactNodeViewRenderer(MermaidNodeView);
  },
});
