/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { GlobeOutline } from "@makeplane/propel/icons";
import type { TContextMenuItem } from "@plane/blocks/context-menu";
import { useTranslation } from "@plane/i18n";

export const useViewPublish = (_isPublished: boolean, isAuthorized: boolean) => {
  const [isPublishModalOpen, setPublishModalOpen] = useState(false);
  const { t } = useTranslation();

  const publishContextMenu: TContextMenuItem | undefined = isAuthorized
    ? {
        key: "publish",
        title: t("view.publish.menu_label"),
        icon: GlobeOutline,
        action: () => setPublishModalOpen(true),
        shouldRender: true,
      }
    : undefined;

  return {
    isPublishModalOpen,
    setPublishModalOpen,
    publishContextMenu,
  };
};
