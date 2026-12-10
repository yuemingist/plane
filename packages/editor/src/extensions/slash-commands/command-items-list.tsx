/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import {
  AttachOutline,
  ChatOutline,
  CodeOutline,
  FormulaOutline,
  GitBranchOutline,
  H1Outline,
  H2Outline,
  H3Outline,
  H4Outline,
  H5Outline,
  H6Outline,
  ImageOutline,
  ListOutline,
  MinusSquareOutline,
  NumberedListOutline,
  QuoteOutline,
  ReactionOutline,
  TableEditorOutline,
  TabsOutline,
  TextOutline,
  ThreeColumnsOutline,
  ToDoOutline,
  TwoColumnsOutline,
  VideoOutline,
} from "@makeplane/propel/icons";
// constants
import { COLORS_LIST } from "@/constants/common";
// helpers
import {
  insertAttachment,
  insertColumns,
  insertEquationBlock,
  insertEquationInline,
  insertMermaid,
  insertTableCommand,
  insertTabs,
  insertVideo,
  toggleBlockquote,
  toggleBulletList,
  toggleOrderedList,
  toggleTaskList,
  toggleHeading,
  toggleTextColor,
  toggleBackgroundColor,
  insertImage,
  insertCallout,
  setText,
  openEmojiPicker,
} from "@/helpers/editor-commands";
// plane editor extensions
import type { Editor } from "@tiptap/core";
import { getEditorLanguage, translateEditor } from "@/helpers/i18n-static";
import { canWriteSchemaV2, SCHEMA_V2_COMMANDS } from "../schema-v2";
import { coreEditorAdditionalSlashCommandOptions } from "@/extensions/additional-slash-command-options";
// types
import type { CommandProps, ISlashCommandItem, TSlashCommandSectionKeys } from "@/types";
// local types
import type { TExtensionProps, TSlashCommandAdditionalOption } from "./root";

export type TSlashCommandSection = {
  key: TSlashCommandSectionKeys;
  title?: string;
  items: ISlashCommandItem[];
};

export const getSlashCommandFilteredSections =
  (args: TExtensionProps) =>
  ({ query, editor: currentEditor }: { query: string; editor?: Editor }): TSlashCommandSection[] => {
    const { additionalOptions: externalAdditionalOptions, disabledExtensions, flaggedExtensions } = args;
    const translate = (key: string, fallback: string) => translateEditor(key, fallback);
    const columnsLabel = translate("wiki_blocks.columns", "Columns");
    const formatCount = (count: number) => new Intl.NumberFormat(getEditorLanguage()).format(count);
    const changeTextColorDesc = translate("editor.slash.change_text_color", "Change text color");
    const changeBgColorDesc = translate("editor.slash.change_background_color", "Change background color");
    const SLASH_COMMAND_SECTIONS: TSlashCommandSection[] = [
      {
        key: "general",
        items: [
          {
            commandKey: "text",
            key: "text",
            title: translate("editor.toolbar.text", "Text"),
            description: translate("editor.slash.text_description", "Just start typing with plain text."),
            searchTerms: ["text", "p", "paragraph"],
            icon: <TextOutline className="size-3.5" />,
            command: ({ editor, range }) => setText(editor, range),
          },
          {
            commandKey: "h1",
            key: "h1",
            title: translate("editor.toolbar.heading_1", "Heading 1"),
            description: translate("editor.slash.h1_description", "Big section heading."),
            searchTerms: ["heading 1", "h1", "title", "big", "large"],
            icon: <H1Outline className="size-3.5" />,
            command: ({ editor, range }) => toggleHeading(editor, 1, range),
          },
          {
            commandKey: "h2",
            key: "h2",
            title: translate("editor.toolbar.heading_2", "Heading 2"),
            description: translate("editor.slash.h2_description", "Medium section heading."),
            searchTerms: ["heading 2", "h2", "subtitle", "medium"],
            icon: <H2Outline className="size-3.5" />,
            command: ({ editor, range }) => toggleHeading(editor, 2, range),
          },
          {
            commandKey: "h3",
            key: "h3",
            title: translate("editor.toolbar.heading_3", "Heading 3"),
            description: translate("editor.slash.h3_description", "Small section heading."),
            searchTerms: ["heading 3", "h3", "subtitle", "small"],
            icon: <H3Outline className="size-3.5" />,
            command: ({ editor, range }) => toggleHeading(editor, 3, range),
          },
          {
            commandKey: "h4",
            key: "h4",
            title: translate("editor.toolbar.heading_4", "Heading 4"),
            description: translate("editor.slash.h4_description", "Small section heading."),
            searchTerms: ["heading 4", "h4", "subtitle", "small"],
            icon: <H4Outline className="size-3.5" />,
            command: ({ editor, range }) => toggleHeading(editor, 4, range),
          },
          {
            commandKey: "h5",
            key: "h5",
            title: translate("editor.toolbar.heading_5", "Heading 5"),
            description: translate("editor.slash.h5_description", "Small section heading."),
            searchTerms: ["heading 5", "h5", "subtitle", "small"],
            icon: <H5Outline className="size-3.5" />,
            command: ({ editor, range }) => toggleHeading(editor, 5, range),
          },
          {
            commandKey: "h6",
            key: "h6",
            title: translate("editor.toolbar.heading_6", "Heading 6"),
            description: translate("editor.slash.h6_description", "Small section heading."),
            searchTerms: ["heading 6", "h6", "subtitle", "small"],
            icon: <H6Outline className="size-3.5" />,
            command: ({ editor, range }) => toggleHeading(editor, 6, range),
          },

          {
            commandKey: "numbered-list",
            key: "numbered-list",
            title: translate("editor.toolbar.numbered_list", "Numbered list"),
            description: translate("editor.slash.numbered_list_description", "Create a numbered list."),
            searchTerms: ["numbered list", "ordered", "ol"],
            icon: <NumberedListOutline className="size-3.5" />,
            command: ({ editor, range }) => toggleOrderedList(editor, range),
          },
          {
            commandKey: "bulleted-list",
            key: "bulleted-list",
            title: translate("editor.toolbar.bulleted_list", "Bulleted list"),
            description: translate("editor.slash.bulleted_list_description", "Create a bulleted list."),
            searchTerms: ["bulleted list", "unordered", "point", "ul"],
            icon: <ListOutline className="size-3.5" />,
            command: ({ editor, range }) => toggleBulletList(editor, range),
          },
          {
            commandKey: "to-do-list",
            key: "to-do-list",
            title: translate("editor.toolbar.todo_list", "To-do list"),
            description: translate("editor.slash.todo_list_description", "Create a to-do list."),
            searchTerms: ["to-do list", "todo", "task", "list", "check", "checkbox"],
            icon: <ToDoOutline className="size-3.5" />,
            command: ({ editor, range }) => toggleTaskList(editor, range),
          },
          {
            commandKey: "table",
            key: "table",
            title: translate("editor.toolbar.table", "Table"),
            description: translate("editor.slash.table_description", "Create a table"),
            searchTerms: ["table", "cell", "db", "data", "tabular"],
            icon: <TableEditorOutline className="size-3.5" />,
            command: ({ editor, range }) => insertTableCommand(editor, range),
          },
          {
            commandKey: "quote",
            key: "quote",
            title: translate("editor.toolbar.quote", "Quote"),
            description: translate("editor.slash.quote_description", "Capture a quote."),
            searchTerms: ["quote", "blockquote"],
            icon: <QuoteOutline className="size-3.5" />,
            command: ({ editor, range }) => toggleBlockquote(editor, range),
          },
          {
            commandKey: "code",
            key: "code",
            title: translate("editor.toolbar.code", "Code"),
            description: translate("editor.slash.code_description", "Capture a code snippet."),
            searchTerms: ["code", "codeblock"],
            icon: <CodeOutline className="size-3.5" />,
            command: ({ editor, range }) => editor.chain().focus().deleteRange(range).toggleCodeBlock().run(),
          },
          {
            commandKey: "callout",
            key: "callout",
            title: translate("editor.slash.callout", "Callout"),
            icon: <ChatOutline className="size-3.5" />,
            description: translate("editor.slash.callout_description", "Insert callout"),
            searchTerms: ["callout", "comment", "message", "info", "alert"],
            command: ({ editor, range }: CommandProps) => insertCallout(editor, range),
          },
          {
            commandKey: "divider",
            key: "divider",
            title: translate("editor.toolbar.divider", "Divider"),
            description: translate("editor.slash.divider_description", "Visually divide blocks."),
            searchTerms: ["line", "divider", "horizontal", "rule", "separate"],
            icon: <MinusSquareOutline className="size-3.5" />,
            command: ({ editor, range }) => editor.chain().focus().deleteRange(range).setHorizontalRule().run(),
          },
          {
            commandKey: "emoji",
            key: "emoji",
            title: translate("editor.slash.emoji", "Emoji"),
            description: translate("editor.slash.emoji_description", "Insert an emoji"),
            searchTerms: ["emoji", "icons", "reaction", "emoticon", "emotags"],
            icon: <ReactionOutline className="size-3.5" />,
            command: ({ editor, range }) => {
              openEmojiPicker(editor, range);
            },
          },
          {
            commandKey: "columns",
            key: "columns-2",
            title: `${formatCount(2)} · ${columnsLabel}`,
            description: "",
            searchTerms: ["columns", "layout", "grid", "split", "2"],
            icon: <TwoColumnsOutline className="size-3.5" />,
            command: ({ editor, range }) => insertColumns(editor, 2, range),
          },
          {
            commandKey: "columns",
            key: "columns-3",
            title: `${formatCount(3)} · ${columnsLabel}`,
            description: "",
            searchTerms: ["columns", "layout", "grid", "split", "3"],
            icon: <ThreeColumnsOutline className="size-3.5" />,
            command: ({ editor, range }) => insertColumns(editor, 3, range),
          },
          {
            commandKey: "columns",
            key: "columns-4",
            title: `${formatCount(4)} · ${columnsLabel}`,
            description: "",
            searchTerms: ["columns", "layout", "grid", "split", "4"],
            icon: <ThreeColumnsOutline className="size-3.5" />,
            command: ({ editor, range }) => insertColumns(editor, 4, range),
          },
          {
            commandKey: "tabs",
            key: "tabs",
            title: translate("wiki_blocks.tabs", "Tabs"),
            description: "",
            searchTerms: ["tabs", "panel", "sections"],
            icon: <TabsOutline className="size-3.5" />,
            command: ({ editor, range }) => insertTabs(editor, 2, range),
          },
          {
            commandKey: "attachment",
            key: "attachment",
            title: translate("common.attachment", "Attachment"),
            description: "",
            searchTerms: ["file", "attachment", "pdf", "upload", "download"],
            icon: <AttachOutline className="size-3.5" />,
            command: ({ editor, range }) => insertAttachment(editor, range),
          },
          {
            commandKey: "video",
            key: "video",
            title: translate("wiki_blocks.video", "Video"),
            description: "",
            searchTerms: ["video", "mp4", "webm", "media", "movie"],
            icon: <VideoOutline className="size-3.5" />,
            command: ({ editor, range }) => insertVideo(editor, range),
          },
          {
            commandKey: "mermaid",
            key: "mermaid",
            title: translate("editor.slash.mermaid", "Mermaid"),
            description: "",
            searchTerms: ["mermaid", "diagram", "flowchart", "sequence", "graph"],
            icon: <GitBranchOutline className="size-3.5" />,
            command: ({ editor, range }) => insertMermaid(editor, range),
          },
          {
            commandKey: "equation",
            key: "equation-block",
            title: translate("wiki_blocks.equation", "Equation"),
            description: "",
            searchTerms: ["math", "equation", "katex", "latex", "formula"],
            icon: <FormulaOutline className="size-3.5" />,
            command: ({ editor, range }) => insertEquationBlock(editor, range),
          },
          {
            commandKey: "equation-inline",
            key: "equation-inline",
            title: translate("wiki_blocks.equation_inline", "Inline equation"),
            description: "",
            searchTerms: ["math", "inline", "equation", "katex", "latex"],
            icon: <FormulaOutline className="size-3.5" />,
            command: ({ editor, range }) => insertEquationInline(editor, range),
          },
        ],
      },
      {
        key: "text-colors",
        title: translate("editor.slash.colors_section", "Colors"),
        items: [
          {
            commandKey: "text-color",
            key: "text-color-default",
            title: translate("editor.colors.default", "Default"),
            description: changeTextColorDesc,
            searchTerms: ["color", "text", "default"],
            icon: <TextOutline className="size-3.5 text-primary" />,
            command: ({ editor, range }) => toggleTextColor(undefined, editor, range),
          },
          ...COLORS_LIST.map(
            (color) =>
              ({
                commandKey: "text-color",
                key: `text-color-${color.key}`,
                title: translate(color.labelKey, color.label),
                description: changeTextColorDesc,
                searchTerms: ["color", "text", color.label.toLowerCase()],

                icon: (
                  <TextOutline
                    className="size-3.5"
                    style={{
                      color: color.textColor,
                    }}
                  />
                ),

                command: ({ editor, range }) => toggleTextColor(color.key, editor, range),
              }) as ISlashCommandItem
          ),
        ],
      },
      {
        key: "background-colors",
        title: translate("editor.slash.background_colors_section", "Background colors"),
        items: [
          {
            commandKey: "background-color",
            key: "background-color-default",
            title: translate("editor.colors.default_background", "Default background"),
            description: changeBgColorDesc,
            searchTerms: ["color", "bg", "background", "default"],
            icon: <TextOutline className="size-3.5" />,
            iconContainerStyle: {
              borderRadius: "4px",
              backgroundColor: "var(--background-color-surface-1)",
              border: "1px solid var(--border-color-strong)",
            },
            command: ({ editor, range }) => toggleTextColor(undefined, editor, range),
          },
          ...COLORS_LIST.map(
            (color) =>
              ({
                commandKey: "background-color",
                key: `background-color-${color.key}`,
                title: translate(color.labelKey, color.label),
                description: changeBgColorDesc,
                searchTerms: ["color", "bg", "background", color.label.toLowerCase()],
                icon: <TextOutline className="size-3.5" />,

                iconContainerStyle: {
                  borderRadius: "4px",
                  backgroundColor: color.backgroundColor,
                },

                command: ({ editor, range }) => toggleBackgroundColor(color.key, editor, range),
              }) as ISlashCommandItem
          ),
        ],
      },
    ];

    const internalAdditionalOptions: TSlashCommandAdditionalOption[] = [];
    if (!disabledExtensions?.includes("image")) {
      internalAdditionalOptions.push({
        commandKey: "image",
        key: "image",
        title: translate("editor.toolbar.image", "Image"),
        icon: <ImageOutline className="size-3.5" />,
        description: translate("editor.slash.image_description", "Insert an image"),
        searchTerms: ["image", "img", "photo", "picture", "media", "upload"],
        command: ({ editor, range }: CommandProps) => insertImage({ editor, event: "insert", range }),
        section: "general",
        pushAfter: "code",
      });
    }

    [
      ...internalAdditionalOptions,
      ...(externalAdditionalOptions ?? []),
      ...coreEditorAdditionalSlashCommandOptions({
        disabledExtensions,
        flaggedExtensions,
      }),
    ]?.forEach((item) => {
      const sectionToPushTo = SLASH_COMMAND_SECTIONS.find((s) => s.key === item.section) ?? SLASH_COMMAND_SECTIONS[0];
      const itemIndexToPushAfter = sectionToPushTo.items.findIndex((i) => i.commandKey === item.pushAfter);
      if (itemIndexToPushAfter !== -1) {
        sectionToPushTo.items.splice(itemIndexToPushAfter + 1, 0, item);
      } else {
        sectionToPushTo.items.push(item);
      }
    });

    const filteredSlashSections: TSlashCommandSection[] = [];
    for (const section of SLASH_COMMAND_SECTIONS) {
      const items = section.items.filter((item) => {
        if (typeof query !== "string" || disabledExtensions?.some((key) => key === item.commandKey)) return false;
        if (
          SCHEMA_V2_COMMANDS.some((key) => key === item.commandKey) &&
          (!currentEditor || !canWriteSchemaV2(currentEditor))
        )
          return false;

        const lowercaseQuery = query.toLowerCase();
        return (
          item.title.toLowerCase().includes(lowercaseQuery) ||
          item.description.toLowerCase().includes(lowercaseQuery) ||
          item.searchTerms.some((t) => t.includes(lowercaseQuery))
        );
      });
      if (items.length !== 0) {
        filteredSlashSections.push({
          key: section.key,
          ...(section.title !== undefined ? { title: section.title } : {}),
          items,
        });
      }
    }

    return filteredSlashSections;
  };
