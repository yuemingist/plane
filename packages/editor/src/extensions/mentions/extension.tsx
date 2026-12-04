/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { ReactNodeViewRenderer } from "@tiptap/react";
import type { TMentionSuggestion } from "@/types";
import { insertRegisteredEmbed } from "../opaque-embed/insertion";
// types
import type { TMentionHandler } from "@/types";
// extension config
import { CustomMentionExtensionConfig } from "./extension-config";
// node view
import type { MentionNodeViewProps } from "./mention-node-view";
import { MentionNodeView } from "./mention-node-view";
// utils
import { renderMentionsDropdown } from "./utils";

export function CustomMentionExtension(props: TMentionHandler) {
  const { searchCallback, renderComponent, getMentionedEntityDetails } = props;
  return CustomMentionExtensionConfig.extend({
    addOptions(this) {
      return {
        ...this.parent!(),
        renderComponent,
        getMentionedEntityDetails,
      };
    },

    addNodeView() {
      return ReactNodeViewRenderer((nodeViewProps) => (
        <MentionNodeView {...nodeViewProps} node={nodeViewProps.node as MentionNodeViewProps["node"]} />
      ));
    },
  }).configure({
    suggestion: {
      render: renderMentionsDropdown({
        searchCallback,
      }),
      allowSpaces: true,
      command: ({ editor, range, props: input }) => {
        const item = input as unknown as TMentionSuggestion;
        const kind = item.entity_name;
        if (kind === "issue" || kind === "page") {
          const register = props.registerEmbed;
          if (register) void insertRegisteredEmbed(editor, range, kind, () => register(kind, item.entity_identifier));
          return;
        }
        editor
          .chain()
          .focus()
          .insertContentAt(range, [
            {
              type: CustomMentionExtensionConfig.name,
              attrs: { id: item.id, entity_identifier: item.entity_identifier, entity_name: item.entity_name },
            },
            { type: "text", text: " " },
          ])
          .run();
      },
    },
  });
}
