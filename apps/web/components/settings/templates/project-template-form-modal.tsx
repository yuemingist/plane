/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { AddOutline, CloseOutline, DeleteOutline } from "@makeplane/propel/icons";
import { Badge } from "@makeplane/propel/components/badge";
import { Button } from "@makeplane/propel/components/button";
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
import type {
  IProjectTemplate,
  IProjectTemplateFeatures,
  IProjectTemplateIssueTypeConfig,
  IProjectTemplateLabelConfig,
  IProjectTemplateStarterItemConfig,
  IProjectTemplateStateConfig,
  TIssuePriorities,
  TProjectTemplateStateGroup,
} from "@plane/types";
import { projectTemplateService } from "@/services/template/project-template.service";
import {
  DEFAULT_PROJECT_TEMPLATE_FEATURES,
  DEFAULT_PROJECT_TEMPLATE_STATES,
  PROJECT_TEMPLATE_PRIORITIES,
  PROJECT_TEMPLATE_STATE_GROUPS,
  extractTemplateErrorMessage,
} from "./template-helpers";

type Props = {
  isOpen: boolean;
  onClose: () => void;
  onSaved: () => Promise<unknown> | void;
  workspaceSlug: string;
  template?: IProjectTemplate | null;
};

type TStateRow = IProjectTemplateStateConfig & { _rowId: string };
type TLabelRow = IProjectTemplateLabelConfig & { _rowId: string };
type TIssueTypeRow = IProjectTemplateIssueTypeConfig & { _rowId: string };
type TStarterRow = IProjectTemplateStarterItemConfig & { _rowId: string };

let rowSeq = 0;
const createRowId = (prefix: string) => `${prefix}-${++rowSeq}`;

const toStateRows = (items: IProjectTemplateStateConfig[]): TStateRow[] =>
  items.map((s) => ({
    name: s.name,
    group: s.group,
    color: s.color,
    default: s.default,
    description: s.description,
    _rowId: createRowId("state"),
  }));

const toLabelRows = (items: IProjectTemplateLabelConfig[]): TLabelRow[] =>
  items.map((l) => ({
    name: l.name,
    color: l.color,
    description: l.description,
    _rowId: createRowId("label"),
  }));

const toIssueTypeRows = (items: IProjectTemplateIssueTypeConfig[]): TIssueTypeRow[] =>
  items.map((it) => ({
    name: it.name,
    description: it.description,
    is_epic: it.is_epic,
    is_default: it.is_default,
    level: it.level,
    _rowId: createRowId("type"),
  }));

const toStarterRows = (items: IProjectTemplateStarterItemConfig[]): TStarterRow[] =>
  items.map((item) => ({
    name: item.name,
    description: item.description,
    priority: item.priority,
    state_name: item.state_name,
    label_names: [...(item.label_names ?? [])],
    _rowId: createRowId("starter"),
  }));

const FEATURE_SWITCHES: readonly { key: keyof IProjectTemplateFeatures; labelKey: string }[] = [
  { key: "cycle_view", labelKey: "templates.settings.form.project.features.cycles" },
  { key: "module_view", labelKey: "templates.settings.form.project.features.modules" },
  { key: "issue_views_view", labelKey: "templates.settings.form.project.features.views" },
  { key: "page_view", labelKey: "templates.settings.form.project.features.pages" },
  { key: "intake_view", labelKey: "templates.settings.form.project.features.intake" },
  { key: "is_time_tracking_enabled", labelKey: "templates.settings.form.project.features.time_tracking" },
  { key: "is_milestone_enabled", labelKey: "templates.settings.form.project.features.milestones" },
];

export function ProjectTemplateFormModal({ isOpen, onClose, onSaved, workspaceSlug, template }: Props) {
  const { t } = useTranslation();

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [defaultProjectName, setDefaultProjectName] = useState("");
  const [defaultProjectDescription, setDefaultProjectDescription] = useState("");
  const [network, setNetwork] = useState<0 | 2>(2);
  const [features, setFeatures] = useState<IProjectTemplateFeatures>(DEFAULT_PROJECT_TEMPLATE_FEATURES);
  const [statesConfig, setStatesConfig] = useState<TStateRow[]>(() => toStateRows(DEFAULT_PROJECT_TEMPLATE_STATES));
  const [labelsConfig, setLabelsConfig] = useState<TLabelRow[]>([]);
  const [isIssueTypeEnabled, setIsIssueTypeEnabled] = useState(false);
  const [issueTypesConfig, setIssueTypesConfig] = useState<TIssueTypeRow[]>([]);
  const [starterItemsConfig, setStarterItemsConfig] = useState<TStarterRow[]>([]);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    setName(template?.name ?? "");
    setDescription(template?.description ?? "");
    setDefaultProjectName(template?.default_project_name ?? "");
    setDefaultProjectDescription(template?.default_project_description ?? "");
    setNetwork(template?.network ?? 2);
    setFeatures({ ...DEFAULT_PROJECT_TEMPLATE_FEATURES, ...template?.features });
    setStatesConfig(
      toStateRows(template?.states_config?.length ? template.states_config : DEFAULT_PROJECT_TEMPLATE_STATES)
    );
    setLabelsConfig(toLabelRows(template?.labels_config ?? []));
    setIsIssueTypeEnabled(Boolean(template?.is_issue_type_enabled));
    setIssueTypesConfig(toIssueTypeRows(template?.issue_types_config ?? []));
    setStarterItemsConfig(toStarterRows(template?.starter_items_config ?? []));
    setValidationError(null);
  }, [isOpen, template]);

  const validateAndBuildPayload = () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setValidationError(t("templates.settings.form.project.template.name.validation.required"));
      return null;
    }

    const cleanedStates: IProjectTemplateStateConfig[] = statesConfig.map((s) => ({
      name: s.name.trim(),
      group: s.group,
      color: s.color.trim() || "#60646C",
      default: s.default,
      description: s.description,
    }));
    const defaultStatesCount = cleanedStates.filter((s) => s.default).length;
    if (cleanedStates.length < 1 || cleanedStates.length > 30 || defaultStatesCount !== 1) {
      setValidationError(t("templates.settings.form.project.states.validation.required"));
      return null;
    }
    const stateNameSet = new Set<string>();
    for (const s of cleanedStates) {
      if (!s.name) {
        setValidationError(t("templates.settings.form.project.states.validation.required"));
        return null;
      }
      const lower = s.name.toLowerCase();
      if (stateNameSet.has(lower)) {
        setValidationError(t("templates.settings.form.project.states.validation.duplicate"));
        return null;
      }
      stateNameSet.add(lower);
    }

    const cleanedLabels: IProjectTemplateLabelConfig[] = labelsConfig.map((l) => ({
      name: l.name.trim(),
      color: l.color.trim() || "#60646C",
      description: l.description,
    }));
    const labelNameSet = new Set<string>();
    for (const l of cleanedLabels) {
      if (!l.name) {
        setValidationError(t("templates.settings.form.project.labels.validation.duplicate"));
        return null;
      }
      const lower = l.name.toLowerCase();
      if (labelNameSet.has(lower)) {
        setValidationError(t("templates.settings.form.project.labels.validation.duplicate"));
        return null;
      }
      labelNameSet.add(lower);
    }

    const cleanedIssueTypes: IProjectTemplateIssueTypeConfig[] = isIssueTypeEnabled
      ? issueTypesConfig
          .filter((it) => it.name.trim())
          .map((it, idx) => ({
            name: it.name.trim(),
            description: it.description,
            is_epic: it.is_epic,
            level: it.level,
            is_default:
              idx === 0 ? (it.is_default ?? !issueTypesConfig.some((x) => x.is_default)) : Boolean(it.is_default),
          }))
      : [];

    const cleanedStarters = starterItemsConfig.map((item) => ({
      name: item.name.trim(),
      description: item.description?.trim() || "",
      priority: item.priority || "none",
      state_name: item.state_name && stateNameSet.has(item.state_name.toLowerCase()) ? item.state_name : undefined,
      label_names: (item.label_names ?? []).filter((ln) => labelNameSet.has(ln.toLowerCase())),
    }));

    for (const starter of cleanedStarters) {
      if (!starter.name) {
        setValidationError(t("templates.settings.form.project.starter_items.title_placeholder"));
        return null;
      }
    }

    return {
      name: trimmedName,
      description: description.trim(),
      default_project_name: defaultProjectName.trim(),
      default_project_description: defaultProjectDescription.trim(),
      network,
      is_issue_type_enabled: isIssueTypeEnabled,
      features,
      states_config: cleanedStates,
      labels_config: cleanedLabels,
      issue_types_config: cleanedIssueTypes,
      starter_items_config: cleanedStarters,
    };
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSaving) return;

    const payload = validateAndBuildPayload();
    if (!payload) return;

    setValidationError(null);
    setIsSaving(true);
    try {
      if (template) {
        await projectTemplateService.update(workspaceSlug, template.id, payload);
        setToast({
          type: "success",
          title: t("templates.settings.toasts.update.success.title"),
          message: t("templates.settings.toasts.update.success.message", {
            templateName: payload.name,
            templateType: t("templates.settings.options.project.label"),
          }),
        });
      } else {
        await projectTemplateService.create(workspaceSlug, payload);
        setToast({
          type: "success",
          title: t("templates.settings.toasts.create.success.title"),
          message: t("templates.settings.toasts.create.success.message", {
            templateName: payload.name,
            templateType: t("templates.settings.options.project.label"),
          }),
        });
      }
      await onSaved();
      onClose();
    } catch (error) {
      const message = extractTemplateErrorMessage(error, t("common.something_went_wrong"));
      setValidationError(message);
      setToast({
        type: "error",
        title: t("toast.error"),
        message,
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
      <DialogContent size="xl">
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
                    ? t("templates.settings.edit_project_template")
                    : t("templates.settings.new_project_template")}
                </DialogTitle>
              </DialogHeading>
            </DialogHeader>
            <DialogBody tabIndex={0}>
              <div className="flex flex-col gap-5 text-body-sm-regular">
                {/* Template info */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="project-tpl-name" className="text-body-xs-medium text-primary">
                      {t("templates.settings.form.project.template.name.label")} *
                    </label>
                    <Input
                      id="project-tpl-name"
                      size="md"
                      placeholder={t("templates.settings.form.project.template.name.placeholder")}
                      value={name}
                      disabled={isSaving}
                      onChange={(e) => {
                        setName(e.target.value);
                        setValidationError(null);
                      }}
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="project-tpl-desc" className="text-body-xs-medium text-primary">
                      {t("templates.settings.form.project.template.description.label")}
                    </label>
                    <Input
                      id="project-tpl-desc"
                      size="md"
                      placeholder={t("templates.settings.form.project.template.description.placeholder")}
                      value={description}
                      disabled={isSaving}
                      onChange={(e) => setDescription(e.target.value)}
                    />
                  </div>
                </div>

                {/* Default project settings */}
                <div className="grid grid-cols-1 gap-3 border-t border-subtle pt-4 sm:grid-cols-3">
                  <div className="flex flex-col gap-1.5 sm:col-span-2">
                    <label htmlFor="project-tpl-default-name" className="text-body-xs-medium text-primary">
                      {t("templates.settings.form.project.name.label")}
                    </label>
                    <Input
                      id="project-tpl-default-name"
                      size="md"
                      placeholder={t("templates.settings.form.project.name.placeholder")}
                      value={defaultProjectName}
                      disabled={isSaving}
                      onChange={(e) => setDefaultProjectName(e.target.value)}
                    />
                  </div>
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="project-tpl-network" className="text-body-xs-medium text-primary">
                      {t("templates.settings.form.project.network.label")}
                    </label>
                    <select
                      id="project-tpl-network"
                      className="h-9 w-full rounded-md border border-subtle bg-surface-1 px-3 text-body-sm-regular text-primary outline-none focus:border-accent-strong"
                      value={network}
                      disabled={isSaving}
                      onChange={(e) => setNetwork(Number(e.target.value) as 0 | 2)}
                    >
                      <option value={2}>{t("templates.settings.form.project.network.public")}</option>
                      <option value={0}>{t("templates.settings.form.project.network.secret")}</option>
                    </select>
                  </div>
                  <div className="flex flex-col gap-1.5 sm:col-span-3">
                    <label htmlFor="project-tpl-default-desc" className="text-body-xs-medium text-primary">
                      {t("templates.settings.form.project.description.label")}
                    </label>
                    <textarea
                      id="project-tpl-default-desc"
                      rows={2}
                      className="w-full rounded-md border border-subtle bg-surface-1 px-3 py-2 text-body-sm-regular text-primary outline-none focus:border-accent-strong"
                      placeholder={t("templates.settings.form.project.description.placeholder")}
                      value={defaultProjectDescription}
                      disabled={isSaving}
                      onChange={(e) => setDefaultProjectDescription(e.target.value)}
                    />
                  </div>
                </div>

                {/* 7 feature toggles */}
                <div className="flex flex-col gap-2 border-t border-subtle pt-4">
                  <h4 className="text-body-xs-semibold text-primary">
                    {t("templates.settings.form.project.features.label")}
                  </h4>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {FEATURE_SWITCHES.map((item) => (
                      <div
                        key={item.key}
                        className="flex items-center justify-between rounded-md border border-subtle px-3 py-2"
                      >
                        <span className="text-body-xs-medium text-primary">{t(item.labelKey)}</span>
                        <Switch
                          size="sm"
                          aria-label={t(item.labelKey)}
                          checked={Boolean(features[item.key])}
                          disabled={isSaving}
                          onCheckedChange={(checked) =>
                            setFeatures((prev) => ({
                              ...prev,
                              [item.key]: checked,
                            }))
                          }
                        />
                      </div>
                    ))}
                  </div>
                </div>

                {/* States config */}
                <div className="flex flex-col gap-2 border-t border-subtle pt-4">
                  <div className="flex items-center justify-between">
                    <h4 className="text-body-xs-semibold text-primary">
                      {t("templates.settings.form.project.states.label")} ({statesConfig.length}/30)
                    </h4>
                    <Button
                      type="button"
                      variant="secondary"
                      size="xs"
                      stretch="auto"
                      disabled={isSaving || statesConfig.length >= 30}
                      icon={<AddOutline className="size-3.5" />}
                      label={t("templates.settings.form.project.states.add")}
                      onClick={() =>
                        setStatesConfig((prev) => [
                          ...prev,
                          {
                            name: "",
                            group: "unstarted",
                            color: "#60646C",
                            default: false,
                            _rowId: createRowId("state"),
                          },
                        ])
                      }
                    />
                  </div>
                  <div className="flex flex-col gap-2">
                    {statesConfig.map((stateItem, idx) => (
                      <div
                        key={stateItem._rowId}
                        className="flex flex-wrap items-center gap-2 rounded-md border border-subtle p-2"
                      >
                        <input
                          type="color"
                          aria-label={`State ${idx + 1} color`}
                          className="h-8 w-8 shrink-0 cursor-pointer rounded border border-subtle bg-transparent"
                          value={stateItem.color || "#60646C"}
                          disabled={isSaving}
                          onChange={(e) =>
                            setStatesConfig((prev) =>
                              prev.map((s, i) => (i === idx ? { ...s, color: e.target.value } : s))
                            )
                          }
                        />
                        <div className="min-w-[140px] flex-1">
                          <Input
                            size="md"
                            placeholder={t("project_settings.states.state_name_placeholder")}
                            value={stateItem.name}
                            disabled={isSaving}
                            onChange={(e) =>
                              setStatesConfig((prev) =>
                                prev.map((s, i) => (i === idx ? { ...s, name: e.target.value } : s))
                              )
                            }
                          />
                        </div>
                        <select
                          className="h-8 rounded-md border border-subtle bg-surface-1 px-2 text-body-xs-regular text-primary"
                          value={stateItem.group}
                          disabled={isSaving}
                          onChange={(e) =>
                            setStatesConfig((prev) =>
                              prev.map((s, i) =>
                                i === idx ? { ...s, group: e.target.value as TProjectTemplateStateGroup } : s
                              )
                            )
                          }
                        >
                          {PROJECT_TEMPLATE_STATE_GROUPS.map((group) => (
                            <option key={group} value={group}>
                              {group}
                            </option>
                          ))}
                        </select>
                        {stateItem.default ? (
                          <Badge
                            size="xs"
                            variant="brand"
                            label={t("templates.settings.form.project.states.default_badge")}
                          />
                        ) : (
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            stretch="auto"
                            disabled={isSaving}
                            label={t("templates.settings.form.project.states.set_default")}
                            onClick={() =>
                              setStatesConfig((prev) => prev.map((s, i) => ({ ...s, default: i === idx })))
                            }
                          />
                        )}
                        <IconButton
                          type="button"
                          variant="ghost"
                          size="xs"
                          disabled={isSaving || statesConfig.length <= 1}
                          aria-label={t("common.delete")}
                          icon={<DeleteOutline className="size-3.5" />}
                          onClick={() =>
                            setStatesConfig((prev) => {
                              const next = prev.filter((_, i) => i !== idx);
                              if (next.length > 0 && !next.some((s) => s.default)) {
                                next[0] = { ...next[0], default: true };
                              }
                              return next;
                            })
                          }
                        />
                      </div>
                    ))}
                  </div>
                </div>

                {/* Labels config */}
                <div className="flex flex-col gap-2 border-t border-subtle pt-4">
                  <div className="flex items-center justify-between">
                    <h4 className="text-body-xs-semibold text-primary">
                      {t("templates.settings.form.project.labels.label")} ({labelsConfig.length}/50)
                    </h4>
                    <Button
                      type="button"
                      variant="secondary"
                      size="xs"
                      stretch="auto"
                      disabled={isSaving || labelsConfig.length >= 50}
                      icon={<AddOutline className="size-3.5" />}
                      label={t("templates.settings.form.project.labels.add")}
                      onClick={() =>
                        setLabelsConfig((prev) => [
                          ...prev,
                          { name: "", color: "#3B82F6", _rowId: createRowId("label") },
                        ])
                      }
                    />
                  </div>
                  {labelsConfig.length > 0 && (
                    <div className="flex flex-col gap-2">
                      {labelsConfig.map((labelItem, idx) => (
                        <div
                          key={labelItem._rowId}
                          className="flex items-center gap-2 rounded-md border border-subtle p-2"
                        >
                          <input
                            type="color"
                            aria-label={`Label ${idx + 1} color`}
                            className="h-8 w-8 shrink-0 cursor-pointer rounded border border-subtle bg-transparent"
                            value={labelItem.color || "#3B82F6"}
                            disabled={isSaving}
                            onChange={(e) =>
                              setLabelsConfig((prev) =>
                                prev.map((l, i) => (i === idx ? { ...l, color: e.target.value } : l))
                              )
                            }
                          />
                          <div className="flex-1">
                            <Input
                              size="md"
                              placeholder={t("project_settings.labels.label_title")}
                              value={labelItem.name}
                              disabled={isSaving}
                              onChange={(e) =>
                                setLabelsConfig((prev) =>
                                  prev.map((l, i) => (i === idx ? { ...l, name: e.target.value } : l))
                                )
                              }
                            />
                          </div>
                          <IconButton
                            type="button"
                            variant="ghost"
                            size="xs"
                            disabled={isSaving}
                            aria-label={t("common.delete")}
                            icon={<DeleteOutline className="size-3.5" />}
                            onClick={() => setLabelsConfig((prev) => prev.filter((_, i) => i !== idx))}
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Issue types toggle & list */}
                <div className="flex flex-col gap-2 border-t border-subtle pt-4">
                  <div className="flex items-center justify-between">
                    <span className="text-body-xs-semibold text-primary">
                      {t("templates.settings.form.project.issue_types.label")}
                    </span>
                    <div className="flex items-center gap-2">
                      {isIssueTypeEnabled && (
                        <Button
                          type="button"
                          variant="secondary"
                          size="xs"
                          stretch="auto"
                          disabled={isSaving || issueTypesConfig.length >= 20}
                          icon={<AddOutline className="size-3.5" />}
                          label={t("templates.settings.form.project.issue_types.add")}
                          onClick={() =>
                            setIssueTypesConfig((prev) => [
                              ...prev,
                              { name: "", is_default: prev.length === 0, level: 0, _rowId: createRowId("type") },
                            ])
                          }
                        />
                      )}
                      <Switch
                        size="sm"
                        aria-label={t("templates.settings.form.project.issue_types.label")}
                        checked={isIssueTypeEnabled}
                        disabled={isSaving}
                        onCheckedChange={(checked) => {
                          setIsIssueTypeEnabled(checked);
                          if (checked && issueTypesConfig.length === 0) {
                            setIssueTypesConfig(
                              toIssueTypeRows([
                                { name: "Task", is_default: true, level: 0 },
                                { name: "Epic", is_epic: true, is_default: false, level: 1 },
                              ])
                            );
                          }
                        }}
                      />
                    </div>
                  </div>
                  {isIssueTypeEnabled && issueTypesConfig.length > 0 && (
                    <div className="flex flex-col gap-2">
                      {issueTypesConfig.map((typeItem, idx) => (
                        <div
                          key={typeItem._rowId}
                          className="flex items-center gap-2 rounded-md border border-subtle p-2"
                        >
                          <div className="flex-1">
                            <Input
                              size="md"
                              value={typeItem.name}
                              disabled={isSaving}
                              onChange={(e) =>
                                setIssueTypesConfig((prev) =>
                                  prev.map((it, i) => (i === idx ? { ...it, name: e.target.value } : it))
                                )
                              }
                            />
                          </div>
                          <IconButton
                            type="button"
                            variant="ghost"
                            size="xs"
                            disabled={isSaving}
                            aria-label={t("common.delete")}
                            icon={<DeleteOutline className="size-3.5" />}
                            onClick={() => setIssueTypesConfig((prev) => prev.filter((_, i) => i !== idx))}
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Starter work items */}
                <div className="flex flex-col gap-2 border-t border-subtle pt-4">
                  <div className="flex items-center justify-between">
                    <h4 className="text-body-xs-semibold text-primary">
                      {t("templates.settings.form.project.starter_items.label")} ({starterItemsConfig.length}/50)
                    </h4>
                    <Button
                      type="button"
                      variant="secondary"
                      size="xs"
                      stretch="auto"
                      disabled={isSaving || starterItemsConfig.length >= 50}
                      icon={<AddOutline className="size-3.5" />}
                      label={t("templates.settings.form.project.starter_items.add")}
                      onClick={() =>
                        setStarterItemsConfig((prev) => [
                          ...prev,
                          {
                            name: "",
                            description: "",
                            priority: "none",
                            state_name: statesConfig.find((s) => s.default)?.name ?? statesConfig[0]?.name ?? "",
                            label_names: [],
                            _rowId: createRowId("starter"),
                          },
                        ])
                      }
                    />
                  </div>
                  {starterItemsConfig.length > 0 && (
                    <div className="flex flex-col gap-2">
                      {starterItemsConfig.map((starter, idx) => (
                        <div key={starter._rowId} className="flex flex-col gap-2 rounded-md border border-subtle p-2.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <div className="min-w-[180px] flex-1">
                              <Input
                                size="md"
                                placeholder={t("templates.settings.form.project.starter_items.title_placeholder")}
                                value={starter.name}
                                disabled={isSaving}
                                onChange={(e) =>
                                  setStarterItemsConfig((prev) =>
                                    prev.map((item, i) => (i === idx ? { ...item, name: e.target.value } : item))
                                  )
                                }
                              />
                            </div>
                            <select
                              className="h-8 rounded-md border border-subtle bg-surface-1 px-2 text-body-xs-regular text-primary"
                              value={starter.state_name ?? ""}
                              disabled={isSaving}
                              onChange={(e) =>
                                setStarterItemsConfig((prev) =>
                                  prev.map((item, i) => (i === idx ? { ...item, state_name: e.target.value } : item))
                                )
                              }
                            >
                              {statesConfig
                                .filter((s) => s.name.trim())
                                .map((s) => (
                                  <option key={s._rowId} value={s.name}>
                                    {s.name}
                                  </option>
                                ))}
                            </select>
                            <select
                              className="h-8 rounded-md border border-subtle bg-surface-1 px-2 text-body-xs-regular text-primary"
                              value={starter.priority}
                              disabled={isSaving}
                              onChange={(e) =>
                                setStarterItemsConfig((prev) =>
                                  prev.map((item, i) =>
                                    i === idx ? { ...item, priority: e.target.value as TIssuePriorities } : item
                                  )
                                )
                              }
                            >
                              {PROJECT_TEMPLATE_PRIORITIES.map((priority) => (
                                <option key={priority} value={priority}>
                                  {t(`project_settings.sla.priorities.${priority}`)}
                                </option>
                              ))}
                            </select>
                            <IconButton
                              type="button"
                              variant="ghost"
                              size="xs"
                              disabled={isSaving}
                              aria-label={t("common.delete")}
                              icon={<DeleteOutline className="size-3.5" />}
                              onClick={() => setStarterItemsConfig((prev) => prev.filter((_, i) => i !== idx))}
                            />
                          </div>
                          <Input
                            size="md"
                            placeholder={t("templates.settings.form.project.starter_items.description_placeholder")}
                            value={starter.description ?? ""}
                            disabled={isSaving}
                            onChange={(e) =>
                              setStarterItemsConfig((prev) =>
                                prev.map((item, i) => (i === idx ? { ...item, description: e.target.value } : item))
                              )
                            }
                          />
                          {labelsConfig.some((l) => l.name.trim()) && (
                            <div className="flex flex-wrap gap-1.5">
                              {labelsConfig
                                .filter((l) => l.name.trim())
                                .map((lbl) => {
                                  const selected = starter.label_names.includes(lbl.name);
                                  return (
                                    <button
                                      key={lbl._rowId}
                                      type="button"
                                      onClick={() =>
                                        setStarterItemsConfig((prev) =>
                                          prev.map((item, i) => {
                                            if (i !== idx) return item;
                                            const nextLabels = selected
                                              ? item.label_names.filter((n) => n !== lbl.name)
                                              : [...item.label_names, lbl.name];
                                            return { ...item, label_names: nextLabels };
                                          })
                                        )
                                      }
                                      className={`rounded border px-2 py-0.5 text-body-xs-regular ${
                                        selected
                                          ? "border-accent-strong bg-accent-subtle text-accent-primary"
                                          : "border-subtle text-tertiary"
                                      }`}
                                    >
                                      {lbl.name}
                                    </button>
                                  );
                                })}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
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
                loading={isSaving}
                disabled={isSaving}
                label={
                  template
                    ? t("templates.settings.form.project.button.update")
                    : t("templates.settings.form.project.button.create")
                }
              />
            </DialogActions>
          </DialogMain>
        </form>
      </DialogContent>
    </Dialog>
  );
}
