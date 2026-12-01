/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { observer } from "mobx-react";
import { useParams } from "next/navigation";
// plane imports
import type { EditorRefApi } from "@plane/editor";
import { useTranslation } from "@plane/i18n";
import { EFileAssetType } from "@plane/types";
import { cn, isCommentEmpty } from "@plane/utils";
// components
import { LiteTextEditor } from "@/components/editor/lite-text";
// store
import { StoreContext } from "@/lib/store-context";

export const RICH_TEXT_MAX_LENGTH = 10000;

export function normalizeRichTextInitialValue(value: unknown): string {
  if (typeof value !== "string") return "<p></p>";
  return isCommentEmpty(value) ? "<p></p>" : value;
}

export function normalizeRichTextCommitValue(html: string): string | null {
  return isCommentEmpty(html) ? null : html;
}

export function getRichTextCharacterCount(value: string): number {
  if (!value || isCommentEmpty(value)) return 0;
  const plainText = value.replace(/<[^>]*>/g, "").replace(/&(nbsp|amp|lt|gt|quot|#39);/g, " ");
  return plainText.length;
}

export type TRichTextPropertyControlProps = {
  propertyId: string;
  projectId: string;
  workspaceSlug?: string;
  value: unknown;
  disabled?: boolean;
  resetKey?: number;
  placeholder?: string;
  ariaLabel?: string;
  onChange: (value: unknown) => void;
};

/**
 * Compact rich-text editor control for `rich_text` custom properties.
 * Syncs external value changes / rollbacks via `setEditorValue(..., false)` without re-emitting updates,
 * commits normalized HTML on blur, and warns above the 10,000-character limit.
 */
export const RichTextPropertyControl = observer(function RichTextPropertyControl(props: TRichTextPropertyControlProps) {
  const {
    propertyId,
    projectId,
    workspaceSlug: workspaceSlugProp,
    value,
    disabled = false,
    resetKey = 0,
    placeholder,
    ariaLabel,
    onChange,
  } = props;

  const { t } = useTranslation();
  const params = useParams();
  const resolvedWorkspaceSlug = workspaceSlugProp ?? params?.workspaceSlug?.toString() ?? "";

  // Read StoreContext directly instead of throwing hooks so isolated unit renders remain safe.
  const storeContext = useContext(StoreContext);
  const workspaceId = resolvedWorkspaceSlug
    ? (storeContext?.workspaceRoot?.getWorkspaceBySlug(resolvedWorkspaceSlug)?.id ?? "")
    : "";
  const editorAssetStore = storeContext?.editorAssetStore;

  const editorRef = useRef<EditorRefApi | null>(null);
  const initialHtml = useMemo(() => normalizeRichTextInitialValue(value), [value]);
  const [draftHtml, setDraftHtml] = useState<string>(() => normalizeRichTextInitialValue(value));
  const draftHtmlRef = useRef<string>(draftHtml);
  const isDirtyRef = useRef(false);
  const syncedValueRef = useRef<unknown>(value);
  const syncedResetKeyRef = useRef<number>(resetKey);
  const [isEditorReady, setIsEditorReady] = useState(false);

  // Sync external backfills (async value load, template prefill, issue switch, or rollback resetKey).
  useEffect(() => {
    const valueChanged = !Object.is(value, syncedValueRef.current);
    const resetChanged = resetKey !== syncedResetKeyRef.current;
    if (!valueChanged && !resetChanged) return;

    syncedValueRef.current = value;
    syncedResetKeyRef.current = resetKey;
    const nextHtml = normalizeRichTextInitialValue(value);
    draftHtmlRef.current = nextHtml;
    isDirtyRef.current = false;
    setDraftHtml(nextHtml);
    editorRef.current?.setEditorValue(nextHtml, false);
  }, [value, resetKey]);

  // If the editor finishes initializing after an updated value already arrived, align its document.
  useEffect(() => {
    if (!isEditorReady || isDirtyRef.current) return;
    editorRef.current?.setEditorValue(draftHtmlRef.current, false);
  }, [isEditorReady]);

  const characterCount = useMemo(() => getRichTextCharacterCount(draftHtml), [draftHtml]);
  const isOverLimit = characterCount > RICH_TEXT_MAX_LENGTH;

  const handleEditorChange = useCallback((_json: object, nextHtml: string) => {
    draftHtmlRef.current = nextHtml;
    isDirtyRef.current = true;
    setDraftHtml(nextHtml);
  }, []);

  const commitDraft = useCallback(() => {
    if (disabled || !isDirtyRef.current) return;
    const currentHtml = draftHtmlRef.current;
    if (getRichTextCharacterCount(currentHtml) > RICH_TEXT_MAX_LENGTH) return;
    const nextNormalized = normalizeRichTextCommitValue(currentHtml);
    const committedNormalized = normalizeRichTextCommitValue(normalizeRichTextInitialValue(value));
    isDirtyRef.current = false;
    if (Object.is(nextNormalized, committedNormalized)) return;
    onChange(nextNormalized);
  }, [disabled, onChange, value]);

  const handleContainerBlur = useCallback(
    (event: React.FocusEvent<HTMLDivElement>) => {
      if (event.relatedTarget && event.currentTarget.contains(event.relatedTarget as Node)) return;
      commitDraft();
    },
    [commitDraft]
  );

  const uploadFile = useCallback(
    async (blockId: string, file: File): Promise<string> => {
      if (!editorAssetStore || !resolvedWorkspaceSlug) {
        throw new Error("Editor asset store unavailable");
      }
      const { asset_id } = await editorAssetStore.uploadEditorAsset({
        blockId,
        data: {
          entity_identifier: propertyId,
          entity_type: EFileAssetType.ISSUE_DESCRIPTION,
        },
        file,
        projectId: projectId || undefined,
        workspaceSlug: resolvedWorkspaceSlug,
      });
      return asset_id;
    },
    [editorAssetStore, projectId, propertyId, resolvedWorkspaceSlug]
  );

  const duplicateFile = useCallback(
    async (assetId: string): Promise<string> => {
      if (!editorAssetStore || !resolvedWorkspaceSlug) {
        throw new Error("Editor asset store unavailable");
      }
      const { asset_id } = await editorAssetStore.duplicateEditorAsset({
        assetId,
        entityType: EFileAssetType.ISSUE_DESCRIPTION,
        projectId: projectId || undefined,
        workspaceSlug: resolvedWorkspaceSlug,
      });
      return asset_id;
    },
    [editorAssetStore, projectId, resolvedWorkspaceSlug]
  );

  const editorId = `rich_text_property_${propertyId}_${projectId || "default"}`;

  return (
    <div
      data-testid={`rich-text-property-control-${propertyId}`}
      aria-label={ariaLabel}
      className="flex flex-col gap-1"
      onBlur={handleContainerBlur}
    >
      <LiteTextEditor
        ref={editorRef}
        id={editorId}
        workspaceSlug={resolvedWorkspaceSlug}
        workspaceId={workspaceId}
        projectId={projectId || undefined}
        initialValue={initialHtml}
        value={null}
        placeholder={placeholder ?? t("common.none")}
        disabledExtensions={["enter-key"]}
        handleEditorReady={setIsEditorReady}
        onChange={handleEditorChange}
        variant="full"
        showSubmitButton={false}
        showToolbarInitially={false}
        displayConfig={{ fontSize: "small-font" }}
        parentClassName={cn(
          "rounded-md border bg-layer-1 !p-2 transition-colors",
          isOverLimit
            ? "border-danger-primary ring-danger-primary ring-1"
            : "border-subtle focus-within:border-accent-strong"
        )}
        containerClassName="min-h-[72px] max-h-[180px] overflow-y-auto overscroll-contain"
        {...(!disabled
          ? {
              editable: true as const,
              uploadFile,
              duplicateFile,
            }
          : {
              editable: false as const,
            })}
      />
      <div className="text-caption-sm flex items-center justify-between gap-2 text-tertiary">
        <span
          data-testid="rich-text-char-count"
          className={cn(isOverLimit ? "font-medium text-danger-primary" : "text-tertiary")}
        >
          {characterCount} / {RICH_TEXT_MAX_LENGTH} · {t("common.character_limit_hint", { max: RICH_TEXT_MAX_LENGTH })}
        </span>
      </div>
      {isOverLimit && (
        <span role="alert" data-testid="rich-text-limit-error" className="text-caption-sm text-danger-primary">
          {t("common.errors.max_characters_exceeded", { max: RICH_TEXT_MAX_LENGTH })}
        </span>
      )}
    </div>
  );
});
