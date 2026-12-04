/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { NodeViewProps } from "@tiptap/react";
import { ReactNodeViewRenderer } from "@tiptap/react";
// types
import type { TEmbedHandler } from "@/types";
// local imports
import { OpaqueEmbedNodeView } from "../opaque-embed/opaque-embed-node-view";
import { PageEmbedExtensionConfig } from "./extension-config";

type Props = {
  embedHandler?: TEmbedHandler;
};

export function PageEmbedExtension(props: Props = {}) {
  return PageEmbedExtensionConfig.extend({
    addNodeView() {
      return ReactNodeViewRenderer((pageProps: NodeViewProps) => (
        <OpaqueEmbedNodeView nodeProps={pageProps} kind="page" embedHandler={props.embedHandler} />
      ));
    },
  });
}
