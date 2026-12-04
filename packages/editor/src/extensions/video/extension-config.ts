/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { v4 as uuidv4 } from "uuid";
import { canWriteSchemaV2 } from "../schema-v2";
// constants
import { CORE_EXTENSIONS } from "@/constants/extension";
// local imports
import { sanitizeAssetCaption, sanitizeAssetId } from "../advanced-block-utils";
import { createPrivateAssetExtensionConfig } from "../private-asset-node";

export type InsertVideoComponentProps = {
  file?: File;
  pos?: number;
  asset_id?: string;
  caption?: string;
};

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    videoComponent: {
      insertVideoComponent: (props?: InsertVideoComponentProps) => ReturnType;
    };
  }
}

export const VideoExtensionConfig = createPrivateAssetExtensionConfig({
  name: CORE_EXTENSIONS.VIDEO,
  dataType: "video",
  markdownLabel: "Video",
}).extend({
  addCommands() {
    return {
      insertVideoComponent:
        (props) =>
        ({ commands, editor, dispatch }) => {
          if (!canWriteSchemaV2(editor)) return false;
          const id = uuidv4();
          const attrs = {
            id,
            asset_id: sanitizeAssetId(props?.asset_id),
            caption: sanitizeAssetCaption(props?.caption),
          };
          const content = { type: this.name, attrs };
          if (dispatch && props?.file) editor.storage.videoComponent.pendingFiles.set(id, props.file);
          const inserted =
            typeof props?.pos === "number"
              ? commands.insertContentAt(props.pos, content)
              : commands.insertContent(content);
          if (!inserted && dispatch) editor.storage.videoComponent.pendingFiles.delete(id);
          return inserted;
        },
    };
  },
});
