/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import useSWR from "swr";
import { Badge } from "@makeplane/propel/components/badge";
import { Button } from "@makeplane/propel/components/button";
import { Input } from "@makeplane/propel/components/input";
import { Switch } from "@makeplane/propel/components/switch";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { IProjectSLAPolicy, TIssuePriorities } from "@plane/types";
import { projectSLAPath, slaService } from "@/services/sla.service";
import {
  SLA_PRIORITIES,
  createDraftsFromPolicy,
  validateAndBuildSLAPolicyPayload,
  type TSLAHourDrafts,
  type TSLAHourField,
} from "./sla-utils";

type Props = {
  workspaceSlug: string;
  projectId: string;
  isAdmin: boolean;
};

export function ProjectSLASettingsCard({ workspaceSlug, projectId, isAdmin }: Props) {
  const { t } = useTranslation();
  const path = projectSLAPath(workspaceSlug, projectId);

  const {
    data: policy,
    error,
    mutate,
  } = useSWR<IProjectSLAPolicy>(path, () => slaService.getProjectSLA(workspaceSlug, projectId));

  const [enabled, setEnabled] = useState(false);
  const [drafts, setDrafts] = useState<TSLAHourDrafts>(() => createDraftsFromPolicy());
  const [invalidKeys, setInvalidKeys] = useState<Set<string>>(() => new Set());
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (!policy) return;
    setEnabled(Boolean(policy.enabled));
    setDrafts(createDraftsFromPolicy(policy));
    setInvalidKeys(new Set());
  }, [policy]);

  const updateHourDraft = (priority: TIssuePriorities, field: TSLAHourField, value: string) => {
    setDrafts((prev) => ({
      ...prev,
      [priority]: {
        ...prev[priority],
        [field]: value,
      },
    }));
    const key = `${priority}.${field}`;
    setInvalidKeys((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!isAdmin || isSaving) return;

    const validation = validateAndBuildSLAPolicyPayload(enabled, drafts);
    if (!validation.ok) {
      setInvalidKeys(validation.invalidKeys);
      return;
    }

    setIsSaving(true);
    try {
      const updated = await slaService.updateProjectSLA(workspaceSlug, projectId, validation.payload);
      await mutate(updated, { revalidate: false });
      setToast({
        type: "success",
        title: t("toast.success"),
        message: t("project_settings.sla.save_success"),
      });
    } catch {
      setToast({
        type: "error",
        title: t("toast.error"),
        message: t("project_settings.sla.save_failed"),
      });
    } finally {
      setIsSaving(false);
    }
  };

  if (error && !policy) {
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-subtle p-4 text-body-sm-regular"
      >
        <span className="text-danger-primary">{t("common.something_went_wrong")}</span>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          stretch="auto"
          label={t("common.retry")}
          onClick={() => void mutate()}
        />
      </div>
    );
  }

  if (!policy) {
    return (
      <div role="status" className="rounded-lg border border-subtle p-6 text-body-sm-regular text-tertiary">
        {t("common.loading")}
      </div>
    );
  }

  const controlsDisabled = !isAdmin || isSaving;

  return (
    <form
      onSubmit={(event) => void handleSubmit(event)}
      className="flex flex-col gap-6 rounded-lg border border-subtle p-5"
    >
      <div className="flex flex-col gap-3 border-b border-subtle pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="project-sla-enabled" className="text-body-sm-semibold text-primary">
              {t("project_settings.sla.enable_label")}
            </label>
            <Badge
              size="xs"
              variant={enabled ? "brand" : "neutral"}
              label={t("project_settings.sla.revision_badge", { revision: policy.revision })}
            />
          </div>
          <p className="text-body-xs-regular text-tertiary">{t("project_settings.sla.enable_hint")}</p>
        </div>

        <Switch
          id="project-sla-enabled"
          size="sm"
          aria-label={t("project_settings.sla.enable_label")}
          checked={enabled}
          disabled={controlsDisabled}
          onCheckedChange={(checked) => setEnabled(checked)}
        />
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-body-sm-regular">
          <thead>
            <tr className="border-b border-subtle text-body-xs-semibold text-tertiary">
              <th className="py-2 pr-4 font-medium">{t("project_settings.sla.priority_column")}</th>
              <th className="px-3 py-2 font-medium">{t("project_settings.sla.response_hours_column")}</th>
              <th className="py-2 pl-3 font-medium">{t("project_settings.sla.resolution_hours_column")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-subtle">
            {SLA_PRIORITIES.map((priority) => {
              const priorityLabel = t(`project_settings.sla.priorities.${priority}`);
              const responseKey = `${priority}.response_hours`;
              const resolutionKey = `${priority}.resolution_hours`;
              const row = drafts[priority];

              return (
                <tr key={priority}>
                  <td className="py-3 pr-4 text-body-sm-medium text-primary">{priorityLabel}</td>
                  <td className="px-3 py-2.5">
                    <Input
                      size="md"
                      type="text"
                      inputMode="numeric"
                      aria-label={`${priorityLabel} - ${t("project_settings.sla.response_hours_column")}`}
                      aria-invalid={invalidKeys.has(responseKey)}
                      placeholder={t("project_settings.sla.hours_placeholder")}
                      value={row.response_hours}
                      disabled={controlsDisabled}
                      onChange={(event) => updateHourDraft(priority, "response_hours", event.target.value)}
                    />
                  </td>
                  <td className="py-2.5 pl-3">
                    <Input
                      size="md"
                      type="text"
                      inputMode="numeric"
                      aria-label={`${priorityLabel} - ${t("project_settings.sla.resolution_hours_column")}`}
                      aria-invalid={invalidKeys.has(resolutionKey)}
                      placeholder={t("project_settings.sla.hours_placeholder")}
                      value={row.resolution_hours}
                      disabled={controlsDisabled}
                      onChange={(event) => updateHourDraft(priority, "resolution_hours", event.target.value)}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {invalidKeys.size > 0 && (
        <p role="alert" className="text-body-xs-regular text-danger-primary">
          {t("project_settings.sla.hours_validation_error")}
        </p>
      )}

      {!isAdmin && <p className="text-body-xs-regular text-tertiary">{t("project_settings.sla.admin_only_hint")}</p>}

      {isAdmin && (
        <div className="flex justify-end">
          <Button
            type="submit"
            variant="primary"
            size="md"
            stretch="auto"
            disabled={isSaving}
            label={isSaving ? t("common.saving") : t("common.save_changes")}
          />
        </div>
      )}
    </form>
  );
}
