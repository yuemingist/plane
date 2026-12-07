/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { observer } from "mobx-react";
import { GlobeOutline, NewTabOutline } from "@makeplane/propel/icons";
// plane imports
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
import { Loader } from "@plane/blocks/skeleton";
import { setToast } from "@plane/blocks/toast";
import { EUserPermissions, EUserPermissionsLevel } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import type { IProjectView } from "@plane/types";
import { EViewAccess } from "@plane/types";
import { copyTextToClipboard, getPublishViewLink } from "@plane/utils";
// hooks
import { useProjectView } from "@/hooks/store/use-project-view";
import { useUserPermissions } from "@/hooks/store/user";

export type ViewPublishModalProps = {
  isOpen: boolean;
  onClose: () => void;
  workspaceSlug: string;
  projectId: string;
  view: IProjectView;
};

const extractErrorCode = (error: unknown): string | undefined => {
  if (!error || typeof error !== "object") return undefined;
  const record = error as Record<string, unknown>;
  if (typeof record.code === "string") return record.code;
  return undefined;
};

export const ViewPublishModal = observer(function ViewPublishModal(props: ViewPublishModalProps) {
  const { isOpen, onClose, workspaceSlug, projectId, view } = props;
  const { t } = useTranslation();

  const [isLoadingStatus, setIsLoadingStatus] = useState(false);
  const [isPublishing, setIsPublishing] = useState(false);
  const [isUnpublishing, setIsUnpublishing] = useState(false);
  const [confirmUnpublish, setConfirmUnpublish] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const { allowPermissions } = useUserPermissions();
  const { fetchViewPublishStatus, publishView, unpublishView, getViewPublishStatus, getViewById } = useProjectView();

  const isAdmin = allowPermissions([EUserPermissions.ADMIN], EUserPermissionsLevel.PROJECT, workspaceSlug, projectId);
  const liveView = getViewById(view.id) ?? view;
  const publishStatus = getViewPublishStatus(liveView.id);

  useEffect(() => {
    if (!isOpen || !isAdmin) return;
    setConfirmUnpublish(false);
    setErrorMessage(null);
    setIsLoadingStatus(true);
    void fetchViewPublishStatus(workspaceSlug, projectId, liveView.id)
      .catch(() => {})
      .finally(() => {
        setIsLoadingStatus(false);
      });
  }, [isOpen, isAdmin, workspaceSlug, projectId, liveView.id, fetchViewPublishStatus]);

  if (!isAdmin) return null;

  const isPublished = Boolean(publishStatus?.published ?? liveView.anchor);
  const anchor = publishStatus?.anchor ?? liveView.anchor ?? null;
  const publishedAt = publishStatus?.published_at ?? null;
  const publishLink = getPublishViewLink(anchor ?? undefined);
  const isPrivateView = liveView.access === EViewAccess.PRIVATE;

  const handlePublish = async () => {
    if (isPublishing || isPrivateView) return;
    setIsPublishing(true);
    setErrorMessage(null);
    try {
      await publishView(workspaceSlug, projectId, liveView.id);
      setToast({
        type: "success",
        title: t("common.success"),
        message: t("view.publish.publish_success"),
      });
    } catch (error) {
      const code = extractErrorCode(error);
      const message =
        code === "view_not_project_visible"
          ? t("view.publish.private_view_warning")
          : code === "snapshot_too_large"
            ? t("view.publish.snapshot_too_large_error")
            : t("view.publish.publish_failed");
      setErrorMessage(message);
      setToast({
        type: "error",
        title: t("common.error.label"),
        message,
      });
    } finally {
      setIsPublishing(false);
    }
  };

  const handleUnpublishConfirm = async () => {
    if (isUnpublishing) return;
    setIsUnpublishing(true);
    setErrorMessage(null);
    try {
      await unpublishView(workspaceSlug, projectId, liveView.id);
      setConfirmUnpublish(false);
      setToast({
        type: "success",
        title: t("common.success"),
        message: t("view.publish.unpublish_success"),
      });
    } catch {
      setToast({
        type: "error",
        title: t("common.error.label"),
        message: t("view.publish.unpublish_failed"),
      });
    } finally {
      setIsUnpublishing(false);
    }
  };

  const handleCopyLink = async () => {
    if (!publishLink) return;
    const copied = await copyTextToClipboard(publishLink);
    if (copied) {
      setToast({
        type: "success",
        title: t("common.copied"),
        message: t("view.publish.link_copied"),
      });
    } else {
      setToast({
        type: "error",
        title: t("common.clipboard_copy_failed"),
      });
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="md">
        <DialogMain>
          <DialogHeader>
            <DialogHeading>
              <DialogTitle>{t("view.publish.title")}</DialogTitle>
            </DialogHeading>
          </DialogHeader>
          <DialogBody>
            <div className="space-y-4">
              <p className="text-body-xs-regular text-tertiary">{t("view.publish.description")}</p>

              {isLoadingStatus && !publishStatus ? (
                <Loader className="space-y-3">
                  <Loader.Item height="28px" />
                  <Loader.Item height="40px" />
                </Loader>
              ) : (
                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-2 rounded-md border border-subtle bg-layer-1 px-3 py-2.5">
                    <div className="flex items-center gap-2">
                      <GlobeOutline className="size-4 text-tertiary" />
                      <span className="text-body-xs-medium text-primary">{t("view.publish.status_label")}</span>
                    </div>
                    <Badge
                      variant={isPublished ? "success" : "neutral"}
                      size="sm"
                      label={isPublished ? t("view.publish.status_published") : t("view.publish.status_unpublished")}
                    />
                  </div>

                  {errorMessage && (
                    <p
                      role="alert"
                      className="rounded-md border border-danger-subtle bg-danger-subtle/10 px-3 py-2 text-caption-sm-medium text-danger-primary"
                    >
                      {errorMessage}
                    </p>
                  )}

                  {isPublished && publishLink ? (
                    <div className="space-y-3" data-testid="view-published-details">
                      {publishedAt && (
                        <div className="flex items-center justify-between text-caption-sm-regular text-tertiary">
                          <span>{t("view.publish.published_at_label")}</span>
                          <span data-testid="view-published-at">{new Date(publishedAt).toLocaleString()}</span>
                        </div>
                      )}

                      <div className="space-y-1.5">
                        <span className="text-body-xs-semibold text-primary">
                          {t("view.publish.public_link_label")}
                        </span>
                        <div className="flex items-center justify-between gap-2 rounded-md border border-strong py-1.5 pr-1.5 pl-3">
                          <a
                            href={publishLink}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="truncate text-body-xs-regular text-secondary"
                          >
                            {publishLink}
                          </a>
                          <div className="flex shrink-0 items-center gap-1">
                            <a
                              href={publishLink}
                              target="_blank"
                              rel="noopener noreferrer"
                              aria-label={t("open_in_new_tab")}
                              className="grid size-8 place-items-center rounded-sm bg-layer-3 hover:bg-layer-3-hover"
                            >
                              <NewTabOutline className="size-4" />
                            </a>
                            <Button
                              variant="secondary"
                              size="sm"
                              stretch="auto"
                              label={t("view.publish.copy_link")}
                              onClick={() => void handleCopyLink()}
                            />
                          </div>
                        </div>
                      </div>

                      {confirmUnpublish ? (
                        <div
                          data-testid="view-unpublish-confirm-box"
                          className="space-y-3 rounded-md border border-danger-subtle bg-danger-subtle/10 p-3"
                        >
                          <div className="space-y-1">
                            <p className="text-body-xs-semibold text-danger-primary">
                              {t("view.publish.unpublish_confirm_title")}
                            </p>
                            <p className="text-caption-sm-regular text-secondary">
                              {t("view.publish.unpublish_confirm_description")}
                            </p>
                          </div>
                          <div className="flex items-center justify-end gap-2">
                            <Button
                              variant="secondary"
                              size="sm"
                              stretch="auto"
                              label={t("common.cancel")}
                              disabled={isUnpublishing}
                              onClick={() => setConfirmUnpublish(false)}
                            />
                            <Button
                              variant="danger"
                              size="sm"
                              stretch="auto"
                              label={
                                isUnpublishing
                                  ? t("view.publish.unpublishing")
                                  : t("view.publish.unpublish_confirm_action")
                              }
                              loading={isUnpublishing}
                              disabled={isUnpublishing}
                              onClick={() => void handleUnpublishConfirm()}
                            />
                          </div>
                        </div>
                      ) : (
                        <div className="flex justify-end">
                          <Button
                            variant="danger"
                            size="md"
                            stretch="auto"
                            label={t("view.publish.unpublish_action")}
                            onClick={() => setConfirmUnpublish(true)}
                          />
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-3" data-testid="view-unpublished-details">
                      {isPrivateView && (
                        <p className="rounded-md border border-subtle bg-layer-1 px-3 py-2 text-caption-sm-regular text-tertiary">
                          {t("view.publish.private_view_warning")}
                        </p>
                      )}
                      <div className="flex justify-end">
                        <Button
                          variant="primary"
                          size="md"
                          stretch="auto"
                          label={isPublishing ? t("view.publish.publishing") : t("view.publish.publish_action")}
                          loading={isPublishing}
                          disabled={isPublishing || isPrivateView}
                          onClick={() => void handlePublish()}
                        />
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </DialogBody>
        </DialogMain>
        <DialogActions>
          <Button variant="secondary" size="md" stretch="auto" label={t("close")} onClick={onClose} />
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
});
