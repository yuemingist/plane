/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useMemo, useState } from "react";
import { observer } from "mobx-react";
import { GlobeOutline, LockOutline, MembersOutline } from "@makeplane/propel/icons";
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
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { IProjectView } from "@plane/types";
import { EUserProjectRoles, EViewAccess } from "@plane/types";
import { cn } from "@plane/utils";
// hooks
import { useMember } from "@/hooks/store/use-member";
import { useProject } from "@/hooks/store/use-project";
import { useProjectView } from "@/hooks/store/use-project-view";
import { useUser } from "@/hooks/store/user";

export type ViewAccessSharingModalProps = {
  isOpen: boolean;
  onClose: () => void;
  workspaceSlug: string;
  projectId: string;
  view: IProjectView;
};

export const ViewAccessSharingModal = observer(function ViewAccessSharingModal(props: ViewAccessSharingModalProps) {
  const { isOpen, onClose, workspaceSlug, projectId, view } = props;
  const { t } = useTranslation();

  const [isUpdatingAccess, setIsUpdatingAccess] = useState(false);
  const [isLoadingMembers, setIsLoadingMembers] = useState(false);
  const [isSavingMembers, setIsSavingMembers] = useState(false);
  const [selectedMemberId, setSelectedMemberId] = useState("");

  const { data: currentUser } = useUser();
  const { getProjectById } = useProject();
  const { updateView, fetchViewMembers, updateViewMembers, getViewMembers, getViewById } = useProjectView();
  const {
    project: { getProjectMemberIds, getProjectMemberDetails, fetchProjectMembers },
    getUserDetails,
  } = useMember();

  const liveView = getViewById(view.id) ?? view;
  const canManageMembers =
    liveView.capabilities?.can_manage_members ?? (liveView.owned_by === currentUser?.id && !liveView.is_locked);
  const projectDetails = getProjectById(projectId);
  const authorizedMembers = getViewMembers(liveView.id);
  const projectMemberIds = getProjectMemberIds(projectId, true);

  const hasLoadedProjectMembers = Boolean(projectMemberIds);

  useEffect(() => {
    if (!isOpen || !canManageMembers || liveView.access !== EViewAccess.PRIVATE || hasLoadedProjectMembers) return;
    void fetchProjectMembers(workspaceSlug, projectId).catch(() => {});
  }, [
    isOpen,
    canManageMembers,
    liveView.access,
    hasLoadedProjectMembers,
    workspaceSlug,
    projectId,
    fetchProjectMembers,
  ]);

  useEffect(() => {
    if (!isOpen || !canManageMembers || liveView.access !== EViewAccess.PRIVATE) return;

    setIsLoadingMembers(true);
    void fetchViewMembers(workspaceSlug, projectId, liveView.id)
      .catch(() => {})
      .finally(() => {
        setIsLoadingMembers(false);
      });
  }, [isOpen, canManageMembers, liveView.access, liveView.id, workspaceSlug, projectId, fetchViewMembers]);

  const eligibleMemberOptions = useMemo(() => {
    if (!projectMemberIds) return [];
    const authorizedSet = new Set(authorizedMembers.map((m) => m.member_id));

    return projectMemberIds
      .filter((memberId) => {
        if (memberId === liveView.owned_by || authorizedSet.has(memberId)) return false;
        const memberDetails = getProjectMemberDetails(memberId, projectId);
        if (memberDetails?.role === EUserProjectRoles.GUEST && projectDetails?.guest_view_all_features === false) {
          return false;
        }
        return true;
      })
      .map((memberId) => {
        const details = getProjectMemberDetails(memberId, projectId);
        const userDetails = details?.member ?? getUserDetails(memberId);
        return {
          id: memberId,
          label: userDetails?.display_name || userDetails?.email || memberId,
        };
      });
  }, [
    projectMemberIds,
    authorizedMembers,
    liveView.owned_by,
    projectId,
    projectDetails?.guest_view_all_features,
    getProjectMemberDetails,
    getUserDetails,
  ]);

  const handleAccessChange = async (targetAccess: EViewAccess) => {
    if (!canManageMembers || isUpdatingAccess || liveView.access === targetAccess) return;
    setIsUpdatingAccess(true);
    try {
      await updateView(workspaceSlug, projectId, liveView.id, { access: targetAccess });
      setToast({
        type: "success",
        title: t("common.success"),
        message: t("view.access_sharing.access_updated"),
      });
    } catch {
      setToast({
        type: "error",
        title: t("common.error.label"),
        message: t("view.access_sharing.access_update_failed"),
      });
    } finally {
      setIsUpdatingAccess(false);
    }
  };

  const handleReplaceMembers = async (nextMemberIds: string[]) => {
    if (!canManageMembers || isSavingMembers) return;
    setIsSavingMembers(true);
    try {
      await updateViewMembers(workspaceSlug, projectId, liveView.id, nextMemberIds);
      setSelectedMemberId("");
      setToast({
        type: "success",
        title: t("common.success"),
        message: t("view.access_sharing.members_updated"),
      });
    } catch {
      setToast({
        type: "error",
        title: t("common.error.label"),
        message: t("view.access_sharing.members_update_failed"),
      });
    } finally {
      setIsSavingMembers(false);
    }
  };

  const handleAddMember = () => {
    if (!selectedMemberId) return;
    const currentIds = authorizedMembers.map((m) => m.member_id);
    if (currentIds.includes(selectedMemberId)) return;
    void handleReplaceMembers([...currentIds, selectedMemberId]);
  };

  const handleRemoveMember = (memberId: string) => {
    const nextIds = authorizedMembers.filter((m) => m.member_id !== memberId).map((m) => m.member_id);
    void handleReplaceMembers(nextIds);
  };

  const renderMemberLabel = (memberId: string) => {
    const details = getProjectMemberDetails(memberId, projectId);
    const userDetails = details?.member ?? getUserDetails(memberId);
    return userDetails?.display_name || userDetails?.email || memberId;
  };

  const isPublic = liveView.access === EViewAccess.PUBLIC;

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="md">
        <DialogMain>
          <DialogHeader>
            <DialogHeading>
              <DialogTitle>{t("view.access_sharing.title")}</DialogTitle>
            </DialogHeading>
          </DialogHeader>
          <DialogBody>
            <div className="space-y-5">
              <div className="space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-body-xs-semibold text-primary">{t("view.access_sharing.access_label")}</span>
                  <Badge
                    variant={isPublic ? "brand" : "neutral"}
                    size="sm"
                    label={isPublic ? t("common.access.public") : t("common.access.private")}
                  />
                </div>

                {canManageMembers ? (
                  <div
                    className="grid grid-cols-1 gap-2 sm:grid-cols-2"
                    role="radiogroup"
                    aria-label={t("view.access_sharing.access_label")}
                  >
                    <button
                      type="button"
                      role="radio"
                      aria-checked={isPublic}
                      disabled={isUpdatingAccess}
                      onClick={() => void handleAccessChange(EViewAccess.PUBLIC)}
                      className={cn(
                        "flex flex-col items-start gap-1 rounded-md border p-3 text-left transition-colors",
                        isPublic
                          ? "border-accent-strong bg-accent-subtle/10"
                          : "border-subtle bg-surface-1 hover:bg-layer-1"
                      )}
                    >
                      <div className="flex items-center gap-1.5 text-body-xs-semibold text-primary">
                        <GlobeOutline className="size-4 text-tertiary" />
                        <span>{t("view.access_sharing.public_title")}</span>
                      </div>
                      <p className="text-caption-sm-regular text-tertiary">
                        {t("view.access_sharing.public_description")}
                      </p>
                    </button>

                    <button
                      type="button"
                      role="radio"
                      aria-checked={!isPublic}
                      disabled={isUpdatingAccess}
                      onClick={() => void handleAccessChange(EViewAccess.PRIVATE)}
                      className={cn(
                        "flex flex-col items-start gap-1 rounded-md border p-3 text-left transition-colors",
                        !isPublic
                          ? "border-accent-strong bg-accent-subtle/10"
                          : "border-subtle bg-surface-1 hover:bg-layer-1"
                      )}
                    >
                      <div className="flex items-center gap-1.5 text-body-xs-semibold text-primary">
                        <LockOutline className="size-4 text-tertiary" />
                        <span>{t("view.access_sharing.private_title")}</span>
                      </div>
                      <p className="text-caption-sm-regular text-tertiary">
                        {t("view.access_sharing.private_description")}
                      </p>
                    </button>
                  </div>
                ) : (
                  <div
                    data-testid="view-access-readonly"
                    className="space-y-1 rounded-md border border-subtle bg-layer-1 p-3"
                  >
                    <div className="flex items-center gap-1.5 text-body-xs-semibold text-primary">
                      {isPublic ? (
                        <GlobeOutline className="size-4 text-tertiary" />
                      ) : (
                        <LockOutline className="size-4 text-tertiary" />
                      )}
                      <span>
                        {isPublic ? t("view.access_sharing.public_title") : t("view.access_sharing.private_title")}
                      </span>
                    </div>
                    <p className="text-caption-sm-regular text-tertiary">
                      {liveView.is_locked
                        ? t("view.access_sharing.locked_hint")
                        : t("view.access_sharing.read_only_hint")}
                    </p>
                  </div>
                )}
              </div>

              {!isPublic && canManageMembers && (
                <div className="space-y-3 border-t border-subtle pt-4" data-testid="view-authorized-members-section">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-1.5 text-body-xs-semibold text-primary">
                      <MembersOutline className="size-4 text-tertiary" />
                      <span>{t("view.access_sharing.members_label")}</span>
                    </div>
                    <p className="text-caption-sm-regular text-tertiary">{t("view.access_sharing.members_hint")}</p>
                  </div>

                  <div className="flex items-center gap-2">
                    <select
                      aria-label={t("view.access_sharing.add_member_placeholder")}
                      className="h-9 flex-1 rounded-md border border-subtle bg-surface-1 px-2.5 text-body-xs-regular text-primary outline-none focus:border-accent-strong"
                      value={selectedMemberId}
                      disabled={isSavingMembers || eligibleMemberOptions.length === 0}
                      onChange={(e) => setSelectedMemberId(e.target.value)}
                    >
                      <option value="">
                        {eligibleMemberOptions.length > 0
                          ? t("view.access_sharing.add_member_placeholder")
                          : t("view.access_sharing.no_eligible_members")}
                      </option>
                      {eligibleMemberOptions.map((option) => (
                        <option key={option.id} value={option.id}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                    <Button
                      variant="primary"
                      size="md"
                      stretch="auto"
                      label={t("add")}
                      disabled={!selectedMemberId || isSavingMembers}
                      loading={isSavingMembers}
                      onClick={handleAddMember}
                    />
                  </div>

                  {isLoadingMembers ? (
                    <p className="text-caption-sm-regular text-tertiary">{t("common.loading")}</p>
                  ) : authorizedMembers.length === 0 ? (
                    <p className="text-caption-sm-regular text-tertiary">{t("view.access_sharing.no_members")}</p>
                  ) : (
                    <ul className="divide-y divide-subtle rounded-md border border-subtle">
                      {authorizedMembers.map((entry) => (
                        <li
                          key={entry.member_id}
                          data-testid={`authorized-member-${entry.member_id}`}
                          className="flex items-center justify-between gap-2 px-3 py-2"
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <span className="truncate text-body-xs-medium text-primary">
                              {renderMemberLabel(entry.member_id)}
                            </span>
                            <Badge variant="neutral" size="xs" label={t("view.access_sharing.viewer_role")} />
                          </div>
                          <Button
                            variant="ghost"
                            size="xs"
                            stretch="auto"
                            label={t("view.access_sharing.remove_member")}
                            disabled={isSavingMembers}
                            onClick={() => handleRemoveMember(entry.member_id)}
                          />
                        </li>
                      ))}
                    </ul>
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
