/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { HocuspocusProvider } from "@hocuspocus/provider";
import type { AnyExtension } from "@tiptap/core";
import { PagesOutline, WorkItemsOutline } from "@makeplane/propel/icons";
import { getI18n } from "@plane/i18n";
import { PageEmbedExtension, SlashCommands, WorkItemEmbedExtension } from "@/extensions";
import type { TSlashCommandAdditionalOption } from "@/extensions";
import { insertRegisteredEmbed } from "./opaque-embed/insertion";
// types
import type { IEditorProps, TEmbedHandler, TExtensions, TUserDetails } from "@/types";

export type TDocumentEditorAdditionalExtensionsProps = Pick<
  IEditorProps,
  "disabledExtensions" | "flaggedExtensions" | "fileHandler" | "extendedEditorProps"
> & {
  embedHandler?: TEmbedHandler;
  isEditable: boolean;
  provider?: HocuspocusProvider;
  userDetails: TUserDetails;
};

export type TDocumentEditorAdditionalExtensionsRegistry = {
  isEnabled: (disabledExtensions: TExtensions[], flaggedExtensions: TExtensions[]) => boolean;
  getExtension: (props: TDocumentEditorAdditionalExtensionsProps) => AnyExtension;
};

const getEmbedSlashOptions = (embedHandler?: TEmbedHandler): TSlashCommandAdditionalOption[] => {
  if (!embedHandler?.pickEmbed) return [];
  const onPick = embedHandler.pickEmbed;
  const i18n = getI18n();

  return [
    {
      commandKey: "issue-embed",
      key: "issue-embed",
      title: i18n?.t("wiki_links.embed_work_item", { defaultValue: "Embed a work item" }) ?? "Embed a work item",
      description: "",
      searchTerms: ["issue", "work", "item", "embed", "ticket"],
      icon: <WorkItemsOutline className="size-3.5" />,
      section: "general",
      pushAfter: "callout",
      command: ({ editor, range }) => void insertRegisteredEmbed(editor, range, "issue", () => onPick("issue")),
    },
    {
      commandKey: "page-embed",
      key: "page-embed",
      title: i18n?.t("wiki_links.embed_page", { defaultValue: "Embed a page" }) ?? "Embed a page",
      description: "",
      searchTerms: ["page", "wiki", "doc", "embed"],
      icon: <PagesOutline className="size-3.5" />,
      section: "general",
      pushAfter: "callout",
      command: ({ editor, range }) => void insertRegisteredEmbed(editor, range, "page", () => onPick("page")),
    },
  ];
};

const extensionRegistry: TDocumentEditorAdditionalExtensionsRegistry[] = [
  {
    isEnabled: () => true,
    getExtension: ({ embedHandler }) => WorkItemEmbedExtension({ embedHandler }),
  },
  {
    isEnabled: () => true,
    getExtension: ({ embedHandler }) => PageEmbedExtension({ embedHandler }),
  },
  {
    isEnabled: (disabledExtensions) => !disabledExtensions.includes("slash-commands"),
    getExtension: ({ disabledExtensions, embedHandler, flaggedExtensions }) =>
      SlashCommands({
        disabledExtensions,
        flaggedExtensions,
        additionalOptions: getEmbedSlashOptions(embedHandler),
      }),
  },
];

export function DocumentEditorAdditionalExtensions(props: TDocumentEditorAdditionalExtensionsProps) {
  const { disabledExtensions, flaggedExtensions } = props;

  const documentExtensions = extensionRegistry
    .filter((config) => config.isEnabled(disabledExtensions, flaggedExtensions))
    .map((config) => config.getExtension(props));

  return documentExtensions;
}
