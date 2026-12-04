/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { ReactNodeViewRenderer } from "@tiptap/react";
import type { TFileHandler } from "@/types";
import { PrivateAssetNodeView } from "../private-asset-view";
import { VideoExtensionConfig } from "./extension-config";

export const VideoExtension = ({ fileHandler }: { fileHandler: TFileHandler }) =>
  VideoExtensionConfig.extend({
    addNodeView() {
      return ReactNodeViewRenderer((props) => (
        <PrivateAssetNodeView {...props} fileHandler={fileHandler} kind="video" />
      ));
    },
  });
