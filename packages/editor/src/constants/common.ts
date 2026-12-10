/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { ComponentType, SVGProps } from "react";
import {
  AlignCenterOutline,
  AlignLeftOutline,
  AlignRightOutline,
  BoldOutline,
  CodeOutline,
  H1Outline,
  H2Outline,
  H3Outline,
  H4Outline,
  H5Outline,
  H6Outline,
  ImageOutline,
  ItalicOutline,
  ListOutline,
  NumberedListOutline,
  QuoteOutline,
  StrikethroughOutline,
  TableEditorOutline,
  TextOutline,
  ToDoOutline,
  UnderlineOutline,
} from "@makeplane/propel/icons";
import { MonospaceIcon, SansSerifIcon, SerifIcon } from "@plane/blocks/icons";
import type { TCommandExtraProps, TEditorCommands, TEditorFontStyle } from "@/types";

export type TEditorTypes = "lite" | "document" | "sticky";

// Utility type to enforce the necessary extra props or make extraProps optional
export type ExtraPropsForCommand<T extends TEditorCommands> = T extends keyof TCommandExtraProps
  ? TCommandExtraProps[T]
  : object; // Default to empty object for commands without extra props

export type ToolbarMenuItem<T extends TEditorCommands = TEditorCommands> = {
  itemKey: T;
  renderKey: string;
  name: string;
  nameKey: string;
  icon: ComponentType<SVGProps<SVGSVGElement>>;
  shortcut?: string[];
  editors: TEditorTypes[];
  extraProps?: ExtraPropsForCommand<T>;
};

export const TYPOGRAPHY_ITEMS: ToolbarMenuItem<"text" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6">[] = [
  {
    itemKey: "text",
    renderKey: "text",
    name: "Text",
    nameKey: "editor.toolbar.text",
    icon: TextOutline,
    editors: ["document"],
  },
  {
    itemKey: "h1",
    renderKey: "h1",
    name: "Heading 1",
    nameKey: "editor.toolbar.heading_1",
    icon: H1Outline,
    editors: ["document"],
  },
  {
    itemKey: "h2",
    renderKey: "h2",
    name: "Heading 2",
    nameKey: "editor.toolbar.heading_2",
    icon: H2Outline,
    editors: ["document"],
  },
  {
    itemKey: "h3",
    renderKey: "h3",
    name: "Heading 3",
    nameKey: "editor.toolbar.heading_3",
    icon: H3Outline,
    editors: ["document"],
  },
  {
    itemKey: "h4",
    renderKey: "h4",
    name: "Heading 4",
    nameKey: "editor.toolbar.heading_4",
    icon: H4Outline,
    editors: ["document"],
  },
  {
    itemKey: "h5",
    renderKey: "h5",
    name: "Heading 5",
    nameKey: "editor.toolbar.heading_5",
    icon: H5Outline,
    editors: ["document"],
  },
  {
    itemKey: "h6",
    renderKey: "h6",
    name: "Heading 6",
    nameKey: "editor.toolbar.heading_6",
    icon: H6Outline,
    editors: ["document"],
  },
];

export const TEXT_ALIGNMENT_ITEMS: ToolbarMenuItem<"text-align">[] = [
  {
    itemKey: "text-align",
    renderKey: "text-align-left",
    name: "Left align",
    nameKey: "editor.toolbar.left_align",
    icon: AlignLeftOutline,
    shortcut: ["Cmd", "Shift", "L"],
    editors: ["lite", "document"],
    extraProps: {
      alignment: "left",
    },
  },
  {
    itemKey: "text-align",
    renderKey: "text-align-center",
    name: "Center align",
    nameKey: "editor.toolbar.center_align",
    icon: AlignCenterOutline,
    shortcut: ["Cmd", "Shift", "E"],
    editors: ["lite", "document"],
    extraProps: {
      alignment: "center",
    },
  },
  {
    itemKey: "text-align",
    renderKey: "text-align-right",
    name: "Right align",
    nameKey: "editor.toolbar.right_align",
    icon: AlignRightOutline,
    shortcut: ["Cmd", "Shift", "R"],
    editors: ["lite", "document"],
    extraProps: {
      alignment: "right",
    },
  },
];

const BASIC_MARK_ITEMS: ToolbarMenuItem<"bold" | "italic" | "underline" | "strikethrough">[] = [
  {
    itemKey: "bold",
    renderKey: "bold",
    name: "Bold",
    nameKey: "editor.toolbar.bold",
    icon: BoldOutline,
    shortcut: ["Cmd", "B"],
    editors: ["lite", "document"],
  },
  {
    itemKey: "italic",
    renderKey: "italic",
    name: "Italic",
    nameKey: "editor.toolbar.italic",
    icon: ItalicOutline,
    shortcut: ["Cmd", "I"],
    editors: ["lite", "document"],
  },
  {
    itemKey: "underline",
    renderKey: "underline",
    name: "Underline",
    nameKey: "editor.toolbar.underline",
    icon: UnderlineOutline,
    shortcut: ["Cmd", "U"],
    editors: ["lite", "document"],
  },
  {
    itemKey: "strikethrough",
    renderKey: "strikethrough",
    name: "Strikethrough",
    nameKey: "editor.toolbar.strikethrough",
    icon: StrikethroughOutline,
    shortcut: ["Cmd", "Shift", "S"],
    editors: ["lite", "document"],
  },
];

const LIST_ITEMS: ToolbarMenuItem<"bulleted-list" | "numbered-list" | "to-do-list">[] = [
  {
    itemKey: "bulleted-list",
    renderKey: "bulleted-list",
    name: "Bulleted list",
    nameKey: "editor.toolbar.bulleted_list",
    icon: ListOutline,
    shortcut: ["Cmd", "Shift", "7"],
    editors: ["lite", "document"],
  },
  {
    itemKey: "numbered-list",
    renderKey: "numbered-list",
    name: "Numbered list",
    nameKey: "editor.toolbar.numbered_list",
    icon: NumberedListOutline,
    shortcut: ["Cmd", "Shift", "8"],
    editors: ["lite", "document"],
  },
  {
    itemKey: "to-do-list",
    renderKey: "to-do-list",
    name: "To-do list",
    nameKey: "editor.toolbar.todo_list",
    icon: ToDoOutline,
    shortcut: ["Cmd", "Shift", "9"],
    editors: ["lite", "document"],
  },
];

export const USER_ACTION_ITEMS: ToolbarMenuItem<"quote" | "code">[] = [
  {
    itemKey: "quote",
    renderKey: "quote",
    name: "Quote",
    nameKey: "editor.toolbar.quote",
    icon: QuoteOutline,
    editors: ["lite", "document"],
  },
  {
    itemKey: "code",
    renderKey: "code",
    name: "Code",
    nameKey: "editor.toolbar.code",
    icon: CodeOutline,
    editors: ["lite", "document"],
  },
];

export const COMPLEX_ITEMS: ToolbarMenuItem<"table" | "image">[] = [
  {
    itemKey: "table",
    renderKey: "table",
    name: "Table",
    nameKey: "editor.toolbar.table",
    icon: TableEditorOutline,
    editors: ["document"],
  },
  {
    itemKey: "image",
    renderKey: "image",
    name: "Image",
    nameKey: "editor.toolbar.image",
    icon: ImageOutline,
    editors: ["lite", "document"],
  },
];

export const IMAGE_ITEM = COMPLEX_ITEMS.find((item): item is ToolbarMenuItem<"image"> => item.itemKey === "image")!;

export const TOOLBAR_ITEMS: {
  [editorType in TEditorTypes]: {
    [key: string]: ToolbarMenuItem[];
  };
} = {
  lite: {
    basic: BASIC_MARK_ITEMS.filter((item) => item.editors.includes("lite")),
    alignment: TEXT_ALIGNMENT_ITEMS.filter((item) => item.editors.includes("lite")),
    list: LIST_ITEMS.filter((item) => item.editors.includes("lite")),
    userAction: USER_ACTION_ITEMS.filter((item) => item.editors.includes("lite")),
    complex: COMPLEX_ITEMS.filter((item) => item.editors.includes("lite")),
  },
  document: {
    basic: BASIC_MARK_ITEMS.filter((item) => item.editors.includes("document")),
    alignment: TEXT_ALIGNMENT_ITEMS.filter((item) => item.editors.includes("document")),
    list: LIST_ITEMS.filter((item) => item.editors.includes("document")),
    userAction: USER_ACTION_ITEMS.filter((item) => item.editors.includes("document")),
    complex: COMPLEX_ITEMS.filter((item) => item.editors.includes("document")),
  },
  sticky: {
    basic: BASIC_MARK_ITEMS.filter((item) => ["bold", "italic"].includes(item.itemKey)),
    list: LIST_ITEMS.filter((item) => ["to-do-list"].includes(item.itemKey)),
  },
};

export const COLORS_LIST: {
  key: string;
  label: string;
  labelKey: string;
  textColor: string;
  backgroundColor: string;
}[] = [
  {
    key: "gray",
    label: "Gray",
    labelKey: "editor.colors.gray",
    textColor: "var(--editor-colors-gray-text)",
    backgroundColor: "var(--editor-colors-gray-background)",
  },
  {
    key: "peach",
    label: "Peach",
    labelKey: "editor.colors.peach",
    textColor: "var(--editor-colors-peach-text)",
    backgroundColor: "var(--editor-colors-peach-background)",
  },
  {
    key: "pink",
    label: "Pink",
    labelKey: "editor.colors.pink",
    textColor: "var(--editor-colors-pink-text)",
    backgroundColor: "var(--editor-colors-pink-background)",
  },
  {
    key: "orange",
    label: "Orange",
    labelKey: "editor.colors.orange",
    textColor: "var(--editor-colors-orange-text)",
    backgroundColor: "var(--editor-colors-orange-background)",
  },
  {
    key: "green",
    label: "Green",
    labelKey: "editor.colors.green",
    textColor: "var(--editor-colors-green-text)",
    backgroundColor: "var(--editor-colors-green-background)",
  },
  {
    key: "light-blue",
    label: "Light blue",
    labelKey: "editor.colors.light_blue",
    textColor: "var(--editor-colors-light-blue-text)",
    backgroundColor: "var(--editor-colors-light-blue-background)",
  },
  {
    key: "dark-blue",
    label: "Dark blue",
    labelKey: "editor.colors.dark_blue",
    textColor: "var(--editor-colors-dark-blue-text)",
    backgroundColor: "var(--editor-colors-dark-blue-background)",
  },
  {
    key: "purple",
    label: "Purple",
    labelKey: "editor.colors.purple",
    textColor: "var(--editor-colors-purple-text)",
    backgroundColor: "var(--editor-colors-purple-background)",
  },
  // {
  //   key: "pink-blue-gradient",
  //   label: "Pink blue gradient",
  //   textColor: "var(--editor-colors-pink-blue-gradient-text)",
  //   backgroundColor: "var(--editor-colors-pink-blue-gradient-background)",
  // },
];

export const EDITOR_FONT_STYLES: {
  key: TEditorFontStyle;
  label: string;
  labelKey: string;
  icon: React.FC;
}[] = [
  { key: "sans-serif", label: "Sans serif", labelKey: "editor.font_styles.sans_serif", icon: SansSerifIcon },
  { key: "serif", label: "Serif", labelKey: "editor.font_styles.serif", icon: SerifIcon },
  { key: "monospace", label: "Mono", labelKey: "editor.font_styles.mono", icon: MonospaceIcon },
];
