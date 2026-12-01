/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useMemo, useState } from "react";
import { observer } from "mobx-react";
import { Switch } from "@makeplane/propel/components/switch";
import { useTranslation } from "@plane/i18n";
import type { IIssueProperty } from "@plane/types";
// components
import { RichTextPropertyControl } from "@/components/issues/rich-text-property-control";
// hooks
import { useMember } from "@/hooks/store/use-member";

type TIssuePropertyControlProps = {
  property: IIssueProperty;
  value: unknown;
  projectId: string;
  workspaceSlug?: string;
  disabled?: boolean;
  /** 外部回滚版本号，递增时强制将草稿重置为已提交值 */
  resetKey?: number;
  /** 保存由调用方决定：侧栏失焦/变更即存；新建弹窗先暂存 */
  onChange: (value: unknown) => void;
};

const INVALID_DRAFT_VALUE = Symbol("INVALID_DRAFT_VALUE");

const formatTextDraft = (value: unknown): string =>
  typeof value === "string" || typeof value === "number" ? String(value) : "";

const normalizeTextValue = (raw: string): string | null => (raw.trim() === "" ? null : raw);

const formatDecimalDraft = (value: unknown): string => {
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string") return value;
  return "";
};

const normalizeDecimalValue = (raw: string): number | null | typeof INVALID_DRAFT_VALUE => {
  if (raw.trim() === "") return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : INVALID_DRAFT_VALUE;
};

function useBlurSaveDraft(params: {
  value: unknown;
  disabled: boolean;
  resetKey?: number;
  formatDraft: (value: unknown) => string;
  normalize: (raw: string) => unknown;
  onChange: (value: unknown) => void;
}) {
  const { value, disabled, resetKey = 0, formatDraft, normalize, onChange } = params;
  const [draft, setDraft] = useState(() => formatDraft(value));
  const [isDirty, setIsDirty] = useState(false);
  const [prevValue, setPrevValue] = useState(value);
  const [prevResetKey, setPrevResetKey] = useState(resetKey);

  if (!Object.is(value, prevValue) || resetKey !== prevResetKey) {
    setPrevValue(value);
    setPrevResetKey(resetKey);
    setDraft(formatDraft(value));
    setIsDirty(false);
  }

  const handleChange = (nextRaw: string) => {
    if (disabled) return;
    setIsDirty(true);
    setDraft(nextRaw);
  };

  const handleBlur = () => {
    if (disabled || !isDirty) return;
    const nextNormalized = normalize(draft);
    if (nextNormalized === INVALID_DRAFT_VALUE) return;
    const committedNormalized = normalize(formatDraft(value));
    setIsDirty(false);
    if (Object.is(nextNormalized, committedNormalized)) {
      setDraft(formatDraft(value));
      return;
    }
    onChange(nextNormalized);
  };

  return { draft, handleChange, handleBlur };
}

/** 文本类输入：本地编辑态，仅在禁用解除且实际改动后失焦时保存 */
function BlurSaveInput(props: {
  value: unknown;
  disabled: boolean;
  resetKey?: number;
  className: string;
  placeholder: string;
  ariaLabel: string;
  inputType?: string;
  formatDraft: (value: unknown) => string;
  normalize: (raw: string) => unknown;
  onChange: (value: unknown) => void;
}) {
  const {
    value,
    disabled,
    resetKey,
    className,
    placeholder,
    ariaLabel,
    inputType = "text",
    formatDraft,
    normalize,
    onChange,
  } = props;
  const { draft, handleChange, handleBlur } = useBlurSaveDraft({
    value,
    disabled,
    resetKey,
    formatDraft,
    normalize,
    onChange,
  });
  return (
    <input
      type={inputType}
      className={className}
      disabled={disabled}
      value={draft}
      onChange={(event) => handleChange(event.target.value)}
      onBlur={handleBlur}
      placeholder={placeholder}
      aria-label={ariaLabel}
    />
  );
}

/** 多行文本：本地编辑态，仅在禁用解除且实际改动后失焦时保存 */
function BlurSaveTextArea(props: {
  value: unknown;
  disabled: boolean;
  resetKey?: number;
  className: string;
  placeholder: string;
  ariaLabel: string;
  onChange: (value: unknown) => void;
}) {
  const { value, disabled, resetKey, className, placeholder, ariaLabel, onChange } = props;
  const { draft, handleChange, handleBlur } = useBlurSaveDraft({
    value,
    disabled,
    resetKey,
    formatDraft: formatTextDraft,
    normalize: normalizeTextValue,
    onChange,
  });
  return (
    <textarea
      className={className}
      rows={3}
      disabled={disabled}
      value={draft}
      onChange={(event) => handleChange(event.target.value)}
      onBlur={handleBlur}
      placeholder={placeholder}
      aria-label={ariaLabel}
    />
  );
}

/**
 * 8 类属性的值编辑控件（段 2 产品方案 §5）。
 */
export const IssuePropertyControl = observer(function IssuePropertyControl(props: TIssuePropertyControlProps) {
  const { property, value, projectId, workspaceSlug, disabled = false, resetKey = 0, onChange } = props;
  // hooks
  const { t } = useTranslation();
  const {
    project: { getProjectMemberIds, getProjectMemberDetails },
  } = useMember();
  // derived values
  const settings = property.settings ?? {};
  const memberIds = useMemo(
    () => (projectId ? (getProjectMemberIds(projectId, false) ?? []) : []),
    [projectId, getProjectMemberIds]
  );
  const optionList = settings.options ?? [];
  const isMulti = settings.is_multi === true;

  const controlClass =
    "w-full rounded-md border border-subtle bg-layer-1 px-2 py-1.5 text-body-sm-regular text-primary outline-none focus:border-accent-strong";

  switch (property.property_type) {
    case "text": {
      const displayFormat = settings.display_format ?? "single-line";
      if (displayFormat === "readonly") {
        return <span className="text-body-sm-regular text-primary">{typeof value === "string" ? value : "—"}</span>;
      }
      if (displayFormat === "multi-line") {
        return (
          <BlurSaveTextArea
            value={value}
            disabled={disabled}
            resetKey={resetKey}
            className={controlClass}
            placeholder={t("common.none")}
            ariaLabel={property.name}
            onChange={onChange}
          />
        );
      }
      return (
        <BlurSaveInput
          value={value}
          disabled={disabled}
          resetKey={resetKey}
          className={controlClass}
          placeholder={t("common.none")}
          ariaLabel={property.name}
          formatDraft={formatTextDraft}
          normalize={normalizeTextValue}
          onChange={onChange}
        />
      );
    }

    case "decimal":
      return (
        <BlurSaveInput
          value={value}
          disabled={disabled}
          resetKey={resetKey}
          className={controlClass}
          placeholder={t("work_item_types.settings.properties.attributes.number.default.placeholder")}
          ariaLabel={property.name}
          inputType="number"
          formatDraft={formatDecimalDraft}
          normalize={normalizeDecimalValue}
          onChange={onChange}
        />
      );

    case "option": {
      if (isMulti) {
        const selectedIds = Array.isArray(value) ? (value as string[]) : [];
        return (
          <div className="flex flex-col gap-1">
            {optionList.map((option) => (
              <label key={option.id} className="flex items-center gap-2 text-body-sm-regular text-primary">
                <input
                  type="checkbox"
                  disabled={disabled}
                  checked={selectedIds.includes(option.id)}
                  onChange={(event) =>
                    onChange(
                      event.target.checked
                        ? [...selectedIds, option.id]
                        : selectedIds.filter((optionId) => optionId !== option.id)
                    )
                  }
                />
                {option.name}
              </label>
            ))}
          </div>
        );
      }
      return (
        <select
          className={controlClass}
          disabled={disabled}
          aria-label={property.name}
          value={typeof value === "string" ? value : ""}
          onChange={(event) => onChange(event.target.value || null)}
        >
          <option value="">—</option>
          {optionList.map((option) => (
            <option key={option.id} value={option.id}>
              {option.name}
            </option>
          ))}
        </select>
      );
    }

    case "boolean":
      return (
        <Switch
          size="sm"
          checked={value === true}
          disabled={disabled}
          onCheckedChange={(checked) => onChange(checked)}
        />
      );

    case "date":
      return (
        <input
          type="date"
          className={controlClass}
          disabled={disabled}
          aria-label={property.name}
          value={typeof value === "string" ? value.slice(0, 10) : ""}
          onChange={(event) => onChange(event.target.value || null)}
        />
      );

    case "member": {
      if (isMulti) {
        const selectedIds = Array.isArray(value) ? (value as string[]) : [];
        return (
          <div className="flex flex-col gap-1">
            {memberIds.map((memberId: string) => (
              <label key={memberId} className="flex items-center gap-2 text-body-sm-regular text-primary">
                <input
                  type="checkbox"
                  disabled={disabled}
                  checked={selectedIds.includes(memberId)}
                  onChange={(event) =>
                    onChange(
                      event.target.checked
                        ? [...selectedIds, memberId]
                        : selectedIds.filter((selectedId) => selectedId !== memberId)
                    )
                  }
                />
                {getProjectMemberDetails(memberId, projectId)?.member.display_name ?? memberId}
              </label>
            ))}
          </div>
        );
      }
      return (
        <select
          className={controlClass}
          disabled={disabled}
          aria-label={property.name}
          value={typeof value === "string" ? value : ""}
          onChange={(event) => onChange(event.target.value || null)}
        >
          <option value="">—</option>
          {memberIds.map((memberId: string) => (
            <option key={memberId} value={memberId}>
              {getProjectMemberDetails(memberId, projectId)?.member.display_name ?? memberId}
            </option>
          ))}
        </select>
      );
    }

    case "rich_text":
      return (
        <RichTextPropertyControl
          propertyId={property.id}
          projectId={projectId}
          workspaceSlug={workspaceSlug}
          value={value}
          disabled={disabled}
          resetKey={resetKey}
          placeholder={t("common.none")}
          ariaLabel={property.name}
          onChange={onChange}
        />
      );

    case "url":
      return (
        <BlurSaveInput
          value={value}
          disabled={disabled}
          resetKey={resetKey}
          className={controlClass}
          placeholder="https://"
          ariaLabel={property.name}
          inputType="url"
          formatDraft={formatTextDraft}
          normalize={normalizeTextValue}
          onChange={onChange}
        />
      );

    default:
      return null;
  }
});
