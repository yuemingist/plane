/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import { observer } from "mobx-react";
import useSWR from "swr";
import { Badge } from "@makeplane/propel/components/badge";
import { Button } from "@makeplane/propel/components/button";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { IIssueTemplate } from "@plane/types";
import { useLabel } from "@/hooks/store/use-label";
import { useMember } from "@/hooks/store/use-member";
import { useProjectState } from "@/hooks/store/use-project-state";
import { issueTemplateService, issueTemplatesPath } from "@/services/issue/issue-template.service";
import { IssueTemplateFormModal, type TTemplateMemberOption } from "./template-form-modal";

type Props = {
  workspaceSlug: string;
  projectId: string;
};

export const IssueTemplatesSettings = observer(function IssueTemplatesSettings({ workspaceSlug, projectId }: Props) {
  const { t } = useTranslation();
  const { getProjectStates, fetchProjectStates } = useProjectState();
  const { getProjectLabels, fetchProjectLabels } = useLabel();
  const {
    getUserDetails,
    project: { getProjectMemberIds, fetchProjectMembers },
  } = useMember();

  const path = issueTemplatesPath(workspaceSlug, projectId);
  const {
    data: templates,
    error,
    mutate,
  } = useSWR<IIssueTemplate[]>(path, () => issueTemplateService.list(workspaceSlug, projectId));

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState<IIssueTemplate | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const states = getProjectStates(projectId) ?? [];
  const labels = getProjectLabels(projectId) ?? [];
  const memberIds = getProjectMemberIds(projectId, false) ?? [];
  const memberOptions: TTemplateMemberOption[] = memberIds.map((id) => {
    const details = getUserDetails(id);
    return { id, label: details?.display_name || details?.email || id };
  });

  useEffect(() => {
    if (!workspaceSlug || !projectId) return;
    if (!getProjectStates(projectId)) void fetchProjectStates(workspaceSlug, projectId).catch(() => {});
    if (!getProjectLabels(projectId)) void fetchProjectLabels(workspaceSlug, projectId).catch(() => {});
    if (!getProjectMemberIds(projectId, false)) void fetchProjectMembers(workspaceSlug, projectId).catch(() => {});
  }, [
    fetchProjectLabels,
    fetchProjectMembers,
    fetchProjectStates,
    getProjectLabels,
    getProjectMemberIds,
    getProjectStates,
    projectId,
    workspaceSlug,
  ]);

  const handleSetDefault = async (template: IIssueTemplate) => {
    if (busyId) return;
    setBusyId(template.id);
    try {
      await issueTemplateService.update(workspaceSlug, projectId, template.id, { is_default: true });
      await mutate();
      setToast({
        type: "success",
        title: t("toast.success"),
        message: t("project_settings.issue_templates.default_success"),
      });
    } catch {
      setToast({
        type: "error",
        title: t("toast.error"),
        message: t("project_settings.issue_templates.default_failed"),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (template: IIssueTemplate) => {
    if (busyId) return;
    setBusyId(template.id);
    try {
      await issueTemplateService.deleteTemplate(workspaceSlug, projectId, template.id);
      await mutate();
      setToast({
        type: "success",
        title: t("toast.success"),
        message: t("project_settings.issue_templates.delete_success"),
      });
    } catch {
      setToast({
        type: "error",
        title: t("toast.error"),
        message: t("project_settings.issue_templates.delete_failed"),
      });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex justify-end">
        <Button
          type="button"
          variant="primary"
          size="sm"
          stretch="auto"
          label={t("project_settings.issue_templates.new_template")}
          onClick={() => {
            setEditingTemplate(null);
            setIsModalOpen(true);
          }}
        />
      </div>

      {error && !templates ? (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-lg border border-subtle p-4">
          <span className="text-body-sm-regular text-danger-primary">{t("common.something_went_wrong")}</span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            stretch="auto"
            label={t("common.retry")}
            onClick={() => void mutate()}
          />
        </div>
      ) : !templates ? (
        <div role="status" className="rounded-lg border border-subtle p-6 text-body-sm-regular text-tertiary">
          {t("common.loading")}
        </div>
      ) : templates.length === 0 ? (
        <div className="rounded-lg border border-subtle p-6 text-center text-body-sm-regular text-tertiary">
          {t("project_settings.issue_templates.empty")}
        </div>
      ) : (
        <ul className="divide-y divide-subtle rounded-lg border border-subtle">
          {templates.map((template) => {
            const stateName = template.prefill.state_id
              ? states.find((s) => s.id === template.prefill.state_id)?.name
              : undefined;
            const priority = template.prefill.priority;
            const labelCount = template.prefill.label_ids?.length ?? 0;
            const assigneeCount = template.prefill.assignee_ids?.length ?? 0;

            return (
              <li key={template.id} className="flex flex-col justify-between gap-3 p-4 sm:flex-row sm:items-center">
                <div className="flex min-w-0 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-body-sm-semibold text-primary">{template.name}</span>
                    {template.is_default && (
                      <Badge size="xs" variant="brand" label={t("project_settings.issue_templates.default_badge")} />
                    )}
                  </div>
                  {template.description && <p className="text-body-xs-regular text-tertiary">{template.description}</p>}
                  <div className="flex flex-wrap gap-1.5">
                    {stateName && <Badge size="xs" variant="neutral" label={stateName} />}
                    {priority && (
                      <Badge size="xs" variant="neutral" label={t(`project_settings.sla.priorities.${priority}`)} />
                    )}
                    {labelCount > 0 && (
                      <Badge
                        size="xs"
                        variant="neutral"
                        label={`${t("project_settings.issue_templates.prefill_labels_label")}: ${labelCount}`}
                      />
                    )}
                    {assigneeCount > 0 && (
                      <Badge
                        size="xs"
                        variant="neutral"
                        label={`${t("project_settings.issue_templates.prefill_assignees_label")}: ${assigneeCount}`}
                      />
                    )}
                  </div>
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {!template.is_default && (
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      stretch="auto"
                      disabled={busyId !== null}
                      label={t("project_settings.issue_templates.set_default")}
                      onClick={() => void handleSetDefault(template)}
                    />
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    stretch="auto"
                    disabled={busyId !== null}
                    label={t("common.edit")}
                    onClick={() => {
                      setEditingTemplate(template);
                      setIsModalOpen(true);
                    }}
                  />
                  <Button
                    type="button"
                    variant="danger-outline"
                    size="sm"
                    stretch="auto"
                    disabled={busyId !== null}
                    label={t("common.delete")}
                    onClick={() => void handleDelete(template)}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <IssueTemplateFormModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onSaved={() => mutate()}
        workspaceSlug={workspaceSlug}
        projectId={projectId}
        template={editingTemplate}
        states={states}
        labels={labels}
        members={memberOptions}
      />
    </div>
  );
});
