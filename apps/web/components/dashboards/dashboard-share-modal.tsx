/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useMemo, useState } from "react";
import { observer } from "mobx-react";
import { DeleteOutline, GlobeOutline, LockOutline } from "@makeplane/propel/icons";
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
import type { TCustomDashboardDetail, TCustomDashboardShare, TCustomDashboardVisibility } from "@plane/types";
import { cn } from "@plane/utils";
import { MemberSelect } from "@/components/dropdowns/member/member-select";
import { useCustomDashboard } from "@/hooks/store/use-custom-dashboard";
import { useMember } from "@/hooks/store/use-member";
import type { TCustomDashboardApiError } from "@/services/custom-dashboard.service";

type Props = {
  isOpen: boolean;
  onClose: () => void;
  workspaceSlug: string;
  dashboard: TCustomDashboardDetail;
};

export const DashboardShareModal = observer(function DashboardShareModal({
  isOpen,
  onClose,
  workspaceSlug,
  dashboard,
}: Props) {
  const { t } = useTranslation();
  const { updateDashboard, fetchShares, updateShares } = useCustomDashboard();
  const { getUserDetails } = useMember();

  const isOwner = dashboard.my_access === "owner";

  const [draftShares, setDraftShares] = useState<TCustomDashboardShare[]>([]);
  const [selectedUserId, setSelectedUserId] = useState("");
  const [selectedRole, setSelectedRole] = useState<"viewer" | "editor">("viewer");
  const [loadingShares, setLoadingShares] = useState(false);
  const [updatingVisibility, setUpdatingVisibility] = useState(false);
  const [savingShares, setSavingShares] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const fallbackErrorText = t("common.something_went_wrong");

  useEffect(() => {
    if (!isOpen || !isOwner) return;
    setErrorMsg(null);
    setSelectedUserId("");
    setLoadingShares(true);
    void fetchShares(workspaceSlug, dashboard.id)
      .then((shares) => {
        setDraftShares(shares);
        return shares;
      })
      .catch((error) => {
        const parsed = error as TCustomDashboardApiError;
        setErrorMsg(parsed.message || fallbackErrorText);
      })
      .finally(() => {
        setLoadingShares(false);
      });
    // Only re-fetch when the dialog opens or board identity changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, isOwner, workspaceSlug, dashboard.id, fetchShares]);

  const excludedMemberIds = useMemo(
    () => [dashboard.owner_id, ...draftShares.map((item) => item.user_id)],
    [dashboard.owner_id, draftShares]
  );

  const handleVisibilityChange = async (visibility: TCustomDashboardVisibility) => {
    if (!isOwner || updatingVisibility || dashboard.visibility === visibility) return;
    setUpdatingVisibility(true);
    setErrorMsg(null);
    try {
      await updateDashboard(workspaceSlug, dashboard.id, { visibility });
      setToast({
        type: "success",
        title: t("common.success"),
        message: t("custom_dashboards.toasts.visibility_updated"),
      });
    } catch (error) {
      const parsed = error as TCustomDashboardApiError;
      setErrorMsg(parsed.message || t("common.something_went_wrong"));
    } finally {
      setUpdatingVisibility(false);
    }
  };

  const handleAddShare = () => {
    if (!selectedUserId) return;
    if (draftShares.length >= 50) {
      setErrorMsg(t("custom_dashboards.validation.shares_max"));
      return;
    }
    if (draftShares.some((s) => s.user_id === selectedUserId) || selectedUserId === dashboard.owner_id) {
      return;
    }
    setErrorMsg(null);
    setDraftShares((prev) => [...prev, { user_id: selectedUserId, role: selectedRole }]);
    setSelectedUserId("");
  };

  const handleRoleChange = (userId: string, role: "viewer" | "editor") => {
    setDraftShares((prev) => prev.map((share) => (share.user_id === userId ? { ...share, role } : share)));
  };

  const handleRemoveShare = (userId: string) => {
    setDraftShares((prev) => prev.filter((share) => share.user_id !== userId));
  };

  const handleSaveShares = async () => {
    if (!isOwner || savingShares) return;
    setSavingShares(true);
    setErrorMsg(null);
    try {
      await updateShares(workspaceSlug, dashboard.id, draftShares);
      setToast({
        type: "success",
        title: t("common.success"),
        message: t("custom_dashboards.toasts.shares_updated"),
      });
      onClose();
    } catch (error) {
      const parsed = error as TCustomDashboardApiError;
      const msg =
        parsed.code === "invalid_share_target"
          ? t("custom_dashboards.errors.invalid_share_target")
          : parsed.message || t("common.something_went_wrong");
      setErrorMsg(msg);
      setToast({
        type: "error",
        title: t("common.error.label"),
        message: msg,
      });
    } finally {
      setSavingShares(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="md">
        <DialogMain>
          <DialogHeader>
            <DialogHeading>
              <DialogTitle>{t("custom_dashboards.share.title")}</DialogTitle>
            </DialogHeading>
          </DialogHeader>
          <DialogBody>
            <div className="space-y-5">
              {errorMsg && (
                <p
                  role="alert"
                  className="rounded-md border border-danger-subtle bg-danger-subtle/20 px-3 py-2 text-body-xs-regular text-danger-primary"
                >
                  {errorMsg}
                </p>
              )}

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-body-xs-semibold text-primary">{t("custom_dashboards.fields.visibility")}</span>
                  <Badge
                    size="sm"
                    variant={dashboard.visibility === "workspace" ? "brand" : "neutral"}
                    label={t(`custom_dashboards.visibility.${dashboard.visibility}`)}
                  />
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="radiogroup">
                  {(["private", "workspace"] as const).map((option) => {
                    const selected = dashboard.visibility === option;
                    return (
                      <button
                        key={option}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        disabled={!isOwner || updatingVisibility}
                        onClick={() => void handleVisibilityChange(option)}
                        className={cn(
                          "flex flex-col items-start gap-1 rounded-md border p-3 text-left transition-colors",
                          selected
                            ? "border-accent-strong bg-accent-subtle/10"
                            : "border-subtle bg-surface-1 hover:bg-layer-1"
                        )}
                      >
                        <div className="flex items-center gap-1.5 text-body-xs-semibold text-primary">
                          {option === "workspace" ? (
                            <GlobeOutline className="size-4 text-tertiary" />
                          ) : (
                            <LockOutline className="size-4 text-tertiary" />
                          )}
                          <span>{t(`custom_dashboards.visibility.${option}`)}</span>
                        </div>
                        <p className="text-caption-sm-regular text-tertiary">
                          {t(`custom_dashboards.visibility.${option}_description`)}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-3 border-t border-subtle pt-4">
                <div className="flex items-center justify-between">
                  <span className="text-body-xs-semibold text-primary">
                    {t("custom_dashboards.share.members_heading")}
                  </span>
                  <span className="text-caption-sm-regular text-tertiary">{draftShares.length}/50</span>
                </div>

                {isOwner && (
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="min-w-48 flex-1">
                      <MemberSelect
                        variant="select-md"
                        value={selectedUserId || null}
                        onChange={(id) => setSelectedUserId(id)}
                        excludeIds={excludedMemberIds}
                        placeholder={t("custom_dashboards.share.select_member")}
                      />
                    </div>
                    <select
                      aria-label={t("custom_dashboards.share.role_label")}
                      value={selectedRole}
                      onChange={(event) => setSelectedRole(event.target.value as "viewer" | "editor")}
                      className="rounded-md border border-subtle bg-surface-1 px-2.5 py-1.5 text-body-xs-regular text-primary"
                    >
                      <option value="viewer">{t("custom_dashboards.roles.viewer")}</option>
                      <option value="editor">{t("custom_dashboards.roles.editor")}</option>
                    </select>
                    <Button
                      variant="secondary"
                      type="button"
                      size="sm"
                      stretch="auto"
                      disabled={!selectedUserId || draftShares.length >= 50}
                      onClick={handleAddShare}
                      label={t("add")}
                    />
                  </div>
                )}

                {loadingShares ? (
                  <p role="status" className="text-body-xs-regular text-tertiary">
                    {t("common.loading")}
                  </p>
                ) : draftShares.length === 0 ? (
                  <p className="text-body-xs-regular text-tertiary">{t("custom_dashboards.share.empty")}</p>
                ) : (
                  <ul className="divide-y divide-subtle rounded-md border border-subtle">
                    {draftShares.map((share) => {
                      const member = getUserDetails(share.user_id);
                      const label = member?.display_name || member?.email || share.user_id;
                      return (
                        <li key={share.user_id} className="flex items-center justify-between gap-2 px-3 py-2">
                          <span className="truncate text-body-xs-medium text-primary">{label}</span>
                          <div className="flex items-center gap-2">
                            <select
                              aria-label={`${label} ${t("custom_dashboards.share.role_label")}`}
                              value={share.role}
                              disabled={!isOwner}
                              onChange={(event) =>
                                handleRoleChange(share.user_id, event.target.value as "viewer" | "editor")
                              }
                              className="rounded-md border border-subtle bg-surface-1 px-2 py-1 text-caption-sm-regular text-primary"
                            >
                              <option value="viewer">{t("custom_dashboards.roles.viewer")}</option>
                              <option value="editor">{t("custom_dashboards.roles.editor")}</option>
                            </select>
                            {isOwner && (
                              <Button
                                variant="ghost"
                                type="button"
                                size="sm"
                                stretch="auto"
                                aria-label={t("custom_dashboards.share.remove_member")}
                                onClick={() => handleRemoveShare(share.user_id)}
                                icon={<DeleteOutline className="size-3.5" />}
                                label=""
                              />
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>
          </DialogBody>
          <DialogActions>
            <Button variant="secondary" type="button" size="sm" stretch="auto" onClick={onClose} label={t("cancel")} />
            {isOwner && (
              <Button
                variant="primary"
                type="button"
                size="sm"
                stretch="auto"
                loading={savingShares}
                onClick={() => void handleSaveShares()}
                label={t("save")}
              />
            )}
          </DialogActions>
        </DialogMain>
      </DialogContent>
    </Dialog>
  );
});
