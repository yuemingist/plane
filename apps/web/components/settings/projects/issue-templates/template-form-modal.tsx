/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { CloseOutline } from "@makeplane/propel/icons";
import { Button } from "@makeplane/propel/components/button";
import { Checkbox } from "@makeplane/propel/components/checkbox";
import {
  Dialog,
  DialogActions,
  DialogBody,
  DialogClose,
  DialogCloseGroup,
  DialogContent,
  DialogHeader,
  DialogHeading,
  DialogMain,
  DialogTitle,
} from "@makeplane/propel/components/dialog";
import { IconButton } from "@makeplane/propel/components/icon-button";
import { Input } from "@makeplane/propel/components/input";
import { Switch } from "@makeplane/propel/components/switch";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { IIssueLabel, IIssueTemplate, IState, TIssuePriorities } from "@plane/types";
import { issueTemplateService } from "@/services/issue/issue-template.service";
import {
  TEMPLATE_PRIORITIES,
  buildTemplateInput,
  htmlToPlainText,
  type TIssueTemplateFormDraft,
} from "./template-utils";

export type TTemplateMemberOption = {
  id: string;
  label: string;
};

type Props = {
  isOpen: boolean;
  onClose: () => void;
  onSaved: () => Promise<unknown> | void;
  workspaceSlug: string;
  projectId: string;
  template?: IIssueTemplate | null;
  states: IState[];
  labels: IIssueLabel[];
  members: TTemplateMemberOption[];
};

const createInitialDraft = (template?: IIssueTemplate | null): TIssueTemplateFormDraft => ({
  name: template?.name ?? "",
  description: template?.description ?? "",
  is_default: Boolean(template?.is_default),
  prefill_name: template?.prefill?.name ?? "",
  prefill_description: htmlToPlainText(template?.prefill?.description_html),
  prefill_state_id: template?.prefill?.state_id ?? "",
  prefill_priority: template?.prefill?.priority ?? "",
  prefill_label_ids: [...(template?.prefill?.label_ids ?? [])],
  prefill_assignee_ids: [...(template?.prefill?.assignee_ids ?? [])],
});

const toggleSelection = (list: string[], id: string): string[] =>
  list.includes(id) ? list.filter((item) => item !== id) : [...list, id];

export function IssueTemplateFormModal({
  isOpen,
  onClose,
  onSaved,
  workspaceSlug,
  projectId,
  template,
  states,
  labels,
  members,
}: Props) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<TIssueTemplateFormDraft>(() => createInitialDraft(template));
  const [validationError, setValidationError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setDraft(createInitialDraft(template));
    setValidationError(null);
  }, [isOpen, template]);

  const nonTriageStates = states;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSaving) return;

    if (!draft.name.trim()) {
      setValidationError(t("project_settings.issue_templates.name_required"));
      return;
    }

    setValidationError(null);
    setIsSaving(true);
    try {
      const payload = buildTemplateInput(draft, template?.prefill);
      if (template) {
        await issueTemplateService.update(workspaceSlug, projectId, template.id, payload);
      } else {
        await issueTemplateService.create(workspaceSlug, projectId, payload);
      }
      await onSaved();
      setToast({
        type: "success",
        title: t("toast.success"),
        message: t("project_settings.issue_templates.save_success"),
      });
      onClose();
    } catch {
      setToast({
        type: "error",
        title: t("toast.error"),
        message: t("project_settings.issue_templates.save_failed"),
      });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open && !isSaving) onClose();
      }}
    >
      <DialogContent size="md">
        <DialogCloseGroup>
          <IconButton
            variant="ghost"
            size="xs"
            aria-label={t("close")}
            icon={<CloseOutline />}
            render={<DialogClose />}
          />
        </DialogCloseGroup>
        <form onSubmit={(event) => void handleSubmit(event)} className="flex min-h-0 flex-1 flex-col">
          <DialogMain>
            <DialogHeader>
              <DialogHeading>
                <DialogTitle>
                  {template
                    ? t("project_settings.issue_templates.edit_template")
                    : t("project_settings.issue_templates.new_template")}
                </DialogTitle>
              </DialogHeading>
            </DialogHeader>
            <DialogBody tabIndex={0}>
              <div className="flex flex-col gap-4 text-body-sm-regular">
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="issue-template-name" className="text-body-xs-medium text-primary">
                    {t("project_settings.issue_templates.name_label")}
                  </label>
                  <Input
                    id="issue-template-name"
                    size="md"
                    placeholder={t("project_settings.issue_templates.name_placeholder")}
                    value={draft.name}
                    disabled={isSaving}
                    onChange={(event) => {
                      setDraft((prev) => ({ ...prev, name: event.target.value }));
                      setValidationError(null);
                    }}
                  />
                </div>

                <div className="flex flex-col gap-1.5">
                  <label htmlFor="issue-template-description" className="text-body-xs-medium text-primary">
                    {t("project_settings.issue_templates.description_label")}
                  </label>
                  <input
                    id="issue-template-description"
                    type="text"
                    className="h-9 w-full rounded-md border border-subtle bg-surface-1 px-3 text-body-sm-regular text-primary outline-none focus:border-accent-strong"
                    placeholder={t("project_settings.issue_templates.description_placeholder")}
                    value={draft.description}
                    disabled={isSaving}
                    onChange={(event) => setDraft((prev) => ({ ...prev, description: event.target.value }))}
                  />
                </div>

                <div className="flex items-center justify-between rounded-md border border-subtle px-3 py-2">
                  <label htmlFor="issue-template-default" className="text-body-xs-medium text-primary">
                    {t("project_settings.issue_templates.is_default_label")}
                  </label>
                  <Switch
                    id="issue-template-default"
                    size="sm"
                    aria-label={t("project_settings.issue_templates.is_default_label")}
                    checked={draft.is_default}
                    disabled={isSaving}
                    onCheckedChange={(checked) => setDraft((prev) => ({ ...prev, is_default: checked }))}
                  />
                </div>

                <div className="border-t border-subtle pt-3">
                  <h4 className="mb-3 text-body-xs-semibold text-secondary">
                    {t("project_settings.issue_templates.prefill_heading")}
                  </h4>
                  <div className="flex flex-col gap-3">
                    <div className="flex flex-col gap-1.5">
                      <label htmlFor="issue-template-prefill-title" className="text-body-xs-medium text-primary">
                        {t("project_settings.issue_templates.prefill_title_label")}
                      </label>
                      <Input
                        id="issue-template-prefill-title"
                        size="md"
                        placeholder={t("project_settings.issue_templates.prefill_title_placeholder")}
                        value={draft.prefill_name}
                        disabled={isSaving}
                        onChange={(event) => setDraft((prev) => ({ ...prev, prefill_name: event.target.value }))}
                      />
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <label htmlFor="issue-template-prefill-description" className="text-body-xs-medium text-primary">
                        {t("project_settings.issue_templates.prefill_description_label")}
                      </label>
                      <textarea
                        id="issue-template-prefill-description"
                        rows={3}
                        className="w-full rounded-md border border-subtle bg-surface-1 px-3 py-2 text-body-sm-regular text-primary outline-none focus:border-accent-strong"
                        placeholder={t("project_settings.issue_templates.prefill_description_placeholder")}
                        value={draft.prefill_description}
                        disabled={isSaving}
                        onChange={(event) => setDraft((prev) => ({ ...prev, prefill_description: event.target.value }))}
                      />
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="flex flex-col gap-1.5">
                        <label htmlFor="issue-template-prefill-state" className="text-body-xs-medium text-primary">
                          {t("project_settings.issue_templates.prefill_state_label")}
                        </label>
                        <select
                          id="issue-template-prefill-state"
                          className="h-9 w-full rounded-md border border-subtle bg-surface-1 px-3 text-body-sm-regular text-primary outline-none focus:border-accent-strong"
                          value={draft.prefill_state_id}
                          disabled={isSaving}
                          onChange={(event) => setDraft((prev) => ({ ...prev, prefill_state_id: event.target.value }))}
                        >
                          <option value="">{t("project_settings.issue_templates.unset_option")}</option>
                          {nonTriageStates.map((stateItem) => (
                            <option key={stateItem.id} value={stateItem.id}>
                              {stateItem.name}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="flex flex-col gap-1.5">
                        <label htmlFor="issue-template-prefill-priority" className="text-body-xs-medium text-primary">
                          {t("project_settings.issue_templates.prefill_priority_label")}
                        </label>
                        <select
                          id="issue-template-prefill-priority"
                          className="h-9 w-full rounded-md border border-subtle bg-surface-1 px-3 text-body-sm-regular text-primary outline-none focus:border-accent-strong"
                          value={draft.prefill_priority}
                          disabled={isSaving}
                          onChange={(event) =>
                            setDraft((prev) => ({
                              ...prev,
                              prefill_priority: event.target.value as "" | TIssuePriorities,
                            }))
                          }
                        >
                          <option value="">{t("project_settings.issue_templates.unset_option")}</option>
                          {TEMPLATE_PRIORITIES.map((priority) => (
                            <option key={priority} value={priority}>
                              {t(`project_settings.sla.priorities.${priority}`)}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    {labels.length > 0 && (
                      <div className="flex flex-col gap-1.5">
                        <span className="text-body-xs-medium text-primary">
                          {t("project_settings.issue_templates.prefill_labels_label")}
                        </span>
                        <div className="flex flex-wrap gap-2">
                          {labels.map((label) => (
                            <label
                              key={label.id}
                              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-subtle px-2 py-1 text-body-xs-regular text-primary"
                            >
                              <Checkbox
                                checked={draft.prefill_label_ids.includes(label.id)}
                                disabled={isSaving}
                                onCheckedChange={() =>
                                  setDraft((prev) => ({
                                    ...prev,
                                    prefill_label_ids: toggleSelection(prev.prefill_label_ids, label.id),
                                  }))
                                }
                              />
                              <span>{label.name}</span>
                            </label>
                          ))}
                        </div>
                      </div>
                    )}

                    {members.length > 0 && (
                      <div className="flex flex-col gap-1.5">
                        <span className="text-body-xs-medium text-primary">
                          {t("project_settings.issue_templates.prefill_assignees_label")}
                        </span>
                        <div className="flex flex-wrap gap-2">
                          {members.map((member) => (
                            <label
                              key={member.id}
                              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-subtle px-2 py-1 text-body-xs-regular text-primary"
                            >
                              <Checkbox
                                checked={draft.prefill_assignee_ids.includes(member.id)}
                                disabled={isSaving}
                                onCheckedChange={() =>
                                  setDraft((prev) => ({
                                    ...prev,
                                    prefill_assignee_ids: toggleSelection(prev.prefill_assignee_ids, member.id),
                                  }))
                                }
                              />
                              <span>{member.label}</span>
                            </label>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {validationError && (
                  <p role="alert" className="text-body-xs-regular text-danger-primary">
                    {validationError}
                  </p>
                )}
              </div>
            </DialogBody>
            <DialogActions>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                stretch="auto"
                disabled={isSaving}
                label={t("cancel")}
                onClick={onClose}
              />
              <Button
                type="submit"
                variant="primary"
                size="sm"
                stretch="auto"
                disabled={isSaving}
                label={isSaving ? t("common.saving") : t("common.save_changes")}
              />
            </DialogActions>
          </DialogMain>
        </form>
      </DialogContent>
    </Dialog>
  );
}
