/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useEffect, useRef, useState } from "react";
import { observer } from "mobx-react";
import { Button } from "@makeplane/propel/components/button";
import type { EditorRefApi } from "@plane/editor";
import { useTranslation } from "@plane/i18n";
import type { TCreatePageWorkItem, TCreatedPageWorkItem, TPageCommentSelection } from "@plane/types";
import { generateRandomUUID } from "@plane/utils";
import { ProjectSelect } from "@/components/dropdowns/project/project-select";
import { useUser } from "@/hooks/store/user";
import { PageSelectionNotReady, prepareCommittedPageSelection } from "@/services/wiki/committed-page-selection";
import { extractWikiApiError, workspaceWikiService } from "@/services/wiki/workspace-wiki.service";
import { PageLinkDialog } from "./link-dialog";

type Attempt = { key: string; payload: TCreatePageWorkItem };

export function selectionFailure(error: unknown) {
  if (error instanceof PageSelectionNotReady) return error.reason;
  const { code, status } = extractWikiApiError(error);
  if (status === 409 && code === "selection_scope_mismatch") return "scope" as const;
  if (status === 409 && ["anchor_stale", "stale_revision", "page_revision_conflict"].includes(code ?? ""))
    return "stale" as const;
  if (status === 401 || status === 403 || status === 404) return "denied" as const;
  return "failed" as const;
}

export const CreateWorkItemFromSelection = observer(function CreateWorkItemFromSelection({
  workspaceSlug,
  pageId,
  projectId,
  mayOfferCopy,
  selection,
  editorRef,
  close,
  onCreated,
}: {
  workspaceSlug: string;
  pageId: string;
  projectId?: string;
  mayOfferCopy: boolean;
  selection: TPageCommentSelection;
  editorRef: React.RefObject<EditorRefApi | null>;
  close: () => void;
  onCreated: (result: TCreatedPageWorkItem, anchor: TPageCommentSelection) => void;
}) {
  const { t } = useTranslation();
  const { projectsWithCreatePermissions } = useUser();
  const [targetProject, setTargetProject] = useState(
    projectId && projectsWithCreatePermissions?.[projectId] != null ? projectId : ""
  );
  const [title, setTitle] = useState("");
  const [copy, setCopy] = useState(false);
  const [blockedCopy, setBlockedCopy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [frozen, setFrozen] = useState(false);
  const [error, setError] = useState<ReturnType<typeof selectionFailure>>();
  const attempt = useRef<Attempt | null>(null);
  const pending = useRef<AbortController | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      pending.current?.abort();
      pending.current = null;
    };
  }, []);

  const canCopy = mayOfferCopy && !blockedCopy && targetProject === projectId;
  const copyText = canCopy && copy;
  const canSubmit =
    !busy &&
    error !== "stale" &&
    error !== "denied" &&
    Boolean(targetProject && projectsWithCreatePermissions?.[targetProject] != null && (copyText || title.trim()));

  const submit = async () => {
    if (!canSubmit || pending.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    pending.current = controller;
    setBusy(true);
    setError(undefined);
    try {
      if (!attempt.current) {
        const committed = await prepareCommittedPageSelection(
          selection,
          () => editorRef.current,
          (detailSignal) => workspaceWikiService.fetchPageDetail(workspaceSlug, pageId, detailSignal),
          signal
        );
        if (!mounted.current || signal.aborted) return;
        if (!committed.detail.capabilities.can_edit) {
          setError("denied");
          return;
        }
        attempt.current = {
          key: generateRandomUUID(),
          payload: {
            target_project_id: targetProject,
            selection: committed.selection,
            copy_selected_text: copyText,
            ...(title.trim() ? { title: title.trim() } : {}),
          },
        };
      }
      const { key, payload } = attempt.current;
      const result = await workspaceWikiService.createWorkItemFromSelection(
        workspaceSlug,
        pageId,
        payload,
        key,
        signal
      );
      if (mounted.current) onCreated(result, payload.selection);
    } catch (err) {
      if (!mounted.current) return;
      const failure = selectionFailure(err);
      setError(failure);
      if (failure === "scope") {
        // The API rejected the first attempt before creation. Changed payload requires a new key.
        attempt.current = null;
        setFrozen(false);
        setCopy(false);
        setBlockedCopy(true);
      } else {
        const { status } = extractWikiApiError(err);
        const uncertain = Boolean(attempt.current && (!status || status >= 500 || status === 429 || status === 409));
        if (!uncertain) attempt.current = null;
        setFrozen(uncertain);
      }
    } finally {
      if (pending.current === controller) pending.current = null;
      if (mounted.current) setBusy(false);
    }
  };

  return (
    <PageLinkDialog title={t("create_work_item")} busy={busy} close={close}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {error && (
          <p role="alert">
            {t(
              error === "scope"
                ? "wiki_links.scope_mismatch"
                : error === "stale"
                  ? "wiki_links.stale_selection"
                  : error === "pending"
                    ? "wiki_comments.selection_pending"
                    : "common.something_went_wrong"
            )}
          </p>
        )}
        <p className="text-body-xs-medium">{t("common.project")}</p>
        <ProjectSelect
          value={targetProject}
          onChange={(id) => {
            setTargetProject(id ?? "");
            setCopy(false);
          }}
          multiple={false}
          variant="pill-md"
          disabled={busy || frozen}
          filterOption={(id) => projectsWithCreatePermissions?.[id] != null}
        />
        <label className="block">
          <span className="text-body-xs-medium">{t("common.title")}</span>
          <input
            className="w-full rounded border border-subtle bg-layer-1 p-2"
            maxLength={255}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required={!copyText}
            disabled={busy || frozen}
          />
        </label>
        {canCopy && (
          <label className="flex items-center gap-2 text-body-xs-regular">
            <input
              type="checkbox"
              checked={copy}
              onChange={(e) => setCopy(e.target.checked)}
              disabled={busy || frozen}
            />
            {t("wiki_links.copy_selected_text")}
          </label>
        )}
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            stretch="auto"
            disabled={busy}
            onClick={close}
            label={t("common.cancel")}
          />
          <Button
            type="submit"
            variant="primary"
            size="sm"
            stretch="auto"
            disabled={!canSubmit}
            label={t(frozen ? "common.retry" : "create_work_item")}
          />
        </div>
      </form>
    </PageLinkDialog>
  );
});
