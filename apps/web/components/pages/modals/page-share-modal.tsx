/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import { observer } from "mobx-react";
import useSWR from "swr";
import { GlobeOutline, LockOutline } from "@makeplane/propel/icons";
import { Badge } from "@makeplane/propel/components/badge";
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
import type { TPageSharingResponse, TWikiShareRole } from "@plane/types";
import { AclMembersEditor } from "@/components/wiki/acl-members-editor";
import {
  AccessChangePendingTimeoutError,
  extractWikiApiError,
  workspaceWikiService,
} from "@/services/wiki/workspace-wiki.service";
import type { TPageInstance } from "@/store/pages/base-page";

type Props = {
  isOpen: boolean;
  onClose: () => void;
  workspaceSlug: string;
  projectId: string;
  page: TPageInstance;
};

export const PageShareModal = observer(function PageShareModal(props: Props) {
  const { isOpen, onClose, workspaceSlug, projectId, page } = props;
  const { t } = useTranslation();
  const pageId = page.id ?? "";

  const [busy, setBusy] = useState(false);
  const [pendingAcl, setPendingAcl] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const canManage = page.capabilities?.can_share ?? page.canCurrentUserChangeAccess;

  const {
    data: sharing,
    error: fetchError,
    mutate,
  } = useSWR<TPageSharingResponse>(
    isOpen && workspaceSlug && pageId ? ["PAGE_SHARING_ACL", workspaceSlug, pageId] : null,
    () => workspaceWikiService.getPageSharing(workspaceSlug, pageId)
  );

  const handleEnableMembersMode = async () => {
    if (!pageId || busy) return;
    setBusy(true);
    setPendingAcl(true);
    setErrorMessage(null);
    try {
      const updated = await workspaceWikiService.enableMemberSharing(workspaceSlug, pageId);
      page.mutateProperties({ sharing_mode: updated.sharing_mode });
      await mutate(updated, { revalidate: false });
      setToast({
        type: "success",
        title: t("common.success"),
        message: t("wiki_acl.sharing_enabled"),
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

  const handleUpsertMember = async (projectMemberId: string, role: TWikiShareRole) => {
    if (!pageId || busy) return;
    setBusy(true);
    setPendingAcl(true);
    setErrorMessage(null);
    try {
      await workspaceWikiService.upsertPageShareMember(workspaceSlug, pageId, projectMemberId, role);
      await mutate();
      setToast({
        type: "success",
        title: t("common.success"),
        message: t("wiki_acl.sharing_members_updated"),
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

  const handleRemoveMember = async (projectMemberId: string) => {
    if (!pageId || busy) return;
    setBusy(true);
    setPendingAcl(true);
    setErrorMessage(null);
    try {
      await workspaceWikiService.removePageShareMember(workspaceSlug, pageId, projectMemberId);
      await mutate();
      setToast({
        type: "success",
        title: t("common.success"),
        message: t("wiki_acl.sharing_members_updated"),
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
      open={isOpen}
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent size="md">
        <DialogMain>
          <DialogHeader>
            <DialogHeading>
              <DialogTitle>{t("wiki_acl.share_page_title")}</DialogTitle>
            </DialogHeading>
          </DialogHeader>
          <DialogBody>
            {fetchError ? (
              <p role="alert" className="text-body-xs-regular text-danger-primary">
                {extractWikiApiError(fetchError).message || t("common.something_went_wrong")}
              </p>
            ) : !sharing ? (
              <p role="status" className="text-body-xs-regular text-tertiary">
                {t("common.loading")}
              </p>
            ) : sharing.sharing_mode === "inherit" ? (
              <div className="space-y-4">
                {errorMessage && (
                  <p
                    role="alert"
                    className="rounded-md border border-danger-subtle bg-danger-subtle/20 px-3 py-2 text-body-xs-regular text-danger-primary"
                  >
                    {errorMessage}
                  </p>
                )}
                {pendingAcl && (
                  <p
                    role="status"
                    className="rounded-md border border-subtle bg-layer-1 px-3 py-2 text-body-xs-regular text-secondary"
                  >
                    {t("wiki_acl.pending_apply")}
                  </p>
                )}
                <div className="flex items-start gap-3 rounded-md border border-subtle bg-layer-1 p-3">
                  <GlobeOutline className="mt-0.5 size-4 shrink-0 text-tertiary" />
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-body-xs-semibold text-primary">{t("wiki_acl.inherit_mode_title")}</span>
                      <Badge size="sm" variant="neutral" label="inherit" />
                    </div>
                    <p className="text-body-xs-regular text-tertiary">{t("wiki_acl.inherit_mode_description")}</p>
                  </div>
                </div>
                {canManage && (
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    stretch="auto"
                    loading={busy}
                    label={t("wiki_acl.enable_members_sharing")}
                    onClick={() => void handleEnableMembersMode()}
                  />
                )}
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex items-start gap-3 rounded-md border border-subtle bg-layer-1 p-3">
                  <LockOutline className="mt-0.5 size-4 shrink-0 text-tertiary" />
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="text-body-xs-semibold text-primary">{t("wiki_acl.members_mode_title")}</span>
                      <Badge size="sm" variant="brand" label="members" />
                    </div>
                    <p className="text-body-xs-regular text-tertiary">{t("wiki_acl.members_mode_description")}</p>
                  </div>
                </div>
                <AclMembersEditor
                  workspaceSlug={workspaceSlug}
                  projectId={projectId}
                  members={sharing.members}
                  canManage={canManage}
                  isBusy={busy}
                  isPendingAcl={pendingAcl}
                  errorMessage={errorMessage}
                  onUpsertMember={handleUpsertMember}
                  onRemoveMember={handleRemoveMember}
                />
              </div>
            )}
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
