/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { observer } from "mobx-react";
import useSWR from "swr";
import { Badge } from "@makeplane/propel/components/badge";
import { useTranslation } from "@plane/i18n";
import type { IIssueSLAResponse, ISLAClockState, TSLAStatus } from "@plane/types";
import {
  SLA_STATUS_BADGE_VARIANT,
  deriveOverallSLAStatus,
  formatSLATimestamp,
} from "@/components/settings/projects/sla/sla-utils";
import { issueSLAPath, slaService } from "@/services/sla.service";
import { IssueDetailSidebarGroup } from "../sidebar-group";

type Props = {
  workspaceSlug: string;
  projectId: string;
  issueId: string;
  slaStatus?: TSLAStatus | null;
};

type ClockEntry = {
  key: "first_response" | "resolution";
  label: string;
  clock: ISLAClockState;
};

export const IssueSLASection = observer(function IssueSLASection({
  workspaceSlug,
  projectId,
  issueId,
  slaStatus,
}: Props) {
  const { t, currentLocale } = useTranslation();
  const path = issueSLAPath(workspaceSlug, projectId, issueId);

  const { data } = useSWR<IIssueSLAResponse>(path, () => slaService.getIssueSLA(workspaceSlug, projectId, issueId));

  const sla = data?.sla ?? null;
  if (!sla) {
    return null;
  }

  const overallStatus = slaStatus ?? deriveOverallSLAStatus(sla);
  const clocks: ClockEntry[] = [
    { key: "first_response", label: t("issue_sla.first_response"), clock: sla.first_response },
    { key: "resolution", label: t("issue_sla.resolution"), clock: sla.resolution },
  ];

  return (
    <IssueDetailSidebarGroup label={t("issue_sla.title")}>
      <div className="flex flex-col gap-2.5 text-body-xs-regular">
        {overallStatus && (
          <div className="flex items-center justify-between gap-2">
            <span className="text-tertiary">{t("issue_sla.title")}</span>
            <Badge
              size="xs"
              variant={SLA_STATUS_BADGE_VARIANT[overallStatus]}
              label={t(`issue_sla.statuses.${overallStatus}`)}
            />
          </div>
        )}

        <div className="flex flex-col gap-2">
          {clocks.map(({ key, label, clock }) => {
            const dueFormatted = formatSLATimestamp(clock.due_at, currentLocale);
            const breachedFormatted = formatSLATimestamp(clock.breached_at, currentLocale);

            return (
              <div key={key} className="flex flex-col gap-1 rounded-md border border-subtle px-2.5 py-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-caption-md-medium text-primary">{label}</span>
                  <Badge
                    size="xs"
                    variant={SLA_STATUS_BADGE_VARIANT[clock.status]}
                    label={t(`issue_sla.statuses.${clock.status}`)}
                  />
                </div>
                {dueFormatted && (
                  <div className="flex items-center justify-between gap-2 text-caption-sm-regular text-tertiary">
                    <span>{t("issue_sla.due_at")}</span>
                    <span>{dueFormatted}</span>
                  </div>
                )}
                {breachedFormatted && (
                  <div className="flex items-center justify-between gap-2 text-caption-sm-regular text-danger-primary">
                    <span>{t("issue_sla.breached_at")}</span>
                    <span>{breachedFormatted}</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </IssueDetailSidebarGroup>
  );
});
