/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { NodeViewProps } from "@tiptap/react";
import { NodeViewWrapper } from "@tiptap/react";
import { useState } from "react";
import { useTranslation } from "@plane/i18n";
import { useSchemaV2Editable } from "@/hooks/use-schema-v2-editable";
import { ACCEPTED_ATTACHMENT_MIME_TYPES, ACCEPTED_VIDEO_MIME_TYPES } from "@/constants/config";
import { CORE_EXTENSIONS } from "@/constants/extension";
import type { TFileHandler } from "@/types";
import { MAX_ASSET_CAPTION_LENGTH, sanitizeAssetCaption } from "./advanced-block-utils";
import { usePrivateAssetNode } from "./private-asset-node";
import type { TPrivateAssetKind } from "./private-asset-node";
import { canWriteSchemaV2 } from "./schema-v2";

export function PrivateAssetNodeView({
  node,
  editor,
  getPos,
  updateAttributes,
  fileHandler,
  kind,
}: NodeViewProps & {
  fileHandler: TFileHandler;
  kind: TPrivateAssetKind;
}) {
  const { t } = useTranslation();
  const isVideo = kind === "video";
  const label = t(isVideo ? "wiki_blocks.video" : "common.attachment");
  const acceptedMimeTypes = isVideo ? ACCEPTED_VIDEO_MIME_TYPES : ACCEPTED_ATTACHMENT_MIME_TYPES;
  const canEdit = useSchemaV2Editable(editor);
  const [draft, setDraft] = useState<{ expected: string | null; text: string } | null>(null);
  const { safeAssetId, safeCaption, resolvedUrl, markUnavailable, isUploading, errorMessage, uploadFile } =
    usePrivateAssetNode({
      editor,
      extensionName: isVideo ? CORE_EXTENSIONS.VIDEO : CORE_EXTENSIONS.ATTACHMENT,
      blockId: node.attrs.id,
      getPos,
      fileHandler,
      acceptedMimeTypes,
      assetId: node.attrs.asset_id,
      caption: node.attrs.caption,
      mode: isVideo ? "src" : "download",
      updateAttributes,
    });

  const save = () => {
    if (!draft || !canWriteSchemaV2(editor) || draft.expected !== safeCaption) return;
    updateAttributes({ caption: sanitizeAssetCaption(draft.text) });
    setDraft(null);
  };

  return (
    <NodeViewWrapper as="div" data-type={kind} className="my-3 rounded border border-subtle bg-layer-1">
      <div contentEditable={false} className="space-y-2 p-3">
        <p className="text-body-sm-medium break-words">{safeCaption ?? label}</p>
        {safeAssetId && resolvedUrl ? (
          isVideo ? (
            // oxlint-disable-next-line jsx-a11y/media-has-caption -- User-uploaded private video attachments have no caption/VTT track source yet.
            <video
              controls
              playsInline
              preload="metadata"
              src={resolvedUrl}
              onError={markUnavailable}
              aria-label={safeCaption ?? label}
              className="block max-h-[460px] w-full bg-black object-contain"
            />
          ) : (
            <a href={resolvedUrl} download target="_blank" rel="noopener noreferrer">
              {t("page_navigation_pane.tabs.assets.download_button")}
            </a>
          )
        ) : safeAssetId ? (
          <p>{t("wiki_links.unavailable")}</p>
        ) : null}
        {!safeAssetId && canEdit && (
          <label className="block space-y-1">
            <span>{isUploading ? t("common.loading") : t("common.add")}</span>
            <input
              type="file"
              aria-label={label}
              accept={isVideo ? acceptedMimeTypes.join(",") : [...acceptedMimeTypes, ".txt"].join(",")}
              disabled={isUploading}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void uploadFile(file);
                e.target.value = "";
              }}
            />
          </label>
        )}
        {errorMessage && <p role="alert">{t("common.something_went_wrong")}</p>}
        {safeAssetId &&
          canEdit &&
          (draft ? (
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                aria-label={t("common.title")}
                maxLength={MAX_ASSET_CAPTION_LENGTH}
                value={draft.text}
                onChange={(event) => setDraft({ ...draft, text: event.target.value })}
                onKeyDown={(event) => {
                  if (event.key === "Enter") save();
                  if (event.key === "Escape") setDraft(null);
                }}
                className="rounded border border-subtle px-2"
              />
              <button type="button" disabled={draft.expected !== safeCaption} onClick={save}>
                {t("common.save")}
              </button>
              <button type="button" onClick={() => setDraft(null)}>
                {t("common.cancel")}
              </button>
            </div>
          ) : (
            <button type="button" onClick={() => setDraft({ expected: safeCaption, text: safeCaption ?? "" })}>
              {t("common.edit")}
            </button>
          ))}
      </div>
    </NodeViewWrapper>
  );
}
