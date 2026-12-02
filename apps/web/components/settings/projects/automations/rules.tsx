/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useRef, useState } from "react";
import useSWR from "swr";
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
import { Switch } from "@makeplane/propel/components/switch";
import { setToast } from "@plane/blocks/toast";
import { ISSUE_PRIORITIES } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import { useIssueProperty } from "@/hooks/store/use-issue-property";
import { useIssueType } from "@/hooks/store/use-issue-type";
import { useLabel } from "@/hooks/store/use-label";
import { useProjectState } from "@/hooks/store/use-project-state";
import { automationPath, scenarioAutomationService } from "@/services/project/scenario-automation.service";
import type {
  TAutomationAction,
  TAutomationRule,
  TAutomationRuleInput,
} from "@/services/project/scenario-automation.service";
import { ACTION_LABELS, AutomationRuleForm, TRIGGER_TYPE_LABELS } from "./rule-form";
import type { TAutomationOptions } from "./rule-form";
import { AutomationRunsDrawer } from "./runs-drawer";
import { formatAutomationDuration, formatAutomationRate, formatAutomationRunStatus } from "./utils";

type Panel = { type: "create" } | { type: "edit" | "delete" | "runs"; rule: TAutomationRule };
type Props = { workspaceSlug: string; projectId: string; isIssueTypeEnabled: boolean };

export function ProjectAutomationRules({ workspaceSlug, projectId, isIssueTypeEnabled }: Props) {
  const { t, currentLocale } = useTranslation();
  const formatDate = new Intl.DateTimeFormat(currentLocale, { dateStyle: "medium", timeStyle: "short" });
  const { fetchProjectStates } = useProjectState();
  const { fetchProjectLabels } = useLabel();
  const { fetchProjectWorkItemTypes } = useIssueType();
  const { fetchProjectProperties } = useIssueProperty();
  const path = automationPath(workspaceSlug, projectId);
  const { data: rules, error, mutate } = useSWR(path, (url) => scenarioAutomationService.list(url));
  const metadata = useSWR([path, "options", isIssueTypeEnabled], async (): Promise<TAutomationOptions> => {
    const [states, labels, types, properties] = await Promise.all([
      fetchProjectStates(workspaceSlug, projectId),
      fetchProjectLabels(workspaceSlug, projectId),
      isIssueTypeEnabled ? fetchProjectWorkItemTypes(workspaceSlug, projectId) : [],
      isIssueTypeEnabled ? fetchProjectProperties(workspaceSlug, projectId) : [],
    ]);
    return {
      states,
      labels,
      types: types.filter((type) => type.is_active),
      properties: properties
        .filter((property) => property.is_active && property.property_type === "option")
        .map((property) => ({ id: property.id, name: property.name, options: property.settings.options ?? [] })),
    };
  });
  const options = metadata.data;
  const [panel, setPanel] = useState<Panel>();
  const [pendingId, setPendingId] = useState<string>();
  const pending = useRef(false);
  const close = () => setPanel(undefined);

  const updateRule = async (rule: TAutomationRule, enabled: boolean) => {
    if (pending.current) return;
    pending.current = true;
    setPendingId(rule.id);
    try {
      await scenarioAutomationService.update(path, rule.id, { enabled });
      await mutate();
    } catch {
      setToast({ type: "error", title: t("error"), message: t("common.something_went_wrong") });
    } finally {
      pending.current = false;
      setPendingId(undefined);
    }
  };

  const save = async (input: TAutomationRuleInput, rule?: TAutomationRule) => {
    if (rule) await scenarioAutomationService.update(path, rule.id, input);
    else await scenarioAutomationService.create(path, input);
    await mutate();
  };

  const remove = async (rule: TAutomationRule) => {
    if (pending.current) return;
    pending.current = true;
    setPendingId(rule.id);
    try {
      await scenarioAutomationService.remove(path, rule.id);
      await mutate();
      close();
    } catch {
      setToast({ type: "error", title: t("error"), message: t("common.something_went_wrong") });
    } finally {
      pending.current = false;
      setPendingId(undefined);
    }
  };

  const summarizeTrigger = (rule: TAutomationRule) => {
    const triggerType = rule.trigger.type ?? "state_changed";
    if (triggerType === "state_changed") {
      const triggerStateId =
        rule.trigger.type === undefined || rule.trigger.type === "state_changed" ? rule.trigger.state_id : "";
      const state = options?.states.find((item) => item.id === triggerStateId);
      return `${t("automations.project_rules.trigger_state")}: ${state?.name ?? (options ? t("common.none") : "…")}`;
    }
    return `${t("automations.project_rules.trigger_type")}: ${t(TRIGGER_TYPE_LABELS[triggerType])}`;
  };

  const summarizeCondition = (rule: TAutomationRule) => {
    const parts: string[] = [];
    if (rule.condition.issue_type_id) {
      const issueType = options?.types.find((item) => item.id === rule.condition.issue_type_id);
      parts.push(`${t("work_item_types.label_lowercase")}: ${issueType?.name ?? (options ? t("common.none") : "…")}`);
    }
    if (rule.condition.priority) {
      const priorityItem = ISSUE_PRIORITIES.find((item) => item.key === rule.condition.priority);
      parts.push(`${t("priority")}: ${priorityItem ? t(priorityItem.key) : rule.condition.priority}`);
    }
    return parts.join(" · ");
  };

  const summarize = (action: TAutomationAction) => {
    const title = t(ACTION_LABELS[action.type]);
    if (action.type === "set_property") {
      const property = options?.properties.find((item) => item.id === action.property_id);
      const option = property?.options.find((item) => item.id === action.option_id);
      return property && option ? `${title}: ${property.name} → ${option.name}` : title;
    }
    if (action.type === "add_label") {
      const label = options?.labels.find((item) => item.id === action.label_id);
      return label ? `${title}: ${label.name}` : title;
    }
    return title;
  };

  return (
    <section className="flex flex-col gap-4" aria-label={t("automations.settings.title")}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-body-md-semibold text-primary">{t("automations.settings.title")}</h2>
        <Button
          type="button"
          variant="primary"
          size="sm"
          stretch="auto"
          disabled={!options}
          label={t("automations.settings.create_automation")}
          onClick={() => setPanel({ type: "create" })}
        />
      </div>
      {metadata.error && (
        <div role="alert" className="flex flex-wrap items-center gap-2">
          {t("common.something_went_wrong")}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            stretch="auto"
            label={t("common.retry")}
            onClick={() => void metadata.mutate()}
          />
        </div>
      )}
      {error ? (
        <div role="alert" className="flex flex-wrap items-center gap-2">
          {t("common.something_went_wrong")}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            stretch="auto"
            label={t("common.retry")}
            onClick={() => void mutate()}
          />
        </div>
      ) : !rules ? (
        <p role="status">{t("common.loading")}</p>
      ) : !rules.length ? (
        <p className="rounded-lg border border-subtle p-6 text-center text-body-sm-regular text-tertiary">
          {t("automations.empty_state.no_automations.title")}
        </p>
      ) : (
        <ul className="divide-y divide-subtle rounded-lg border border-subtle">
          {rules.map((rule) => {
            const conditionSummary = summarizeCondition(rule);
            return (
              <li key={rule.id} className="flex flex-col gap-3 p-4 text-body-sm-regular">
                <div className="flex min-w-0 items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h3 className="font-semibold break-words">{rule.name}</h3>
                    <p className="mt-1 break-words text-tertiary">{summarizeTrigger(rule)}</p>
                    {conditionSummary && <p className="break-words text-tertiary">{conditionSummary}</p>}
                    <p className="break-words text-secondary">{rule.actions.map(summarize).join(" · ")}</p>
                  </div>
                  <Switch
                    size="sm"
                    aria-label={`${t("common.enabled")}: ${rule.name}`}
                    checked={rule.enabled}
                    disabled={!!pendingId}
                    onCheckedChange={(enabled) => void updateRule(rule, enabled)}
                  />
                </div>
                {rule.stats && (
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-md bg-layer-1 px-3 py-2 text-body-xs-regular text-tertiary sm:grid-cols-3">
                    <div className="flex items-center gap-1">
                      <dt>{t("automations.table.executions")}:</dt>
                      <dd className="font-medium text-primary">{rule.stats.run_count}</dd>
                    </div>
                    <div className="flex items-center gap-1">
                      <dt>{t("automations.project_rules.stats_success")}:</dt>
                      <dd className="font-medium text-primary">
                        {rule.stats.success_count} ({formatAutomationRate(rule.stats.success_rate)})
                      </dd>
                    </div>
                    <div className="flex items-center gap-1">
                      <dt>{t("automations.project_rules.stats_failed")}:</dt>
                      <dd className="font-medium text-primary">
                        {rule.stats.failure_count} ({formatAutomationRate(rule.stats.failure_rate)})
                      </dd>
                    </div>
                    <div className="flex items-center gap-1">
                      <dt>{t("automations.table.average_duration")}:</dt>
                      <dd className="font-medium text-primary">
                        {formatAutomationDuration(rule.stats.avg_duration_ms)}
                      </dd>
                    </div>
                    <div className="flex items-center gap-1">
                      <dt>{t("automations.table.last_run_status")}:</dt>
                      <dd className="font-medium text-primary">
                        {rule.stats.last_run_status ? formatAutomationRunStatus(rule.stats.last_run_status, t) : "—"}
                      </dd>
                    </div>
                    <div className="flex items-center gap-1">
                      <dt>{t("automations.table.last_run_on")}:</dt>
                      <dd className="font-medium text-primary">
                        {rule.stats.last_run_at ? (
                          <time dateTime={rule.stats.last_run_at}>
                            {formatDate.format(new Date(rule.stats.last_run_at))}
                          </time>
                        ) : (
                          "—"
                        )}
                      </dd>
                    </div>
                  </dl>
                )}
                <div className="flex flex-wrap gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    stretch="auto"
                    label={t("common.edit")}
                    disabled={!options}
                    onClick={() => setPanel({ type: "edit", rule })}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    stretch="auto"
                    label={t("automations.project_rules.run_history")}
                    onClick={() => setPanel({ type: "runs", rule })}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    stretch="auto"
                    label={t("common.delete")}
                    onClick={() => setPanel({ type: "delete", rule })}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {options && panel && (panel.type === "create" || panel.type === "edit") && (
        <AutomationRuleForm
          options={options}
          rule={panel.type === "edit" ? panel.rule : undefined}
          onClose={close}
          onSave={(input) => save(input, panel.type === "edit" ? panel.rule : undefined)}
        />
      )}
      {panel?.type === "runs" && <AutomationRunsDrawer path={path} rule={panel.rule} onClose={close} />}
      {panel?.type === "delete" && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !pendingId) close();
          }}
        >
          <DialogContent size="xs">
            <DialogMain>
              <DialogHeader>
                <DialogHeading>
                  <DialogTitle>{t("automations.delete_modal.heading")}</DialogTitle>
                </DialogHeading>
              </DialogHeader>
              <DialogBody>
                <p className="text-body-sm-regular break-words">{panel.rule.name}</p>
              </DialogBody>
            </DialogMain>
            <DialogActions>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                stretch="auto"
                label={t("common.cancel")}
                disabled={!!pendingId}
                onClick={close}
              />
              <Button
                type="button"
                variant="danger"
                size="sm"
                stretch="auto"
                label={t("common.delete")}
                loading={pendingId === panel.rule.id}
                disabled={!!pendingId}
                onClick={() => void remove(panel.rule)}
              />
            </DialogActions>
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}
