/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { FormEvent } from "react";
import { useRef, useState } from "react";
import { observer } from "mobx-react";
import useSWR from "swr";
import { Button } from "@makeplane/propel/components/button";
import {
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogHeading,
  DialogMain,
  DialogTitle,
} from "@makeplane/propel/components/dialog";
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import { EIssuesStoreType } from "@plane/types";
import type { IIssueTemplate, IIssueTemplatePrefill } from "@plane/types";
import { isTemplateStaleError } from "@/components/settings/projects/issue-templates/template-utils";
import { useIssueType } from "@/hooks/store/use-issue-type";
import { useIssues } from "@/hooks/store/use-issues";
import { useProject } from "@/hooks/store/use-project";
import { useUser } from "@/hooks/store/user";
import { issueTemplateService } from "@/services/issue/issue-template.service";

type TAppliedTemplate = {
  templateId: string;
  templateName: string;
  prefill: IIssueTemplatePrefill;
  prefilledTitle?: string;
};

type Props = { workspaceSlug: string; onClose: () => void };

const fieldClass = "w-full rounded-md border border-subtle bg-surface-1 px-2 py-1.5 text-primary";

function readRecent(key: string) {
  try {
    return window.localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function remember(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // A restricted storage context must not block creation.
  }
}

export const QuickCapture = observer(function QuickCapture({ workspaceSlug, onClose }: Props) {
  const { t } = useTranslation();
  const { data: user, projectsWithCreatePermissions } = useUser();
  const { workspaceProjectIds, getPartialProjectById, fetchProjectDetails } = useProject();
  const { fetchProjectWorkItemTypes, getActiveTypes, getDefaultType } = useIssueType();
  const {
    issues: { createIssue },
  } = useIssues(EIssuesStoreType.PROJECT);
  const key = `plane:quick-capture:${user?.id}:${workspaceSlug}`;
  const projectKey = `${key}:project`;
  const [selectedProject, setSelectedProject] = useState(() => readRecent(projectKey));
  const [selectedTypes, setSelectedTypes] = useState<Record<string, string>>({});
  const [selectedTemplates, setSelectedTemplates] = useState<Record<string, string>>({});
  const [appliedTemplate, setAppliedTemplate] = useState<TAppliedTemplate | null>(null);
  const [applyingTemplate, setApplyingTemplate] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const titleInput = useRef<HTMLInputElement>(null);
  const projects = (workspaceProjectIds ?? [])
    .filter((id) => projectsWithCreatePermissions?.[id] !== undefined)
    .map((id) => getPartialProjectById(id))
    .filter((project) => project !== undefined)
    .filter((project) => !project.archived_at);
  const project = projects.find((item) => item.id === selectedProject) ?? projects[0];
  const projectId = project?.id ?? "";
  const projectFlag = project?.is_issue_type_enabled;
  const details = useSWR(
    projectId && projectFlag === undefined ? ["quick-capture-project", workspaceSlug, projectId] : null,
    ([, slug, id]) => fetchProjectDetails(slug, id)
  );
  const typeEnabled = projectFlag ?? details.data?.is_issue_type_enabled;
  const types = useSWR(typeEnabled ? ["quick-capture-types", workspaceSlug, projectId] : null, ([, slug, id]) =>
    fetchProjectWorkItemTypes(slug, id)
  );
  const templates = useSWR<IIssueTemplate[]>(
    projectId ? ["quick-capture-templates", workspaceSlug, projectId] : null,
    ([, slug, id]: readonly [string, string, string]) => issueTemplateService.list(slug, id)
  );
  const projectTemplates = templates.data ?? [];
  const selectedTemplateId = selectedTemplates[projectId] ?? "";
  const activeAppliedTemplate =
    selectedTemplateId && appliedTemplate?.templateId === selectedTemplateId ? appliedTemplate : null;
  const activeTypes = getActiveTypes(projectId) ?? [];
  const typeKey = `${key}:type:${projectId}`;
  const recentType = selectedTypes[projectId] ?? readRecent(typeKey);
  const preferredType = getDefaultType(projectId)?.id;
  const typeId =
    activeTypes.find((type) => type.id === recentType)?.id ??
    activeTypes.find((type) => type.id === preferredType)?.id ??
    activeTypes[0]?.id ??
    "";
  const loadFailed = !!(details.error || types.error);
  const waiting = !!projectId && (details.isLoading || types.isLoading);
  const canSubmit = !!projectId && !!name.trim() && !loadFailed && !waiting && !busy && !applyingTemplate;

  const handleTemplateSelect = async (nextTemplateId: string) => {
    setSelectedTemplates((prev) => ({ ...prev, [projectId]: nextTemplateId }));
    if (!nextTemplateId) {
      if (appliedTemplate?.prefilledTitle && name === appliedTemplate.prefilledTitle) {
        setName("");
      }
      setAppliedTemplate(null);
      return;
    }

    const templateName = projectTemplates.find((tpl) => tpl.id === nextTemplateId)?.name ?? "";
    setApplyingTemplate(true);
    try {
      const { prefill } = await issueTemplateService.apply(workspaceSlug, projectId, nextTemplateId);
      const prefilledTitle = prefill.name?.trim() ? prefill.name : undefined;
      if (prefilledTitle && (!name.trim() || name === appliedTemplate?.prefilledTitle)) {
        setName(prefilledTitle);
      }
      if (typeEnabled && prefill.type_id) {
        setSelectedTypes((prev) => ({ ...prev, [projectId]: prefill.type_id! }));
      }
      setAppliedTemplate({
        templateId: nextTemplateId,
        templateName,
        prefill,
        prefilledTitle,
      });
    } catch (error) {
      setSelectedTemplates((prev) => ({ ...prev, [projectId]: "" }));
      setAppliedTemplate(null);
      setToast({
        type: "error",
        title: t("error"),
        message: isTemplateStaleError(error) ? t("issue_templates.stale_error") : t("common.something_went_wrong"),
      });
    } finally {
      setApplyingTemplate(false);
    }
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    try {
      await createIssue(workspaceSlug, projectId, {
        project_id: projectId,
        name: name.trim(),
        ...(typeEnabled && typeId ? { type_id: typeId } : {}),
        ...(activeAppliedTemplate ? { template_id: activeAppliedTemplate.templateId } : {}),
      });
      remember(projectKey, projectId);
      if (typeEnabled && typeId) remember(typeKey, typeId);
      setToast({ type: "success", title: t("success"), message: t("issue_created_successfully") });
      setName("");
      setSelectedTemplates((prev) => ({ ...prev, [projectId]: "" }));
      setAppliedTemplate(null);
      titleInput.current?.focus();
    } catch {
      setToast({ type: "error", title: t("error"), message: t("issue_creation_failed") });
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent size="xs">
        <form onSubmit={(event) => void submit(event)} className="flex min-h-0 flex-col">
          <DialogMain>
            <DialogHeader>
              <DialogHeading>
                <DialogTitle>{t("power_k.creation_actions.quick_capture")}</DialogTitle>
                <DialogDescription>{t("power_k.creation_actions.quick_capture_hint")}</DialogDescription>
              </DialogHeading>
            </DialogHeader>
            <DialogBody>
              <div className="flex flex-col gap-3 text-body-sm-regular">
                <label className="flex flex-col gap-1">
                  {t("issue.title.label")}
                  <input
                    ref={titleInput}
                    className={fieldClass}
                    value={name}
                    readOnly={busy}
                    required
                    onChange={(event) => setName(event.target.value)}
                    onKeyDown={(event) => {
                      // Let Enter finish IME composition rather than submit a partial title.
                      if (event.key === "Enter" && event.nativeEvent.isComposing) event.preventDefault();
                    }}
                  />
                </label>
                <label className="flex flex-col gap-1">
                  {t("common.project")}
                  <select
                    className={fieldClass}
                    value={projectId}
                    disabled={busy || !projects.length}
                    onChange={(event) => setSelectedProject(event.target.value)}
                  >
                    {projects.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </label>
                {typeEnabled && (
                  <label className="flex flex-col gap-1">
                    {t("work_item_types.label_lowercase")}
                    <select
                      className={fieldClass}
                      value={typeId}
                      disabled={busy || waiting || !activeTypes.length}
                      onChange={(event) => setSelectedTypes({ ...selectedTypes, [projectId]: event.target.value })}
                    >
                      {activeTypes.map((type) => (
                        <option key={type.id} value={type.id}>
                          {type.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {projectTemplates.length > 0 && (
                  <label className="flex flex-col gap-1">
                    {t("issue_templates.from_template")}
                    <select
                      className={fieldClass}
                      value={selectedTemplateId}
                      disabled={busy || applyingTemplate}
                      onChange={(event) => void handleTemplateSelect(event.target.value)}
                    >
                      <option value="">{t("issue_templates.none")}</option>
                      {projectTemplates.map((template) => (
                        <option key={template.id} value={template.id}>
                          {template.is_default
                            ? `${template.name} (${t("project_settings.issue_templates.default_badge")})`
                            : template.name}
                        </option>
                      ))}
                    </select>
                    {activeAppliedTemplate && (
                      <span className="text-caption-sm-regular text-tertiary">
                        {t("issue_templates.prefill_applied", { name: activeAppliedTemplate.templateName })}
                      </span>
                    )}
                  </label>
                )}
                {waiting && <p role="status">{t("common.loading")}</p>}
                {loadFailed && (
                  <div role="alert" className="flex items-center gap-2">
                    {t("common.something_went_wrong")}
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      stretch="auto"
                      label={t("common.retry")}
                      onClick={() => {
                        if (details.error) void details.mutate();
                        if (types.error) void types.mutate();
                      }}
                    />
                  </div>
                )}
              </div>
            </DialogBody>
          </DialogMain>
          <DialogActions>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              stretch="auto"
              label={t("common.cancel")}
              onClick={onClose}
            />
            <Button
              type="submit"
              variant="primary"
              size="sm"
              stretch="auto"
              label={t("common.create")}
              disabled={!canSubmit}
              loading={busy}
            />
          </DialogActions>
        </form>
      </DialogContent>
    </Dialog>
  );
});
