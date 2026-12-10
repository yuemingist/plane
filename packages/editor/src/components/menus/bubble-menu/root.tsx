/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { isNodeSelection } from "@tiptap/core";
import type { Editor } from "@tiptap/core";
import { PluginKey } from "@tiptap/pm/state";
import { useEditorState } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import type { BubbleMenuProps } from "@tiptap/react/menus";
import { useCallback, useEffect, useMemo, useState, useRef } from "react";
// plane imports
import { Icon } from "@makeplane/propel/components/icon";
import { Toolbar, ToolbarButton, ToolbarGroup, ToolbarSeparator } from "@makeplane/propel/elements/toolbar";
import { ChatOutline, WorkItemsOutline } from "@makeplane/propel/icons";
import { useEditorTranslation } from "@/helpers/i18n";
// components
import type { EditorMenuItem } from "@/components/menus";
import {
  BackgroundColorItem,
  BoldItem,
  BubbleMenuColorSelector,
  BubbleMenuNodeSelector,
  CodeItem,
  ItalicItem,
  StrikeThroughItem,
  TextAlignItem,
  TextColorItem,
  UnderLineItem,
} from "@/components/menus";
// constants
import { COLORS_LIST } from "@/constants/common";
import { CORE_EXTENSIONS } from "@/constants/extension";
// extensions
import { isCellSelection } from "@/extensions/table/table/utilities/helpers";
// helpers
import { captureInlineCommentSelection } from "@/helpers/inline-comment-anchor";
// types
import type {
  IEditorPropsExtended,
  TCommentHandler,
  TEditorCommands,
  TExtensions,
  TWorkItemFromSelectionHandler,
} from "@/types";
// local imports
import { TextAlignmentSelector } from "./alignment-selector";
import { BubbleMenuLinkSelector } from "./link-selector";

// Explicit so the drag handler can address the plugin; BubbleMenu otherwise generates a unique key.
const bubbleMenuPluginKey = new PluginKey("editorBubbleMenu");

type EditorBubbleMenuProps = Omit<BubbleMenuProps, "children">;

export type EditorStateType = {
  code: boolean;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strikethrough: boolean;
  left: boolean;
  right: boolean;
  center: boolean;
  color:
    | {
        key: string;
        label: string;
        textColor: string;
        backgroundColor: string;
      }
    | undefined;
  backgroundColor:
    | {
        key: string;
        label: string;
        textColor: string;
        backgroundColor: string;
      }
    | undefined;
};

type Props = {
  commentHandler?: TCommentHandler;
  workItemHandler?: TWorkItemFromSelectionHandler;
  disabledExtensions: TExtensions[];
  editor: Editor;
  extendedEditorProps: IEditorPropsExtended;
  flaggedExtensions: TExtensions[];
};

export function EditorBubbleMenu(props: Props) {
  const { commentHandler, workItemHandler, editor } = props;
  const { t, tEditor } = useEditorTranslation();
  // states
  const [isSelecting, setIsSelecting] = useState(false);
  // refs
  const menuRef = useRef<HTMLDivElement>(null);
  // read by the plugin's shouldShow, which outlives a render
  const isSelectingRef = useRef(false);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(hideTimerRef.current), [editor]);

  const formattingItems = {
    code: CodeItem(editor),
    bold: BoldItem(editor),
    italic: ItalicItem(editor),
    underline: UnderLineItem(editor),
    strikethrough: StrikeThroughItem(editor),
    "text-align": TextAlignItem(editor),
  } satisfies {
    [K in TEditorCommands]?: EditorMenuItem<K>;
  };

  const editorState: EditorStateType = useEditorState({
    editor,
    selector: ({ editor: currentEditor }) => ({
      code: formattingItems.code.isActive(),
      bold: formattingItems.bold.isActive(),
      italic: formattingItems.italic.isActive(),
      underline: formattingItems.underline.isActive(),
      strikethrough: formattingItems.strikethrough.isActive(),
      left: formattingItems["text-align"].isActive({ alignment: "left" }),
      right: formattingItems["text-align"].isActive({ alignment: "right" }),
      center: formattingItems["text-align"].isActive({ alignment: "center" }),
      color: COLORS_LIST.find((c) => TextColorItem(currentEditor).isActive({ color: c.key })),
      backgroundColor: COLORS_LIST.find((c) => BackgroundColorItem(currentEditor).isActive({ color: c.key })),
    }),
  });

  const basicFormattingOptions = editorState.code
    ? [formattingItems.code]
    : [formattingItems.bold, formattingItems.italic, formattingItems.underline, formattingItems.strikethrough];

  const canShowBubbleMenu = useCallback(() => {
    const { selection } = editor.state;
    const { empty } = selection;

    if (
      empty ||
      (!editor.isEditable && !commentHandler?.canComment && !workItemHandler?.canCreateWorkItem) ||
      editor.isActive(CORE_EXTENSIONS.IMAGE) ||
      editor.isActive(CORE_EXTENSIONS.CUSTOM_IMAGE) ||
      isNodeSelection(selection) ||
      isCellSelection(selection) ||
      isSelectingRef.current
    ) {
      return false;
    }
    return true;
  }, [editor, commentHandler?.canComment, workItemHandler?.canCreateWorkItem]);

  // memoized: BubbleMenu re-sends its options to the plugin whenever this object changes
  const options: EditorBubbleMenuProps["options"] = useMemo(
    () => ({
      placement: "top",
      offset: 8,
      onShow: () => {
        clearTimeout(hideTimerRef.current);
        if (editor.isDestroyed) return;
        if (editor.storage.link) {
          editor.storage.link.isBubbleMenuOpen = true;
        }
        editor.commands.addActiveDropbarExtension("bubble-menu");
      },
      onHide: () => {
        if (editor.isDestroyed) return;
        if (editor.storage.link) {
          editor.storage.link.isBubbleMenuOpen = false;
        }
        clearTimeout(hideTimerRef.current);
        hideTimerRef.current = setTimeout(() => {
          if (editor.isDestroyed) return;
          editor.commands.removeActiveDropbarExtension("bubble-menu");
        }, 0);
      },
    }),
    [editor]
  );

  useEffect(() => {
    let detach: (() => void) | undefined;
    const unbind = () => {
      detach?.();
      detach = undefined;
    };
    const bind = () => {
      unbind();
      if (editor.isDestroyed) return;
      const view = editor.view;
      const editorDom = view.dom;
      const doc = editorDom.ownerDocument;
      let showFrame: number | undefined;
      const clearDragListeners = () => {
        doc.removeEventListener("mousemove", handleMouseMove);
        doc.removeEventListener("mouseup", handleMouseUp);
      };
      function handleMouseMove() {
        if (!view.isDestroyed && !view.state.selection.empty) {
          isSelectingRef.current = true;
          setIsSelecting(true);
          doc.removeEventListener("mousemove", handleMouseMove);
        }
      }
      function handleMouseUp() {
        const wasSelecting = isSelectingRef.current;
        isSelectingRef.current = false;
        setIsSelecting(false);
        clearDragListeners();
        if (!wasSelecting) return;
        // TipTap only re-evaluates on selection/doc change; let React restore the menu first.
        showFrame = requestAnimationFrame(() => {
          if (!view.isDestroyed && canShowBubbleMenu()) {
            view.dispatch(view.state.tr.setMeta(bubbleMenuPluginKey, "show"));
          }
        });
      }
      function handleMouseDown(event: MouseEvent) {
        const target = event.target as HTMLElement;
        if (view.isDestroyed || event.button !== 0 || !editorDom.contains(target) || menuRef.current?.contains(target))
          return;
        cancelAnimationFrame(showFrame ?? 0);
        clearDragListeners();
        doc.addEventListener("mousemove", handleMouseMove);
        doc.addEventListener("mouseup", handleMouseUp);
      }
      doc.addEventListener("mousedown", handleMouseDown);
      detach = () => {
        doc.removeEventListener("mousedown", handleMouseDown);
        clearDragListeners();
        cancelAnimationFrame(showFrame ?? 0);
        isSelectingRef.current = false;
      };
    };
    editor.on("mount", bind);
    editor.on("unmount", unbind);
    bind();
    return () => {
      editor.off("mount", bind);
      editor.off("unmount", unbind);
      unbind();
    };
  }, [editor, canShowBubbleMenu]);

  return (
    <BubbleMenu
      editor={editor}
      pluginKey={bubbleMenuPluginKey}
      shouldShow={canShowBubbleMenu}
      options={options}
      style={{ zIndex: 9, transition: "transform 0.15s ease-out" }}
    >
      {!isSelecting && (
        <div ref={menuRef} className="horizontal-scrollbar scrollbar-xs flex overflow-x-scroll">
          <Toolbar
            size="sm"
            elevation="raised"
            role="group"
            aria-label={tEditor("editor.toolbar.formatting_toolbar", "Formatting toolbar")}
          >
            {editor.isEditable && (
              <>
                <div className="h-(--control-height-sm) px-2">
                  <BubbleMenuNodeSelector editor={editor} />
                </div>
                {!editorState.code && (
                  <>
                    <ToolbarSeparator aria-hidden="true" />
                    <div className="h-(--control-height-sm) px-2">
                      <BubbleMenuLinkSelector editor={editor} />
                    </div>
                  </>
                )}
                {!editorState.code && (
                  <>
                    <ToolbarSeparator aria-hidden="true" />
                    <div className="h-(--control-height-sm) px-2">
                      <BubbleMenuColorSelector editor={editor} editorState={editorState} />
                    </div>
                  </>
                )}
                <ToolbarSeparator aria-hidden="true" />
                <ToolbarGroup role="group" aria-label={tEditor("editor.toolbar.text_formatting", "Text formatting")}>
                  {basicFormattingOptions.map((item) => {
                    const itemName = tEditor(item.nameKey, item.name);
                    return (
                      <ToolbarButton
                        key={item.key}
                        type="button"
                        size="sm"
                        labeled={false}
                        aria-label={itemName}
                        aria-pressed={editorState[item.key]}
                        data-pressed={editorState[item.key] ? "" : undefined}
                        onClick={(e) => {
                          item.command();
                          e.stopPropagation();
                        }}
                      >
                        <Icon icon={item.icon} />
                      </ToolbarButton>
                    );
                  })}
                </ToolbarGroup>
                {!editorState.code && <ToolbarSeparator aria-hidden="true" />}
                <TextAlignmentSelector editor={editor} editorState={editorState} />
              </>
            )}
            {commentHandler?.canComment && (
              <>
                {editor.isEditable && <ToolbarSeparator aria-hidden="true" />}
                <ToolbarButton
                  type="button"
                  size="sm"
                  labeled
                  aria-label={tEditor("editor.toolbar.comment", "Comment")}
                  onClick={(e) => {
                    e.stopPropagation();
                    const capture = captureInlineCommentSelection(editor);
                    commentHandler.onAddComment(capture);
                  }}
                >
                  <Icon icon={ChatOutline} />
                  <span>{tEditor("editor.toolbar.comment", "Comment")}</span>
                </ToolbarButton>
              </>
            )}
            {workItemHandler?.canCreateWorkItem && (
              <>
                {(editor.isEditable || commentHandler?.canComment) && <ToolbarSeparator aria-hidden="true" />}
                <ToolbarButton
                  type="button"
                  size="sm"
                  labeled
                  aria-label={t("create_work_item")}
                  onClick={(e) => {
                    e.stopPropagation();
                    const capture = captureInlineCommentSelection(editor);
                    workItemHandler.onCreateFromSelection(capture);
                  }}
                >
                  <Icon icon={WorkItemsOutline} />
                  <span>{t("create_work_item")}</span>
                </ToolbarButton>
              </>
            )}
          </Toolbar>
        </div>
      )}
    </BubbleMenu>
  );
}
