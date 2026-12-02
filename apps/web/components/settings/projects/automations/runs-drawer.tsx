/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useState } from "react";
import useSWR from "swr";
import { Button } from "@makeplane/propel/components/button";
import {
  Drawer,
  DrawerBody,
  DrawerHeader,
  DrawerHeaderActions,
  DrawerHeaderContent,
  DrawerPanel,
  DrawerTitle,
} from "@makeplane/propel/components/drawer";
import { Switch } from "@makeplane/propel/components/switch";
import { useTranslation } from "@plane/i18n";
import type { TAutomationRule, TAutomationRunStatusFilter } from "@/services/project/scenario-automation.service";
import { scenarioAutomationService } from "@/services/project/scenario-automation.service";
import { ACTION_LABELS } from "./rule-form";
import { formatAutomationDuration, formatAutomationRunStatus } from "./utils";

export function AutomationRunsDrawer({
  path,
  rule,
  onClose,
}: {
  path: string;
  rule: TAutomationRule;
  onClose: () => void;
}) {
  const { t, currentLocale } = useTranslation();
  const [statusFilter, setStatusFilter] = useState<TAutomationRunStatusFilter>("all");
  const {
    data: runs,
    error,
    mutate,
  } = useSWR([path, rule.id, "runs", statusFilter] as const, ([url, id, , filter]) =>
    scenarioAutomationService.runs(url, id, filter)
  );
  const formatDate = new Intl.DateTimeFormat(currentLocale, { dateStyle: "medium", timeStyle: "short" });

  return (
    <Drawer
      open
      modal
      swipeDirection="right"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DrawerPanel variant="overlay" side="end" size="sm" backdrop>
        <DrawerHeader>
          <DrawerHeaderContent>
            <DrawerTitle>{t("automations.project_rules.run_history")}</DrawerTitle>
            <p className="text-body-sm-regular break-words text-tertiary">{rule.name}</p>
          </DrawerHeaderContent>
          <DrawerHeaderActions side="end">
            <Button variant="ghost" type="button" size="sm" stretch="auto" label={t("close")} onClick={onClose} />
          </DrawerHeaderActions>
        </DrawerHeader>
        <DrawerBody>
          <div className="mb-3 flex items-center justify-between gap-2 border-b border-subtle pb-3">
            <span className="text-body-xs-medium text-secondary">{t("automations.project_rules.only_failed")}</span>
            <Switch
              size="sm"
              aria-label={t("automations.project_rules.only_failed")}
              checked={statusFilter === "failed"}
              onCheckedChange={(checked) => setStatusFilter(checked ? "failed" : "all")}
            />
          </div>
          {error ? (
            <div className="flex flex-wrap items-center gap-2" role="alert">
              {t("common.something_went_wrong")}
              <Button
                variant="secondary"
                type="button"
                size="sm"
                stretch="auto"
                label={t("common.retry")}
                onClick={() => void mutate()}
              />
            </div>
          ) : !runs ? (
            <p role="status">{t("common.loading")}</p>
          ) : !runs.length ? (
            <p className="text-body-sm-regular text-tertiary">
              {statusFilter === "failed"
                ? t("automations.project_rules.no_failed_runs")
                : t("automations.project_rules.no_runs")}
            </p>
          ) : (
            <ul className="divide-y divide-subtle">
              {runs.map((run) => (
                <li key={run.id} className="flex flex-col gap-1 py-3 text-body-sm-regular">
                  <h3 className="font-medium break-words">{run.issue_name}</h3>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-tertiary">
                    <span>{formatAutomationRunStatus(run.status, t)}</span>
                    <div className="flex flex-wrap items-center gap-2 text-body-xs-regular">
                      <span>
                        {t("automations.project_rules.duration_label")}: {formatAutomationDuration(run.duration_ms)}
                      </span>
                      <time dateTime={run.created_at}>{formatDate.format(new Date(run.created_at))}</time>
                    </div>
                  </div>
                  {run.finished_at && (
                    <p className="text-body-xs-regular text-tertiary">
                      {t("automations.project_rules.finished_at_label")}:{" "}
                      <time dateTime={run.finished_at}>{formatDate.format(new Date(run.finished_at))}</time>
                    </p>
                  )}
                  {run.actions_applied.length > 0 && (
                    <p className="break-words text-secondary">
                      {run.actions_applied
                        .map((action) => {
                          const key = Object.entries(ACTION_LABELS).find(([type]) => type === action)?.[1];
                          return key ? t(key) : action;
                        })
                        .join(" · ")}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </DrawerBody>
      </DrawerPanel>
    </Drawer>
  );
}
