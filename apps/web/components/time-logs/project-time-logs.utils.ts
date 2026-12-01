/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { addDays, format, parseISO, subDays } from "date-fns";
import { orderBy } from "lodash-es";

export type TTimeLogDays = 7 | 30 | 90;
export type TTimeLogGrouping = "member" | "day";

export const UNKNOWN_TIME_LOG_MEMBER_ID = "__unknown__";

export type TProjectTimeLogEntry = {
  id: string;
  issueId: string;
  issueName: string;
  issueSequenceId: number;
  projectIdentifier: string;
  memberId: string | null;
  memberName: string;
  date: string;
  durationMinutes: number;
  description: string;
  createdAt: string;
};

export type TMemberTimeLogRow = {
  memberId: string;
  memberName: string;
  totalMinutes: number;
  entryCount: number;
};

export type TDayTimeLogPoint = {
  id: string;
  label: string;
  value: number;
};

export type TTimeLogMemberOption = {
  id: string;
  name: string;
};

export function getTimeLogDateRange(days: TTimeLogDays, today = new Date()): { dateFrom: string; dateTo: string } {
  return {
    dateFrom: format(subDays(today, days - 1), "yyyy-MM-dd"),
    dateTo: format(today, "yyyy-MM-dd"),
  };
}

export function getEffectiveMemberId(memberId: string | null | undefined): string {
  return memberId && memberId.trim() ? memberId : UNKNOWN_TIME_LOG_MEMBER_ID;
}

export function filterProjectTimeLogs(
  entries: TProjectTimeLogEntry[],
  { dateFrom, dateTo, memberId }: { dateFrom: string; dateTo: string; memberId?: string }
): TProjectTimeLogEntry[] {
  const filtered = entries.filter((entry) => {
    if (entry.date < dateFrom || entry.date > dateTo) return false;
    if (memberId && getEffectiveMemberId(entry.memberId) !== memberId) return false;
    return true;
  });

  return orderBy(filtered, ["date", "createdAt", "id"], ["desc", "desc", "desc"]);
}

export function getTimeLogMemberOptions(
  entries: TProjectTimeLogEntry[],
  knownMembers: TTimeLogMemberOption[] = []
): TTimeLogMemberOption[] {
  const byId = new Map<string, string>();
  for (const member of knownMembers) {
    if (member.id) byId.set(member.id, member.name);
  }
  for (const entry of entries) {
    const id = getEffectiveMemberId(entry.memberId);
    if (!byId.has(id)) byId.set(id, entry.memberName);
  }
  return orderBy(
    Array.from(byId, ([id, name]) => ({ id, name })),
    [(item) => item.name.toLocaleLowerCase()],
    ["asc"]
  );
}

export function aggregateTimeLogsByMember(entries: TProjectTimeLogEntry[]): TMemberTimeLogRow[] {
  const grouped = new Map<string, TMemberTimeLogRow>();
  for (const entry of entries) {
    const memberId = getEffectiveMemberId(entry.memberId);
    const existing = grouped.get(memberId);
    if (existing) {
      existing.totalMinutes += entry.durationMinutes;
      existing.entryCount += 1;
    } else {
      grouped.set(memberId, {
        memberId,
        memberName: entry.memberName,
        totalMinutes: entry.durationMinutes,
        entryCount: 1,
      });
    }
  }
  return orderBy(
    Array.from(grouped.values()),
    ["totalMinutes", "entryCount", (row) => row.memberName.toLocaleLowerCase()],
    ["desc", "desc", "asc"]
  );
}

export function aggregateTimeLogsByDay(
  entries: TProjectTimeLogEntry[],
  { dateFrom, days, formatDate }: { dateFrom: string; days: TTimeLogDays; formatDate: (date: string) => string }
): TDayTimeLogPoint[] {
  if (entries.length === 0) return [];
  const byDay = new Map<string, number>();
  for (const entry of entries) {
    byDay.set(entry.date, (byDay.get(entry.date) ?? 0) + entry.durationMinutes);
  }
  const start = parseISO(dateFrom);
  return Array.from({ length: days }, (_, offset) => {
    const date = format(addDays(start, offset), "yyyy-MM-dd");
    return {
      id: date,
      label: formatDate(date),
      value: byDay.get(date) ?? 0,
    };
  });
}

export function sumTimeLogMinutes(entries: TProjectTimeLogEntry[]): number {
  return entries.reduce((sum, entry) => sum + entry.durationMinutes, 0);
}

const escapeCsvCell = (raw: string | number): string => {
  const value = String(raw);
  return /[",\n\r]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
};

export type TTimeLogCsvHeaders = {
  date: string;
  workItem: string;
  member: string;
  durationMinutes: string;
  duration: string;
  notes: string;
  totalLabel: string;
};

export function buildTimeLogsCsv(
  entries: TProjectTimeLogEntry[],
  {
    headers,
    formatDuration,
  }: {
    headers: TTimeLogCsvHeaders;
    formatDuration: (minutes: number) => string;
  }
): string {
  const headerRow = [
    headers.date,
    headers.workItem,
    headers.member,
    headers.durationMinutes,
    headers.duration,
    headers.notes,
  ];
  const rows = entries.map((entry) => {
    const identifier = entry.projectIdentifier ? `${entry.projectIdentifier}-${entry.issueSequenceId} ` : "";
    return [
      entry.date,
      `${identifier}${entry.issueName}`.trim(),
      entry.memberName,
      entry.durationMinutes,
      formatDuration(entry.durationMinutes),
      entry.description,
    ];
  });
  const totalMinutes = sumTimeLogMinutes(entries);
  const totalRow = [headers.totalLabel, "", "", totalMinutes, formatDuration(totalMinutes), ""];
  const lines = [headerRow, ...rows, totalRow].map((row) => row.map(escapeCsvCell).join(","));
  return `\uFEFF${lines.join("\r\n")}`;
}
