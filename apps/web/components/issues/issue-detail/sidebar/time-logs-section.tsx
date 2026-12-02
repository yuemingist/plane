/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { FormEvent } from "react";
import { useState } from "react";
import { format } from "date-fns";
import { observer } from "mobx-react";
import useSWR, { useSWRConfig } from "swr";
import { Button } from "@makeplane/propel/components/button";
import { EUserPermissions, EUserPermissionsLevel } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import { formatTimeLogDuration } from "@/components/time-logs/project-time-logs.utils";
import { useMember } from "@/hooks/store/use-member";
import { useProject } from "@/hooks/store/use-project";
import { useUser, useUserPermissions } from "@/hooks/store/user";
import type { TIssueTimeLog } from "@/services/issue/issue-time-log.service";
import { issueTimeLogService, issueTimeLogsPath } from "@/services/issue/issue-time-log.service";
import { IssueDetailSidebarGroup } from "../sidebar-group";

type Props = { workspaceSlug: string; projectId: string; issueId: string; disabled: boolean };

export const TimeLogsSection = observer(function TimeLogsSection(props: Props) {
  const { getProjectById } = useProject();
  if (!getProjectById(props.projectId)?.is_time_tracking_enabled) return null;
  const path = issueTimeLogsPath(props.workspaceSlug, props.projectId, props.issueId);
  return <TimeLogs key={path} {...props} path={path} />;
});

const fieldClass = "w-full rounded-md border border-subtle bg-surface-1 px-2 py-1 text-primary";

const TimeLogs = observer(function TimeLogs({ path, workspaceSlug, projectId, disabled }: Props & { path: string }) {
  const { t, currentLocale } = useTranslation();
  const { mutate: globalMutate } = useSWRConfig();
  const { getUserDetails } = useMember();
  const { data: currentUser } = useUser();
  const { allowPermissions } = useUserPermissions();
  const isAdmin = allowPermissions([EUserPermissions.ADMIN], EUserPermissionsLevel.PROJECT, workspaceSlug, projectId);
  const { data, error, mutate } = useSWR(path, (url) => issueTimeLogService.load(url));

  // Add form state
  const [minutes, setMinutes] = useState("");
  const [date, setDate] = useState(() => format(new Date(), "yyyy-MM-dd"));
  const [description, setDescription] = useState("");

  // Edit form state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editMinutes, setEditMinutes] = useState("");
  const [editDate, setEditDate] = useState("");
  const [editDescription, setEditDescription] = useState("");

  const [busy, setBusy] = useState(false);
  const [mutationFailed, setMutationFailed] = useState(false);

  const duration_minutes = Number(minutes);
  const validDuration = Number.isSafeInteger(duration_minutes) && duration_minutes > 0;
  const editDurationMinutes = Number(editMinutes);
  const validEditDuration = Number.isSafeInteger(editDurationMinutes) && editDurationMinutes > 0;
  const dateFormatter = new Intl.DateTimeFormat(currentLocale, { dateStyle: "medium", timeZone: "UTC" });

  const duration = (total: number) => formatTimeLogDuration(total, currentLocale);

  const invalidateAggregatedTimeLogCaches = async () => {
    await globalMutate(
      (key) =>
        Array.isArray(key) &&
        (key[0] === "PROJECT_TIME_LOGS" ||
          key[0] === "PROJECT_TIME_LOG_SUMMARY" ||
          key[0] === "WORKSPACE_TIME_LOGS" ||
          key[0] === "WORKSPACE_TIME_LOG_SUMMARY")
    );
  };

  const updateLogs = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setMutationFailed(false);
    try {
      await action();
      await Promise.all([mutate(), invalidateAggregatedTimeLogCaches()]);
    } catch {
      setMutationFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const startEditing = (entry: TIssueTimeLog) => {
    setEditingId(entry.id);
    setEditMinutes(String(entry.duration_minutes));
    setEditDate(entry.date);
    setEditDescription(entry.description ?? "");
    setMutationFailed(false);
  };

  const cancelEditing = () => {
    setEditingId(null);
    setEditMinutes("");
    setEditDate("");
    setEditDescription("");
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (disabled || !validDuration || !date) return;
    void updateLogs(async () => {
      await issueTimeLogService.add(path, { duration_minutes, date, description: description.trim() });
      setMinutes("");
      setDescription("");
    });
  };

  const submitEdit = (event: FormEvent<HTMLFormElement>, entryId: string) => {
    event.preventDefault();
    if (disabled || !validEditDuration || !editDate) return;
    void updateLogs(async () => {
      await issueTimeLogService.update(path, entryId, {
        duration_minutes: editDurationMinutes,
        date: editDate,
        description: editDescription.trim(),
      });
      cancelEditing();
    });
  };

  return (
    <IssueDetailSidebarGroup label={t("issue.time_logs.title")}>
      <div className="flex flex-col gap-3 text-body-sm-regular">
        {error ? (
          <div role="alert" className="flex items-center justify-between gap-2">
            {t("common.something_went_wrong")}
            <Button
              type="button"
              stretch="auto"
              size="sm"
              variant="secondary"
              label={t("common.retry")}
              onClick={() => void mutate()}
            />
          </div>
        ) : !data ? (
          <p role="status" className="text-tertiary">
            {t("common.loading")}
          </p>
        ) : data.entries.length === 0 ? (
          <p className="text-tertiary">{t("issue.time_logs.empty")}</p>
        ) : (
          <ul className="divide-y divide-subtle">
            {data.entries.map((entry) => {
              const canManage = !disabled && (isAdmin || (!!currentUser && entry.created_by === currentUser.id));
              const isEditing = editingId === entry.id;

              if (isEditing) {
                return (
                  <li key={entry.id} className="py-2">
                    <form
                      className="flex flex-col gap-2 rounded-md border border-subtle bg-layer-1 p-2"
                      onSubmit={(e) => submitEdit(e, entry.id)}
                    >
                      <label className="flex flex-col gap-1">
                        {t("issue.time_logs.minutes")}
                        <input
                          className={fieldClass}
                          type="number"
                          min={1}
                          step={1}
                          required
                          value={editMinutes}
                          onChange={(event) => setEditMinutes(event.target.value)}
                          disabled={busy}
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        {t("date")}
                        <input
                          className={fieldClass}
                          type="date"
                          required
                          value={editDate}
                          onChange={(event) => setEditDate(event.target.value)}
                          disabled={busy}
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        {t("common.description")}
                        <textarea
                          className={fieldClass}
                          rows={2}
                          maxLength={255}
                          value={editDescription}
                          onChange={(event) => setEditDescription(event.target.value)}
                          disabled={busy}
                        />
                      </label>
                      <div className="flex justify-end gap-2">
                        <Button
                          type="button"
                          stretch="auto"
                          size="sm"
                          variant="ghost"
                          label={t("cancel")}
                          disabled={busy}
                          onClick={cancelEditing}
                        />
                        <Button
                          type="submit"
                          stretch="auto"
                          size="sm"
                          variant="primary"
                          label={t("save")}
                          disabled={busy || !validEditDuration || !editDate}
                        />
                      </div>
                    </form>
                  </li>
                );
              }

              return (
                <li key={entry.id} className="flex items-start justify-between gap-2 py-2">
                  <div className="min-w-0">
                    <p className="font-medium">{duration(entry.duration_minutes)}</p>
                    <time dateTime={entry.date} className="text-tertiary">
                      {dateFormatter.format(new Date(entry.date))}
                    </time>
                    <p className="break-words text-tertiary">
                      {getUserDetails(entry.created_by ?? "")?.display_name ?? t("unknown_user")}
                    </p>
                    {entry.description && <p className="break-words whitespace-pre-wrap">{entry.description}</p>}
                  </div>
                  {canManage && (
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        type="button"
                        stretch="auto"
                        size="sm"
                        variant="ghost"
                        label={t("edit")}
                        disabled={busy}
                        onClick={() => startEditing(entry)}
                      />
                      <Button
                        type="button"
                        stretch="auto"
                        size="sm"
                        variant="ghost"
                        label={t("common.delete")}
                        disabled={busy}
                        onClick={() => void updateLogs(() => issueTimeLogService.remove(path, entry.id))}
                      />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}

        {!disabled && (
          <form className="flex flex-col gap-2" onSubmit={submit}>
            <label className="flex flex-col gap-1">
              {t("issue.time_logs.minutes")}
              <input
                className={fieldClass}
                type="number"
                min={1}
                step={1}
                required
                value={minutes}
                onChange={(event) => setMinutes(event.target.value)}
                disabled={busy}
              />
            </label>
            <label className="flex flex-col gap-1">
              {t("date")}
              <input
                className={fieldClass}
                type="date"
                required
                value={date}
                onChange={(event) => setDate(event.target.value)}
                disabled={busy}
              />
            </label>
            <label className="flex flex-col gap-1">
              {t("common.description")}
              <textarea
                className={fieldClass}
                rows={2}
                maxLength={255}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                disabled={busy}
              />
            </label>
            <Button
              type="submit"
              stretch="auto"
              variant="primary"
              size="sm"
              label={t("issue.time_logs.log")}
              disabled={busy || !validDuration || !date}
            />
          </form>
        )}
        {mutationFailed && <p role="alert">{t("common.something_went_wrong")}</p>}
        {data && (
          <p className="flex justify-between gap-2 border-t border-subtle pt-2 font-medium">
            <span>{t("issue.time_logs.total")}</span>
            <span>{duration(data.summary.total_minutes)}</span>
          </p>
        )}
      </div>
    </IssueDetailSidebarGroup>
  );
});
