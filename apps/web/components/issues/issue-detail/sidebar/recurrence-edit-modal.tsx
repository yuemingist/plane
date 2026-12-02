/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { FormEvent } from "react";
import { useEffect, useState } from "react";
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
import { useTranslation } from "@plane/i18n";
import type { IIssueRecurrence, TIssueRecurrencePayload, TRecurrenceFrequency } from "@plane/types";
import { cn } from "@plane/utils";
import {
  buildInitialRecurrenceFormValues,
  buildRecurrencePayload,
  RECURRENCE_WEEKDAYS,
  type TRecurrenceFormValues,
} from "./recurrence-section.utils";

type Props = {
  isOpen: boolean;
  onClose: () => void;
  existingRule: IIssueRecurrence | null;
  isSubmitting: boolean;
  onSubmit: (payload: TIssueRecurrencePayload) => Promise<void>;
  templateLabel?: string;
};

const FREQUENCIES: TRecurrenceFrequency[] = ["daily", "weekly", "monthly"];

export function RecurrenceEditModal(props: Props) {
  const { isOpen, onClose, existingRule, isSubmitting, onSubmit, templateLabel } = props;
  const { t } = useTranslation();
  const [formValues, setFormValues] = useState<TRecurrenceFormValues>(() =>
    buildInitialRecurrenceFormValues(existingRule)
  );

  useEffect(() => {
    if (isOpen) {
      setFormValues(buildInitialRecurrenceFormValues(existingRule));
    }
  }, [isOpen, existingRule]);

  const toggleWeekday = (day: number) => {
    setFormValues((prev) => {
      const exists = prev.weekly_by_days.includes(day);
      const nextDays = exists ? prev.weekly_by_days.filter((d) => d !== day) : [...prev.weekly_by_days, day];
      return {
        ...prev,
        weekly_by_days: nextDays.length > 0 ? nextDays : [day],
      };
    });
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting) return;
    const payload = buildRecurrencePayload(formValues, existingRule?.paused ?? false);
    void onSubmit(payload);
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="sm">
        <form onSubmit={handleSubmit}>
          <DialogMain>
            <DialogHeader>
              <DialogHeading>
                <DialogTitle>{t("issue.recurrence.modal_title")}</DialogTitle>
                {templateLabel && <p className="text-body-xs-regular text-tertiary">{templateLabel}</p>}
              </DialogHeading>
            </DialogHeader>
            <DialogBody render={<div className="flex flex-col gap-4" />}>
              {/* 频率 */}
              <div className="flex flex-col gap-1.5">
                <span className="text-body-xs-medium text-secondary">{t("issue.recurrence.frequency_label")}</span>
                <div className="grid grid-cols-3 gap-2">
                  {FREQUENCIES.map((freq) => {
                    const selected = formValues.frequency === freq;
                    return (
                      <button
                        key={freq}
                        type="button"
                        onClick={() => setFormValues((prev) => ({ ...prev, frequency: freq }))}
                        className={cn(
                          "rounded-md border px-2 py-1.5 text-body-xs-medium transition-colors",
                          selected
                            ? "border-accent-strong bg-accent-primary/10 text-accent-primary"
                            : "border-subtle bg-layer-1 text-secondary hover:bg-layer-1-hover"
                        )}
                      >
                        {t(`issue.recurrence.frequency.${freq}`)}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 间隔 */}
              <label className="flex flex-col gap-1.5">
                <span className="text-body-xs-medium text-secondary">
                  {t("issue.recurrence.interval_label")}（{t(`issue.recurrence.units.${formValues.frequency}`)}）
                </span>
                <input
                  type="number"
                  min={1}
                  step={1}
                  value={formValues.interval}
                  onChange={(e) =>
                    setFormValues((prev) => ({
                      ...prev,
                      interval: Math.max(1, Number.parseInt(e.target.value || "1", 10) || 1),
                    }))
                  }
                  className="h-8 w-full rounded-md border border-subtle bg-surface-1 px-2.5 text-body-sm-regular text-primary outline-none focus:border-accent-strong"
                />
              </label>

              {/* 每周重复日 */}
              {formValues.frequency === "weekly" && (
                <div className="flex flex-col gap-1.5">
                  <span className="text-body-xs-medium text-secondary">{t("issue.recurrence.weekdays_label")}</span>
                  <div className="flex flex-wrap gap-1.5">
                    {RECURRENCE_WEEKDAYS.map((day) => {
                      const active = formValues.weekly_by_days.includes(day);
                      return (
                        <button
                          key={day}
                          type="button"
                          onClick={() => toggleWeekday(day)}
                          className={cn(
                            "rounded-md border px-2 py-1 text-caption-sm-medium transition-colors",
                            active
                              ? "border-accent-strong bg-accent-primary/10 text-accent-primary"
                              : "border-subtle bg-layer-1 text-secondary hover:bg-layer-1-hover"
                          )}
                        >
                          {t(`issue.recurrence.weekdays.${day}`)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* 每月几号 */}
              {formValues.frequency === "monthly" && (
                <label className="flex flex-col gap-1.5">
                  <span className="text-body-xs-medium text-secondary">{t("issue.recurrence.monthly_day_label")}</span>
                  <input
                    type="number"
                    min={1}
                    max={31}
                    step={1}
                    value={formValues.monthly_by_date ?? 1}
                    onChange={(e) =>
                      setFormValues((prev) => ({
                        ...prev,
                        monthly_by_date: Math.max(1, Math.min(31, Number.parseInt(e.target.value || "1", 10) || 1)),
                      }))
                    }
                    className="h-8 w-full rounded-md border border-subtle bg-surface-1 px-2.5 text-body-sm-regular text-primary outline-none focus:border-accent-strong"
                  />
                </label>
              )}

              {/* 结束日期（可选） */}
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-body-xs-medium text-secondary">{t("issue.recurrence.end_date_optional")}</span>
                  {formValues.end_date && (
                    <button
                      type="button"
                      onClick={() => setFormValues((prev) => ({ ...prev, end_date: "" }))}
                      className="text-caption-sm-medium text-tertiary hover:text-primary"
                    >
                      {t("issue.recurrence.clear_end_date")}
                    </button>
                  )}
                </div>
                <input
                  type="date"
                  aria-label={t("issue.recurrence.end_date_optional")}
                  value={formValues.end_date}
                  onChange={(e) => setFormValues((prev) => ({ ...prev, end_date: e.target.value }))}
                  className="h-8 w-full rounded-md border border-subtle bg-surface-1 px-2.5 text-body-sm-regular text-primary outline-none focus:border-accent-strong"
                />
              </div>
            </DialogBody>
          </DialogMain>
          <DialogActions>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              stretch="auto"
              onClick={onClose}
              label={t("common.cancel")}
            />
            <Button
              type="submit"
              variant="primary"
              size="sm"
              stretch="auto"
              loading={isSubmitting}
              label={t("common.save")}
            />
          </DialogActions>
        </form>
      </DialogContent>
    </Dialog>
  );
}
