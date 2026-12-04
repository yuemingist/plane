/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { observer } from "mobx-react";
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
import { setToast } from "@plane/blocks/toast";
import { useTranslation } from "@plane/i18n";
import type { TWikiExportFormat, TWikiExportJob } from "@plane/types";
import { ExportDownloadError } from "@/helpers/export-download.helper";
import { extractWikiApiError, workspaceWikiService } from "@/services/wiki/workspace-wiki.service";

const MAX_EXPORT_ROOTS = 20;
const EXPORT_POLL_INTERVAL_MS = 1000;
const EXPORT_MAX_POLLS = 120;

const EXPORT_FORMAT_OPTIONS: Array<{ value: TWikiExportFormat; labelKey: string }> = [
  { value: "markdown", labelKey: "wiki_export.formats.markdown" },
  { value: "html", labelKey: "wiki_export.formats.html" },
  { value: "pdf", labelKey: "wiki_export.formats.pdf" },
];

type Props = {
  isOpen: boolean;
  onClose: () => void;
  workspaceSlug: string;
  pageIds: string[];
  title?: string;
  defaultIncludeChildren?: boolean;
};

function generateIdempotencyKey(): string {
  if (typeof globalThis.crypto !== "undefined" && typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `wiki-exp-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function getFallbackFilename(title: string | undefined, format: TWikiExportFormat, isArchive: boolean): string {
  const base =
    (title || "wiki-export")
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, "-")
      .replace(/^-+|-+$/g, "") || "wiki-export";
  if (isArchive) return `${base}.zip`;
  if (format === "markdown") return `${base}.md`;
  if (format === "html") return `${base}.html`;
  return `${base}.pdf`;
}

export const WikiExportModal = observer(function WikiExportModal(props: Props) {
  const { isOpen, onClose, workspaceSlug, pageIds, title, defaultIncludeChildren = false } = props;
  const { t } = useTranslation();

  const [format, setFormat] = useState<TWikiExportFormat>("markdown");
  const [includeChildren, setIncludeChildren] = useState(defaultIncludeChildren);
  const [noAssets, setNoAssets] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [job, setJob] = useState<TWikiExportJob | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancelledRef = useRef(false);

  const uniquePageIds = useMemo(() => Array.from(new Set(pageIds.filter(Boolean))), [pageIds]);
  const exceedsLimit = uniquePageIds.length > MAX_EXPORT_ROOTS;

  useEffect(() => {
    setIncludeChildren(defaultIncludeChildren);
  }, [defaultIncludeChildren, isOpen]);

  useEffect(() => {
    cancelledRef.current = false;
    return () => {
      cancelledRef.current = true;
      clearTimeout(pollTimerRef.current);
    };
  }, [isOpen]);

  const handleClose = () => {
    cancelledRef.current = true;
    clearTimeout(pollTimerRef.current);
    setSubmitting(false);
    setJob(null);
    setErrorMessage(null);
    onClose();
  };

  const resolveErrorText = (error: unknown): string => {
    if (error instanceof ExportDownloadError) {
      if (error.status === 410) return t("wiki_export.errors.expired");
      if (error.status === 409) return t("wiki_export.errors.not_ready");
      if (error.status === 404 || error.status === 403) return t("wiki_export.errors.not_found");
      return error.message || t("common.something_went_wrong");
    }
    const parsed = extractWikiApiError(error);
    if (parsed.status === 410) return t("wiki_export.errors.expired");
    if (parsed.status === 409) return t("wiki_export.errors.conflict");
    if (parsed.status === 404 || parsed.status === 403) return t("wiki_export.errors.not_found");
    return parsed.message || t("common.something_went_wrong");
  };

  const pollExportJob = async (
    exportId: string,
    selectedFormat: TWikiExportFormat,
    expectZip: boolean,
    attempt = 0
  ) => {
    if (cancelledRef.current) return;
    try {
      const nextJob = await workspaceWikiService.getExportStatus(workspaceSlug, exportId);
      if (cancelledRef.current) return;
      setJob(nextJob);

      if (nextJob.status === "completed") {
        const filename = getFallbackFilename(title, selectedFormat, expectZip);
        try {
          await workspaceWikiService.downloadExport(workspaceSlug, nextJob.id, filename);
          setToast({
            type: "success",
            title: t("common.success"),
            message: t("wiki_export.success"),
          });
          setSubmitting(false);
          handleClose();
        } catch (downloadErr) {
          setErrorMessage(resolveErrorText(downloadErr));
          setSubmitting(false);
        }
        return;
      }

      if (nextJob.status === "expired") {
        setErrorMessage(t("wiki_export.errors.expired"));
        setSubmitting(false);
        return;
      }

      if (nextJob.status === "failed") {
        setErrorMessage(
          nextJob.failure_code
            ? t("wiki_export.errors.failed_with_code", { code: nextJob.failure_code })
            : t("wiki_export.errors.failed")
        );
        setSubmitting(false);
        return;
      }

      if (attempt >= EXPORT_MAX_POLLS) {
        setErrorMessage(t("wiki_export.errors.timeout"));
        setSubmitting(false);
        return;
      }

      pollTimerRef.current = setTimeout(() => {
        void pollExportJob(exportId, selectedFormat, expectZip, attempt + 1);
      }, EXPORT_POLL_INTERVAL_MS);
    } catch (error) {
      if (cancelledRef.current) return;
      setErrorMessage(resolveErrorText(error));
      setSubmitting(false);
    }
  };

  const handleStartExport = async () => {
    if (!workspaceSlug || uniquePageIds.length === 0 || exceedsLimit || submitting) return;
    cancelledRef.current = false;
    setSubmitting(true);
    setErrorMessage(null);
    setJob(null);

    const expectZip = uniquePageIds.length > 1 || includeChildren || (!noAssets && format !== "pdf");

    try {
      const created = await workspaceWikiService.createExport(
        workspaceSlug,
        {
          page_ids: uniquePageIds,
          include_children: includeChildren,
          format,
          no_assets: noAssets,
        },
        generateIdempotencyKey()
      );
      if (cancelledRef.current) return;
      setJob(created);

      if (created.status === "completed") {
        const filename = getFallbackFilename(title, format, expectZip);
        await workspaceWikiService.downloadExport(workspaceSlug, created.id, filename);
        setToast({
          type: "success",
          title: t("common.success"),
          message: t("wiki_export.success"),
        });
        setSubmitting(false);
        handleClose();
        return;
      }

      await pollExportJob(created.id, format, expectZip, 0);
    } catch (error) {
      if (cancelledRef.current) return;
      setErrorMessage(resolveErrorText(error));
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) handleClose();
      }}
    >
      <DialogContent size="sm">
        <DialogMain>
          <DialogHeader>
            <DialogHeading>
              <DialogTitle>
                {uniquePageIds.length > 1
                  ? t("wiki_export.batch_title", { count: uniquePageIds.length })
                  : t("wiki_export.single_title")}
              </DialogTitle>
            </DialogHeading>
          </DialogHeader>
          <DialogBody>
            <div className="space-y-4">
              {title && uniquePageIds.length === 1 && (
                <p className="truncate text-body-xs-medium text-secondary">{title}</p>
              )}

              <label className="flex flex-col gap-1.5 text-body-xs-medium text-primary">
                <span>{t("wiki_export.format_label")}</span>
                <select
                  aria-label={t("wiki_export.format_label")}
                  value={format}
                  disabled={submitting}
                  onChange={(event) => setFormat(event.target.value as TWikiExportFormat)}
                  className="rounded-md border border-subtle bg-surface-1 px-2.5 py-1.5 text-body-xs-regular text-primary"
                >
                  {EXPORT_FORMAT_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>
                      {t(option.labelKey)}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex items-start gap-2 text-body-xs-regular text-primary">
                <input
                  type="checkbox"
                  checked={includeChildren}
                  disabled={submitting}
                  onChange={(event) => setIncludeChildren(event.target.checked)}
                  className="mt-0.5 size-4 rounded border border-subtle"
                />
                <span>{t("wiki_export.include_children_label")}</span>
              </label>

              <label className="flex items-start gap-2 text-body-xs-regular text-primary">
                <input
                  type="checkbox"
                  checked={noAssets}
                  disabled={submitting}
                  onChange={(event) => setNoAssets(event.target.checked)}
                  className="mt-0.5 size-4 rounded border border-subtle"
                />
                <span>{t("wiki_export.no_assets_label")}</span>
              </label>

              {exceedsLimit && (
                <p role="alert" className="text-body-xs-regular text-danger-primary">
                  {t("wiki_export.errors.too_many_roots", { max: MAX_EXPORT_ROOTS })}
                </p>
              )}

              {job && submitting && (
                <p
                  role="status"
                  className="rounded-md border border-subtle bg-layer-1 px-3 py-2 text-body-xs-regular text-secondary"
                >
                  {t(`wiki_export.status.${job.status}`)}
                </p>
              )}

              {errorMessage && (
                <p
                  role="alert"
                  className="rounded-md border border-danger-subtle bg-danger-subtle/20 px-3 py-2 text-body-xs-regular text-danger-primary"
                >
                  {errorMessage}
                </p>
              )}
            </div>
          </DialogBody>
        </DialogMain>
        <DialogActions>
          <Button
            type="button"
            variant="secondary"
            size="md"
            stretch="auto"
            label={t("common.cancel")}
            onClick={handleClose}
          />
          <Button
            type="button"
            variant="primary"
            size="md"
            stretch="auto"
            loading={submitting}
            disabled={uniquePageIds.length === 0 || exceedsLimit}
            label={t(submitting ? "wiki_export.exporting" : "wiki_export.start_export")}
            onClick={() => void handleStartExport()}
          />
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
});
