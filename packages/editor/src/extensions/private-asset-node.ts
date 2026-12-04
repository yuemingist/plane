/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { Node } from "@tiptap/core";
import type { Editor } from "@tiptap/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { v4 as uuidv4 } from "uuid";
// constants
import {
  blockIdentityHTML,
  getPrivateAssetProxyUrl,
  sanitizeAssetCaption,
  sanitizeAssetId,
} from "./advanced-block-utils";
import { canWriteSchemaV2 } from "./schema-v2";
// types
import type { TFileHandler } from "@/types";

export type TPrivateAssetKind = "attachment" | "video";

declare module "@tiptap/core" {
  interface Storage {
    attachmentComponent: {
      deletedImageSet: Map<string, boolean>;
      pendingFiles: Map<string, File>;
    };
    videoComponent: {
      deletedImageSet: Map<string, boolean>;
      pendingFiles: Map<string, File>;
    };
  }
}

export type TCreatePrivateAssetConfigOptions = {
  name: string;
  dataType: TPrivateAssetKind;
  markdownLabel: string;
};

export const createPrivateAssetExtensionConfig = ({
  name,
  dataType,
  markdownLabel,
}: TCreatePrivateAssetConfigOptions) =>
  Node.create({
    name,
    group: "block",
    atom: true,
    selectable: true,
    draggable: true,
    isolating: true,

    addAttributes() {
      return {
        asset_id: {
          default: null,
          parseHTML: (element) => sanitizeAssetId(element.getAttribute("data-asset-id")),
          renderHTML: (attributes) => {
            const safeAssetId = sanitizeAssetId(attributes.asset_id);
            return safeAssetId ? { "data-asset-id": safeAssetId } : {};
          },
        },
        caption: {
          default: null,
          parseHTML: (element) => sanitizeAssetCaption(element.getAttribute("data-caption")),
          renderHTML: (attributes) => {
            const safeCaption = sanitizeAssetCaption(attributes.caption);
            return safeCaption ? { "data-caption": safeCaption } : {};
          },
        },
      };
    },

    parseHTML() {
      return [
        {
          tag: `div[data-type="${dataType}"]`,
        },
      ];
    },

    renderHTML({ HTMLAttributes }) {
      return [
        "div",
        {
          ...blockIdentityHTML(HTMLAttributes),
          "data-type": dataType,
          ...(HTMLAttributes["data-asset-id"] ? { "data-asset-id": HTMLAttributes["data-asset-id"] } : {}),
          ...(HTMLAttributes["data-caption"] ? { "data-caption": HTMLAttributes["data-caption"] } : {}),
          class: `editor-${dataType}-block`,
        },
      ];
    },

    addStorage() {
      return {
        deletedImageSet: new Map<string, boolean>(),
        pendingFiles: new Map<string, File>(),
        markdown: {
          serialize(state: { write: (text: string) => void }) {
            state.write(`\\[${markdownLabel}\\]`);
          },
          parse: {},
        },
      };
    },
  });

export type TUsePrivateAssetNodeArgs = {
  editor: Editor;
  extensionName: "videoComponent" | "attachmentComponent";
  blockId: string | null;
  getPos: () => number | undefined;
  fileHandler: TFileHandler;
  acceptedMimeTypes: string[];
  assetId: unknown;
  caption: unknown;
  mode: "src" | "download";
  updateAttributes: (attrs: Record<string, unknown>) => void;
};

export const usePrivateAssetNode = ({
  editor,
  extensionName,
  blockId,
  getPos,
  fileHandler,
  acceptedMimeTypes,
  assetId,
  caption,
  mode,
  updateAttributes,
}: TUsePrivateAssetNodeArgs) => {
  const safeAssetId = sanitizeAssetId(assetId);
  const safeCaption = sanitizeAssetCaption(caption);
  const [resolved, setResolved] = useState<{ id: string; url: string | null } | null>(null);
  const resolvedUrl = resolved?.id === safeAssetId ? resolved?.url : null;
  const [isUploading, setIsUploading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const uploadLockRef = useRef(false);

  const uploadFile = useCallback(
    async (file: File) => {
      if (!canWriteSchemaV2(editor) || uploadLockRef.current) return;
      // Browsers may omit MIME for .txt. This is only a candidate: the scoped
      // page upload service must verify the filename, signature and UTF-8 bytes.
      const untypedPlainText =
        extensionName === "attachmentComponent" && file.type === "" && /\.txt$/iu.test(file.name);
      if (!untypedPlainText && !acceptedMimeTypes.includes(file.type)) {
        setErrorMessage(`Unsupported file type: ${file.type}`);
        return;
      }
      if (fileHandler.validation?.maxFileSize && file.size > fileHandler.validation.maxFileSize) {
        setErrorMessage("File exceeds maximum allowed size.");
        return;
      }

      uploadLockRef.current = true;
      setIsUploading(true);
      setErrorMessage(null);

      try {
        const uploadId = blockId ?? uuidv4();
        const uploadedAssetId = await fileHandler.upload(uploadId, file);
        const validAssetId = sanitizeAssetId(uploadedAssetId);
        if (!validAssetId) {
          setErrorMessage("Upload failed to return a valid asset reference.");
          return;
        }
        if (!canWriteSchemaV2(editor)) return;
        const pos = getPos();
        const current = pos === undefined ? null : editor.state.doc.nodeAt(pos);
        if (!current || current.type.name !== extensionName || current.attrs.id !== blockId || current.attrs.asset_id)
          return;
        updateAttributes({
          asset_id: validAssetId,
          caption: sanitizeAssetCaption(current.attrs.caption) ?? sanitizeAssetCaption(file.name),
        });
      } catch (err) {
        setErrorMessage(err instanceof Error ? err.message : "Failed to upload file.");
      } finally {
        uploadLockRef.current = false;
        setIsUploading(false);
      }
    },
    [acceptedMimeTypes, blockId, editor, extensionName, fileHandler, getPos, updateAttributes]
  );

  useEffect(() => {
    if (!blockId || safeAssetId || !canWriteSchemaV2(editor)) return;
    const storage = editor.storage[extensionName];
    const file = storage?.pendingFiles.get(blockId);
    if (file) {
      storage.pendingFiles.delete(blockId);
      void uploadFile(file);
    }
  }, [blockId, editor, extensionName, safeAssetId, uploadFile]);

  // Only use the app's authenticated v2 proxy. Never apply an external or signed URL.
  useEffect(() => {
    if (!safeAssetId) return;
    let active = true;
    const resolve = mode === "download" ? fileHandler.getAssetDownloadSrc : fileHandler.getAssetSrc;
    void (async () => {
      try {
        await Promise.resolve();
        const url = await resolve(safeAssetId);
        if (active)
          setResolved({
            id: safeAssetId,
            url: getPrivateAssetProxyUrl(url, safeAssetId, mode, window.location.origin),
          });
      } catch {
        if (active) setResolved({ id: safeAssetId, url: null });
      }
    })();
    return () => {
      active = false;
    };
  }, [fileHandler, mode, safeAssetId]);

  const markUnavailable = () => {
    if (safeAssetId) setResolved({ id: safeAssetId, url: null });
  };

  return {
    safeAssetId,
    safeCaption,
    resolvedUrl,
    markUnavailable,
    isUploading,
    errorMessage,
    uploadFile,
  };
};
