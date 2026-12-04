/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { observer } from "mobx-react";
import useSWR from "swr";
import { Button } from "@makeplane/propel/components/button";
import {
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogHeading,
  DialogMain,
  DialogTitle,
} from "@makeplane/propel/components/dialog";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TWikiShareMember, TWikiShareRole } from "@plane/types";
import type { TWikiCollection } from "@/services/project/project-wiki.service";
import { projectWikiService } from "@/services/project/project-wiki.service";
import { AccessChangePendingTimeoutError, extractWikiApiError } from "@/services/wiki/workspace-wiki.service";
import { AclMembersEditor } from "./acl-members-editor";

type Props = {
  workspaceSlug: string;
  projectId: string;
  basePath: string;
  collection: TWikiCollection;
  onClose: () => void;
  onUpdated?: () => Promise<void> | void;
};

export const CollectionMembersModal = observer(function CollectionMembersModal(props: Props) {
  const { workspaceSlug, projectId, basePath, collection, onClose, onUpdated } = props;
  const { t } = useTranslation();

  const [busy, setBusy] = useState(false);
  const [pendingAcl, setPendingAcl] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const { data: members, mutate } = useSWR<TWikiShareMember[]>(
    ["PROJECT_WIKI_COLLECTION_MEMBERS", basePath, collection.id],
    () => projectWikiService.listCollectionMembers(basePath, collection.id)
  );

  const handleUpsert = async (projectMemberId: string, role: TWikiShareRole) => {
    setBusy(true);
    setPendingAcl(true);
    setErrorMessage(null);
    try {
      await projectWikiService.upsertCollectionMember(basePath, collection.id, projectMemberId, role);
      await mutate();
      await onUpdated?.();
      setToast({
        type: "success",
        title: t("common.success"),
        message: t("wiki_acl.collection_members_updated"),
      });
    } catch (error) {
      if (error instanceof AccessChangePendingTimeoutError) {
        setErrorMessage(t("wiki_acl.pending_timeout"));
      } else {
        setErrorMessage(extractWikiApiError(error).message || t("common.something_went_wrong"));
      }
    } finally {
      setPendingAcl(false);
      setBusy(false);
    }
  };

  const handleRemove = async (projectMemberId: string) => {
    setBusy(true);
    setPendingAcl(true);
    setErrorMessage(null);
    try {
      await projectWikiService.removeCollectionMember(basePath, collection.id, projectMemberId);
      await mutate();
      await onUpdated?.();
      setToast({
        type: "success",
        title: t("common.success"),
        message: t("wiki_acl.collection_members_updated"),
      });
    } catch (error) {
      if (error instanceof AccessChangePendingTimeoutError) {
        setErrorMessage(t("wiki_acl.pending_timeout"));
      } else {
        setErrorMessage(extractWikiApiError(error).message || t("common.something_went_wrong"));
      }
    } finally {
      setPendingAcl(false);
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent size="md">
        <DialogMain>
          <DialogHeader>
            <DialogHeading>
              <DialogTitle>{t("wiki_acl.collection_members_title", { name: collection.name })}</DialogTitle>
            </DialogHeading>
          </DialogHeader>
          <DialogBody>
            <AclMembersEditor
              workspaceSlug={workspaceSlug}
              projectId={projectId}
              members={members ?? []}
              canManage={collection.capabilities.can_manage}
              isBusy={busy}
              isPendingAcl={pendingAcl}
              errorMessage={errorMessage}
              onUpsertMember={handleUpsert}
              onRemoveMember={handleRemove}
            />
          </DialogBody>
        </DialogMain>
        <DialogActions>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            stretch="auto"
            disabled={busy}
            label={t("close")}
            onClick={onClose}
          />
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
});
