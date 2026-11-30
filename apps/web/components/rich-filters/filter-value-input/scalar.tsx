/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import type { KeyboardEvent } from "react";
import { useState } from "react";
import { useTranslation } from "@plane/i18n";
import type { SingleOrArray, TFilterValue } from "@plane/types";

type Props = {
  type: "text" | "number";
  value: SingleOrArray<TFilterValue>;
  disabled: boolean;
  onChange: (value: string | number | null) => void;
};

export function ScalarFilterValueInput({ type, value, disabled, onChange }: Props) {
  const { t } = useTranslation();
  const saved = typeof value === "string" || typeof value === "number" ? String(value) : "";
  const [edit, setEdit] = useState<{ source: string; value: string }>();
  const draft = edit?.source === saved ? edit.value : saved;

  const commit = (input: HTMLInputElement) => {
    if (disabled || input.validity.badInput || draft === saved) return;
    const text = draft.trim();
    if (!text) onChange(null);
    else if (type === "text") onChange(text);
    else if (Number.isFinite(input.valueAsNumber)) onChange(input.valueAsNumber);
    setEdit(undefined);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      commit(event.currentTarget);
    } else if (event.key === "Escape" && edit) {
      event.stopPropagation();
      setEdit(undefined);
    }
  };

  return (
    <input
      type={type}
      step={type === "number" ? "any" : undefined}
      value={draft}
      disabled={disabled}
      aria-label={t("rich_filters.filter_item.value")}
      placeholder={t("rich_filters.filter_item.value")}
      className="h-7 w-28 min-w-16 rounded-none border border-subtle bg-surface-1 px-2 text-body-xs-regular text-primary outline-none focus-visible:border-accent-strong disabled:opacity-60"
      onChange={(event) => setEdit({ source: saved, value: event.target.value })}
      onBlur={(event) => commit(event.currentTarget)}
      onKeyDown={handleKeyDown}
    />
  );
}
