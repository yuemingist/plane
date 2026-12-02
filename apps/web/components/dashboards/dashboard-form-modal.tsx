/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useMemo, useState } from "react";
import { observer } from "mobx-react";
import { GlobeOutline, LockOutline } from "@makeplane/propel/icons";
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
import type { TCustomDashboardDetail, TCustomDashboardUpdatePayload, TCustomDashboardVisibility } from "@plane/types";
import { EUserProjectRoles } from "@plane/types";
import { cn } from "@plane/utils";
import { ProjectSelect } from "@/components/dropdowns/project/project-select";
import { useCustomDashboard } from "@/hooks/store/use-custom-dashboard";
import { useProject } from "@/hooks/store/use-project";
import type { TCustomDashboardApiError } from "@/services/custom-dashboard.service";

type DashboardFormModalProps = {
  isOpen: boolean;
  onClose: () => void;
  workspaceSlug: string;
  dashboard?: TCustomDashboardDetail;
  onCreated?: (dashboard: TCustomDashboardDetail) => void;
  onUpdated?: (dashboard: TCustomDashboardDetail) => void;
};

export const DashboardFormModal = observer(function DashboardFormModal({
  isOpen,
  onClose,
  workspaceSlug,
  dashboard,
  onCreated,
  onUpdated,
}: DashboardFormModalProps) {
  const { t } = useTranslation();
  const { createDashboard, updateDashboard } = useCustomDashboard();
  const { getPartialProjectById } = useProject();

  const isEditMode = Boolean(dashboard);
  const canEditOwnershipFields = !dashboard || dashboard.my_access === "owner";

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [projectIds, setProjectIds] = useState<string[]>([]);
  const [visibility, setVisibility] = useState<TCustomDashboardVisibility>("private");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg(null);
    if (dashboard) {
      setName(dashboard.name);
      setDescription(dashboard.description ?? "");
      setProjectIds(dashboard.project_ids);
      setVisibility(dashboard.visibility);
    } else {
      setName("");
      setDescription("");
      setProjectIds([]);
      setVisibility("private");
    }
  }, [isOpen, dashboard]);

  const filterAuthorizedProject = useMemo(
    () => (projectId: string) => {
      const project = getPartialProjectById(projectId);
      if (!project?.member_role) return true;
      return project.member_role === EUserProjectRoles.ADMIN || project.member_role === EUserProjectRoles.MEMBER;
    },
    [getPartialProjectById]
  );

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setErrorMsg(t("custom_dashboards.validation.name_required"));
      return;
    }
    if (trimmedName.length > 120) {
      setErrorMsg(t("custom_dashboards.validation.name_max"));
      return;
    }
    if (description.length > 2000) {
      setErrorMsg(t("custom_dashboards.validation.description_max"));
      return;
    }
    if (canEditOwnershipFields && (projectIds.length < 1 || projectIds.length > 50)) {
      setErrorMsg(t("custom_dashboards.validation.project_ids_range"));
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    try {
      if (dashboard) {
        const payload: TCustomDashboardUpdatePayload = {
          name: trimmedName,
          description: description.trim(),
          ...(canEditOwnershipFields ? { project_ids: projectIds, visibility } : {}),
        };
        const updated = await updateDashboard(workspaceSlug, dashboard.id, payload);
        setToast({
          type: "success",
          title: t("common.success"),
          message: t("custom_dashboards.toasts.updated"),
        });
        onUpdated?.(updated);
        onClose();
      } else {
        const created = await createDashboard(workspaceSlug, {
          name: trimmedName,
          description: description.trim(),
          project_ids: projectIds,
          visibility,
        });
        setToast({
          type: "success",
          title: t("common.success"),
          message: t("custom_dashboards.toasts.created"),
        });
        onCreated?.(created);
        onClose();
      }
    } catch (error) {
      const apiErr = error as TCustomDashboardApiError;
      setErrorMsg(apiErr.message || t("common.something_went_wrong"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="md">
        <DialogMain>
          <form onSubmit={(event) => void handleSubmit(event)}>
            <DialogHeader>
              <DialogHeading>
                <DialogTitle>
                  {isEditMode ? t("custom_dashboards.edit_board") : t("custom_dashboards.create_board")}
                </DialogTitle>
              </DialogHeading>
            </DialogHeader>
            <DialogBody>
              <div className="space-y-4">
                {errorMsg && (
                  <p
                    role="alert"
                    className="rounded-md border border-danger-subtle bg-danger-subtle/20 px-3 py-2 text-body-xs-regular text-danger-primary"
                  >
                    {errorMsg}
                  </p>
                )}

                <label className="block space-y-1.5">
                  <span className="text-body-xs-semibold text-primary">{t("custom_dashboards.fields.name")}</span>
                  <input
                    type="text"
                    value={name}
                    maxLength={120}
                    onChange={(event) => setName(event.target.value)}
                    placeholder={t("custom_dashboards.placeholders.name")}
                    className="w-full rounded-md border border-subtle bg-surface-1 px-3 py-2 text-body-sm-regular text-primary focus:border-accent-strong focus:outline-none"
                  />
                </label>

                <label className="block space-y-1.5">
                  <span className="text-body-xs-semibold text-primary">
                    {t("custom_dashboards.fields.description")}
                  </span>
                  <textarea
                    rows={3}
                    value={description}
                    maxLength={2000}
                    onChange={(event) => setDescription(event.target.value)}
                    placeholder={t("custom_dashboards.placeholders.description")}
                    className="w-full rounded-md border border-subtle bg-surface-1 px-3 py-2 text-body-sm-regular text-primary focus:border-accent-strong focus:outline-none"
                  />
                </label>

                {canEditOwnershipFields && (
                  <>
                    <div className="space-y-1.5">
                      <span className="block text-body-xs-semibold text-primary">
                        {t("custom_dashboards.fields.projects")}
                      </span>
                      <ProjectSelect
                        multiple
                        projectList="joined"
                        variant="select-md"
                        value={projectIds}
                        onChange={setProjectIds}
                        filterOption={filterAuthorizedProject}
                        placeholder={t("custom_dashboards.placeholders.projects")}
                        className="w-full"
                      />
                      <p className="text-caption-sm-regular text-tertiary">
                        {t("custom_dashboards.hints.project_ids_range")}
                      </p>
                    </div>

                    <div className="space-y-1.5">
                      <span className="block text-body-xs-semibold text-primary">
                        {t("custom_dashboards.fields.visibility")}
                      </span>
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="radiogroup">
                        {(["private", "workspace"] as const).map((option) => {
                          const selected = visibility === option;
                          return (
                            <button
                              key={option}
                              type="button"
                              role="radio"
                              aria-checked={selected}
                              onClick={() => setVisibility(option)}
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
                  </>
                )}
              </div>
            </DialogBody>
            <DialogActions>
              <Button
                variant="secondary"
                type="button"
                size="sm"
                stretch="auto"
                onClick={onClose}
                label={t("cancel")}
              />
              <Button
                variant="primary"
                type="submit"
                size="sm"
                stretch="auto"
                loading={submitting}
                label={isEditMode ? t("save") : t("custom_dashboards.actions.create")}
              />
            </DialogActions>
          </form>
        </DialogMain>
      </DialogContent>
    </Dialog>
  );
});

type DashboardCloneModalProps = {
  isOpen: boolean;
  onClose: () => void;
  workspaceSlug: string;
  dashboard: TCustomDashboardDetail;
  onCloned?: (cloned: TCustomDashboardDetail) => void;
};

export const DashboardCloneModal = observer(function DashboardCloneModal({
  isOpen,
  onClose,
  workspaceSlug,
  dashboard,
  onCloned,
}: DashboardCloneModalProps) {
  const { t } = useTranslation();
  const { cloneDashboard } = useCustomDashboard();
  const [name, setName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const copySuffix = t("custom_dashboards.copy_suffix");

  useEffect(() => {
    if (!isOpen) return;
    setName(`${dashboard.name} (${copySuffix})`.slice(0, 120));
  }, [isOpen, dashboard.name, copySuffix]);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSubmitting(true);
    try {
      const cloned = await cloneDashboard(workspaceSlug, dashboard.id, name.trim() || undefined);
      setToast({
        type: "success",
        title: t("common.success"),
        message: t("custom_dashboards.toasts.cloned"),
      });
      onCloned?.(cloned);
      onClose();
    } catch (error) {
      const apiErr = error as TCustomDashboardApiError;
      setToast({
        type: "error",
        title: t("common.error.label"),
        message: apiErr.message || t("common.something_went_wrong"),
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="sm">
        <DialogMain>
          <form onSubmit={(event) => void handleSubmit(event)}>
            <DialogHeader>
              <DialogHeading>
                <DialogTitle>{t("custom_dashboards.clone_board")}</DialogTitle>
              </DialogHeading>
            </DialogHeader>
            <DialogBody>
              <label className="block space-y-1.5">
                <span className="text-body-xs-semibold text-primary">{t("custom_dashboards.fields.name")}</span>
                <input
                  type="text"
                  value={name}
                  maxLength={120}
                  onChange={(event) => setName(event.target.value)}
                  className="w-full rounded-md border border-subtle bg-surface-1 px-3 py-2 text-body-sm-regular text-primary focus:border-accent-strong focus:outline-none"
                />
              </label>
            </DialogBody>
            <DialogActions>
              <Button
                variant="secondary"
                type="button"
                size="sm"
                stretch="auto"
                onClick={onClose}
                label={t("cancel")}
              />
              <Button
                variant="primary"
                type="submit"
                size="sm"
                stretch="auto"
                loading={submitting}
                label={t("custom_dashboards.actions.clone")}
              />
            </DialogActions>
          </form>
        </DialogMain>
      </DialogContent>
    </Dialog>
  );
});
