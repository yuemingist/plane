/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { DownloadOutline } from "@makeplane/propel/icons";
// plane imports
import { Icon } from "@makeplane/propel/components/icon";
import { ToolbarButton } from "@makeplane/propel/elements/toolbar";
import { Tooltip } from "@makeplane/propel/components/tooltip";
// helpers
import { useEditorTranslation } from "@/helpers/i18n";

type Props = {
  src: string;
};

export function ImageDownloadAction(props: Props) {
  const { src } = props;
  const { tEditor } = useEditorTranslation();

  return (
    <Tooltip label={tEditor("editor.image.download", "Download")}>
      <ToolbarButton
        type="button"
        size="sm"
        labeled={false}
        onClick={() => window.open(src, "_blank")}
        aria-label={tEditor("editor.image.download_image", "Download image")}
      >
        <Icon icon={DownloadOutline} />
      </ToolbarButton>
    </Tooltip>
  );
}
