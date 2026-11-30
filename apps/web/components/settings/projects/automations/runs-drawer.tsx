/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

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
import { useTranslation } from "@plane/i18n";
import type { TAutomationRule } from "@/services/project/scenario-automation.service";
import { scenarioAutomationService } from "@/services/project/scenario-automation.service";
import { ACTION_LABELS } from "./rule-form";

const STATUS_LABELS: Readonly<Record<string, string | undefined>> = {
  pending: "common.pending",
  succeeded: "success",
  failed: "automations.project_rules.run_failed",
  skipped: "automations.project_rules.run_skipped",
};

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
  const {
    data: runs,
    error,
    mutate,
  } = useSWR([path, rule.id, "runs"], ([url, id]) => scenarioAutomationService.runs(url, id));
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
            <p className="text-body-sm-regular text-tertiary">{t("automations.project_rules.no_runs")}</p>
          ) : (
            <ul className="divide-y divide-subtle">
              {runs.map((run) => (
                <li key={run.id} className="flex flex-col gap-1 py-3 text-body-sm-regular">
                  <h3 className="font-medium break-words">{run.issue_name}</h3>
                  <div className="flex flex-wrap justify-between gap-1 text-tertiary">
                    <span>{Object.hasOwn(STATUS_LABELS, run.status) ? t(STATUS_LABELS[run.status]!) : run.status}</span>
                    <time dateTime={run.created_at}>{formatDate.format(new Date(run.created_at))}</time>
                  </div>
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
