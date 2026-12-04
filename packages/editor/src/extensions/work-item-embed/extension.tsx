/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { ReactNodeViewRenderer } from "@tiptap/react";
import type { TEmbedHandler } from "@/types";
import { OpaqueEmbedNodeView } from "../opaque-embed/opaque-embed-node-view";
import { WorkItemEmbedExtensionConfig } from "./extension-config";

export function WorkItemEmbedExtension({ embedHandler }: { embedHandler?: TEmbedHandler } = {}) {
  return WorkItemEmbedExtensionConfig.extend({
    addNodeView() {
      return ReactNodeViewRenderer((nodeProps) => (
        <OpaqueEmbedNodeView nodeProps={nodeProps} kind="issue" embedHandler={embedHandler} />
      ));
    },
  });
}
