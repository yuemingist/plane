/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { observer } from "mobx-react";
import { useParams } from "next/navigation";
import { ShareOutline } from "@makeplane/propel/icons";
import { Button } from "@makeplane/propel/components/button";
import { EPageAccess } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import { usePageFlag } from "@/hooks/use-page-flag";
import type { TPageInstance } from "@/store/pages/base-page";
import { PageShareModal } from "../modals/page-share-modal";

type Props = {
  page: TPageInstance;
};

export const PageShareControl = observer(function PageShareControl({ page }: Props) {
  const { workspaceSlug, projectId } = useParams();
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);

  const slug = workspaceSlug?.toString() ?? "";
  const resolvedProjectId = projectId?.toString() ?? page.project_ids?.[0] ?? "";
  const { isPageSharingEnabled } = usePageFlag({ workspaceSlug: slug });

  const canShare =
    isPageSharingEnabled &&
    Boolean(slug && resolvedProjectId && page.id) &&
    (page.capabilities?.can_share ??
      (!page.collection_id &&
        page.project_ids?.length === 1 &&
        (page.access === EPageAccess.PUBLIC || page.sharing_mode === "members") &&
        page.canCurrentUserChangeAccess));

  if (!canShare) return null;

  return (
    <>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        stretch="auto"
        icon={<ShareOutline className="size-3.5" />}
        label={t("wiki_acl.share_button")}
        onClick={() => setIsOpen(true)}
      />
      <PageShareModal
        isOpen={isOpen}
        onClose={() => setIsOpen(false)}
        workspaceSlug={slug}
        projectId={resolvedProjectId}
        page={page}
      />
    </>
  );
});
