/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { FormEvent } from "react";
import { useRef, useState } from "react";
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
import { ISSUE_PRIORITIES } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import type { TIssuePriorities } from "@plane/types";
import type {
  TAutomationAction,
  TAutomationRule,
  TAutomationRuleInput,
  TAutomationTrigger,
  TAutomationTriggerType,
} from "@/services/project/scenario-automation.service";

export type TAutomationOption = { id: string; name: string };
export type TAutomationOptions = {
  states: TAutomationOption[];
  types: TAutomationOption[];
  labels: TAutomationOption[];
  properties: (TAutomationOption & { options: TAutomationOption[] })[];
};

export const TRIGGER_TYPES: TAutomationTriggerType[] = [
  "state_changed",
  "issue_created",
  "assignee_changed",
  "comment_created",
];

export const TRIGGER_TYPE_LABELS: Record<TAutomationTriggerType, string> = {
  state_changed: "automations.project_rules.trigger_types.state_changed",
  issue_created: "automations.project_rules.trigger_types.issue_created",
  assignee_changed: "automations.project_rules.trigger_types.assignee_changed",
  comment_created: "automations.project_rules.trigger_types.comment_created",
};

const getInitialTriggerType = (trigger?: TAutomationTrigger): TAutomationTriggerType =>
  trigger?.type ?? "state_changed";

const getInitialTriggerStateId = (trigger?: TAutomationTrigger): string => {
  if (!trigger) return "";
  if (trigger.type === undefined || trigger.type === "state_changed") return trigger.state_id;
  return "";
};

const resolvePriority = (value: string): TIssuePriorities | null =>
  ISSUE_PRIORITIES.find((item) => item.key === value)?.key ?? null;

export const ACTION_LABELS: Record<TAutomationAction["type"], string> = {
  set_property: "automations.action.handler_name.change_property",
  add_label: "automations.project_rules.add_label",
  notify_assignees: "automations.project_rules.notify_assignees",
};

const ACTION_TYPES: TAutomationAction["type"][] = ["set_property", "add_label", "notify_assignees"];

const initialAction = (type: TAutomationAction["type"]): TAutomationAction => {
  switch (type) {
    case "set_property":
      return { type, property_id: "", option_id: "" };
    case "add_label":
      return { type, label_id: "" };
    case "notify_assignees":
      return { type };
  }
};

const fieldClass = "w-full rounded-md border border-subtle bg-surface-1 px-2 py-1.5 text-primary";

function SelectField({
  label,
  value,
  options,
  onChange,
  placeholder,
  required,
}: {
  label: string;
  value: string;
  options: TAutomationOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  required?: boolean;
}) {
  return (
    <label className="flex min-w-0 flex-col gap-1">
      {label}
      <select className={fieldClass} value={value} required={required} onChange={(e) => onChange(e.target.value)}>
        {placeholder && <option value="">{placeholder}</option>}
        {value && !options.some((option) => option.id === value) && (
          <option value={value} disabled>
            {value}
          </option>
        )}
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.name}
          </option>
        ))}
      </select>
    </label>
  );
}

type Props = {
  rule?: TAutomationRule;
  options: TAutomationOptions;
  onClose: () => void;
  onSave: (input: TAutomationRuleInput) => Promise<void>;
};

export function AutomationRuleForm({ rule, options, onClose, onSave }: Props) {
  const { t } = useTranslation();
  const [name, setName] = useState(rule?.name ?? "");
  const [triggerType, setTriggerType] = useState<TAutomationTriggerType>(() => getInitialTriggerType(rule?.trigger));
  const [stateId, setStateId] = useState(() => getInitialTriggerStateId(rule?.trigger));
  const [issueTypeId, setIssueTypeId] = useState(rule?.condition.issue_type_id ?? "");
  const [priority, setPriority] = useState<string>(rule?.condition.priority ?? "");
  const [rows, setRows] = useState(() =>
    (rule?.actions ?? [initialAction("notify_assignees")]).map((action, key) => ({ key, action }))
  );
  const nextKey = useRef(rows.length);
  const submitting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const placeholder = t("common.select");
  const anyPlaceholder = t("automations.project_rules.any_condition");
  const change = (key: number, action: TAutomationAction) =>
    setRows((previous) => previous.map((row) => (row.key === key ? { key, action } : row)));
  const triggerTypeOptions = TRIGGER_TYPES.map((type) => ({ id: type, name: t(TRIGGER_TYPE_LABELS[type]) }));
  const priorityOptions = ISSUE_PRIORITIES.map((item) => ({ id: item.key, name: t(item.key) }));
  const actionOptions = ACTION_TYPES.map((type) => ({ id: type, name: t(ACTION_LABELS[type]) }));
  const selectedPriority = resolvePriority(priority);
  const valid =
    !!name.trim() &&
    (triggerType !== "state_changed" || options.states.some((state) => state.id === stateId)) &&
    (!issueTypeId || options.types.some((type) => type.id === issueTypeId)) &&
    (!priority || selectedPriority !== null) &&
    rows.length > 0 &&
    rows.every(({ action }) => {
      switch (action.type) {
        case "set_property":
          return options.properties.some(
            (property) =>
              property.id === action.property_id && property.options.some((option) => option.id === action.option_id)
          );
        case "add_label":
          return options.labels.some((label) => label.id === action.label_id);
        case "notify_assignees":
          return true;
      }
    });

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!valid || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    setFailed(false);
    const trigger: TAutomationTrigger =
      triggerType === "state_changed" ? { type: "state_changed", state_id: stateId } : { type: triggerType };
    try {
      await onSave({
        name: name.trim(),
        enabled: rule?.enabled ?? true,
        trigger,
        condition: {
          issue_type_id: issueTypeId || null,
          priority: selectedPriority,
        },
        actions: rows.map(({ action }) => action),
      });
      onClose();
    } catch {
      setFailed(true);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent size="sm">
        <form onSubmit={(e) => void submit(e)} className="flex min-h-0 flex-col">
          <DialogMain>
            <DialogHeader>
              <DialogHeading>
                <DialogTitle>
                  {t(rule ? "automations.create_modal.heading.update" : "automations.settings.create_automation")}
                </DialogTitle>
              </DialogHeading>
            </DialogHeader>
            <DialogBody>
              <fieldset disabled={busy} className="flex flex-col gap-3 text-body-sm-regular">
                <label className="flex flex-col gap-1">
                  {t("common.name")}
                  <input className={fieldClass} value={name} required onChange={(e) => setName(e.target.value)} />
                </label>
                <SelectField
                  label={t("automations.project_rules.trigger_type")}
                  value={triggerType}
                  options={triggerTypeOptions}
                  onChange={(value) => {
                    const next = TRIGGER_TYPES.find((candidate) => candidate === value);
                    if (!next) return;
                    setTriggerType(next);
                    if (next !== "state_changed") setStateId("");
                  }}
                />
                {triggerType === "state_changed" && (
                  <SelectField
                    label={t("automations.project_rules.trigger_state")}
                    value={stateId}
                    options={options.states}
                    onChange={setStateId}
                    placeholder={placeholder}
                    required
                  />
                )}
                <div className="flex flex-col gap-2">
                  <h3 className="text-body-sm-semibold">{t("automations.project_rules.condition_section")}</h3>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {(options.types.length > 0 || issueTypeId) && (
                      <SelectField
                        label={t("work_item_types.label_lowercase")}
                        value={issueTypeId}
                        options={options.types}
                        onChange={setIssueTypeId}
                        placeholder={anyPlaceholder}
                      />
                    )}
                    <SelectField
                      label={t("priority")}
                      value={priority}
                      options={priorityOptions}
                      onChange={setPriority}
                      placeholder={anyPlaceholder}
                    />
                  </div>
                </div>
                <div className="flex flex-col gap-2">
                  <h3 className="text-body-sm-semibold">{t("automations.action.sidebar_header")}</h3>
                  {rows.map(({ key, action }) => (
                    <div key={key} className="flex flex-col gap-2 rounded-md border border-subtle p-3">
                      <SelectField
                        label={t("automations.action.label")}
                        value={action.type}
                        options={actionOptions}
                        onChange={(value) => {
                          const type = ACTION_TYPES.find((candidate) => candidate === value);
                          if (type) change(key, initialAction(type));
                        }}
                      />
                      {action.type === "set_property" && (
                        <div className="grid gap-2 sm:grid-cols-2">
                          <SelectField
                            label={t("common.property")}
                            value={action.property_id}
                            options={options.properties}
                            placeholder={placeholder}
                            required
                            onChange={(id) => change(key, { type: action.type, property_id: id, option_id: "" })}
                          />
                          <SelectField
                            label={t("automations.project_rules.option")}
                            value={action.option_id}
                            options={
                              options.properties.find((property) => property.id === action.property_id)?.options ?? []
                            }
                            placeholder={placeholder}
                            required
                            onChange={(id) => change(key, { ...action, option_id: id })}
                          />
                        </div>
                      )}
                      {action.type === "add_label" && (
                        <SelectField
                          label={t("common.labels")}
                          value={action.label_id}
                          options={options.labels}
                          placeholder={placeholder}
                          required
                          onChange={(id) => change(key, { type: action.type, label_id: id })}
                        />
                      )}
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        stretch="auto"
                        label={t("common.remove")}
                        disabled={rows.length <= 1}
                        onClick={() => setRows((previous) => previous.filter((row) => row.key !== key))}
                      />
                    </div>
                  ))}
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  stretch="auto"
                  label={t("automations.action.add_action")}
                  onClick={() => {
                    const key = nextKey.current++;
                    setRows((previous) => [...previous, { key, action: initialAction("notify_assignees") }]);
                  }}
                />
              </fieldset>
              {failed && (
                <p role="alert" className="mt-3 text-body-sm-regular">
                  {t("common.something_went_wrong")}
                </p>
              )}
            </DialogBody>
          </DialogMain>
          <DialogActions>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              stretch="auto"
              label={t("common.cancel")}
              disabled={busy}
              onClick={onClose}
            />
            <Button
              type="submit"
              variant="primary"
              size="sm"
              stretch="auto"
              label={t("common.save")}
              disabled={!valid || busy}
              loading={busy}
            />
          </DialogActions>
        </form>
      </DialogContent>
    </Dialog>
  );
}
