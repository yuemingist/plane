/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { Icon } from "@makeplane/propel/components/icon";
import { IconButton } from "@makeplane/propel/components/icon-button";
import { CopyOutline, EditOutline, GlobeOutline, UnlinkOutline } from "@makeplane/propel/icons";
import { copyTextToClipboardStrict } from "@plane/utils";
// components
import type { LinkViewProps, LinkViews } from "@/components/links";
// helpers
import { useEditorTranslation } from "@/helpers/i18n";

export function LinkPreview({
  viewProps,
  switchView,
}: {
  viewProps: LinkViewProps;
  switchView: (view: LinkViews) => void;
}) {
  const { editor, from, to, url } = viewProps;
  const { tEditor } = useEditorTranslation();

  const removeLink = () => {
    editor.view.dispatch(editor.state.tr.removeMark(from, to, editor.schema.marks.link));
    viewProps.closeLinkView();
  };

  const copyLinkToClipboard = async () => {
    try {
      await copyTextToClipboardStrict(url);
      viewProps.closeLinkView();
    } catch (error) {
      console.error("Failed to copy link to clipboard:", error);
    }
  };

  return (
    <div
      className="animate-in fade-in absolute top-0 left-0 max-w-max translate-y-1"
      style={{
        transition: "all 0.2s cubic-bezier(.55, .085, .68, .53)",
      }}
    >
      <div className="shadow-md flex items-center gap-3 rounded-sm border-2 border-subtle bg-layer-1 p-2 text-caption-sm-regular text-tertiary">
        <GlobeOutline width={14} height={14} className="inline-block" />
        <p>{url?.length > 40 ? url.slice(0, 40) + "..." : url}</p>
        <div className="flex gap-2">
          <IconButton
            type="button"
            variant="ghost"
            size="sm"
            aria-label={tEditor("editor.link.copy_link", "Copy link")}
            showTooltip={false}
            onClick={() => void copyLinkToClipboard()}
            icon={<Icon icon={CopyOutline} />}
          />
          {editor.isEditable && (
            <>
              <IconButton
                type="button"
                variant="ghost"
                size="sm"
                aria-label={tEditor("editor.link.edit_link", "Edit link")}
                showTooltip={false}
                onClick={() => switchView("LinkEditView")}
                icon={<Icon icon={EditOutline} />}
              />
              <IconButton
                type="button"
                variant="ghost"
                size="sm"
                aria-label={tEditor("editor.link.remove_link", "Remove link")}
                showTooltip={false}
                onClick={removeLink}
                icon={<Icon icon={UnlinkOutline} />}
              />
            </>
          )}
        </div>
      </div>
    </div>
  );
}
