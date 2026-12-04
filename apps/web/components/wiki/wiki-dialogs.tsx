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
import type { TWikiCollectionVisibility } from "@plane/types";
import type { TWikiCollection, TWikiMovePagePayload, TWikiTreeNode } from "@/services/project/project-wiki.service";
import { projectWikiService } from "@/services/project/project-wiki.service";
import { getParentDisplayCandidates, getSubtreeIds } from "./project-wiki.utils";

const inputClass = "w-full rounded-md border border-subtle bg-surface-1 px-2.5 py-1.5 text-primary";

export function CollectionNameDialog({
  collection,
  onClose,
  onSubmit,
}: {
  collection?: TWikiCollection;
  onClose: () => void;
  onSubmit: (name: string, visibility: TWikiCollectionVisibility) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(collection?.name ?? "");
  const [visibility, setVisibility] = useState<TWikiCollectionVisibility>(collection?.visibility ?? "project");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const trimmed = name.trim();

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!trimmed || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await onSubmit(trimmed, visibility);
      onClose();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent size="xs">
        <form onSubmit={(event) => void submit(event)} className="flex min-h-0 flex-col">
          <DialogMain>
            <DialogHeader>
              <DialogHeading>
                <DialogTitle>
                  {t(collection ? "wiki_collections.edit_modal.title" : "wiki_collections.create_modal.title")}
                </DialogTitle>
              </DialogHeading>
            </DialogHeader>
            <DialogBody>
              <div className="flex flex-col gap-3">
                <label className="flex flex-col gap-1 text-body-sm-regular">
                  <span>{t("common.name")}</span>
                  <input
                    className={inputClass}
                    value={name}
                    maxLength={255}
                    placeholder={t(
                      collection
                        ? "wiki_collections.form.name_placeholder_edit"
                        : "wiki_collections.form.name_placeholder_create"
                    )}
                    required
                    disabled={busy}
                    onChange={(event) => setName(event.target.value)}
                  />
                </label>
                {!collection && (
                  <label className="flex flex-col gap-1 text-body-sm-regular">
                    <span>{t("wiki_acl.collection_visibility_label")}</span>
                    <select
                      className={inputClass}
                      value={visibility}
                      disabled={busy}
                      onChange={(event) => setVisibility(event.target.value as TWikiCollectionVisibility)}
                    >
                      <option value="project">{t("wiki_acl.visibility.project")}</option>
                      <option value="restricted">{t("wiki_acl.visibility.restricted")}</option>
                    </select>
                    <span className="text-caption-sm-regular text-tertiary">
                      {t(`wiki_acl.visibility.${visibility}_description`)}
                    </span>
                  </label>
                )}
              </div>
              {failed && (
                <p role="alert" className="mt-2 text-body-sm-regular text-danger-primary">
                  {t(collection ? "wiki_collections.toasts.rename_error" : "wiki_collections.toasts.create_error")}
                </p>
              )}
            </DialogBody>
          </DialogMain>
          <DialogActions>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              stretch="auto"
              label={t("common.cancel")}
              disabled={busy}
              onClick={onClose}
            />
            <Button
              type="submit"
              variant="primary"
              size="sm"
              stretch="auto"
              label={t(collection ? "common.save" : "wiki_collections.create_modal.submit")}
              disabled={!trimmed || busy}
              loading={busy}
            />
          </DialogActions>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function DeleteCollectionDialog({
  collection,
  onClose,
  onConfirm,
}: {
  collection: TWikiCollection;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);

  const confirmDelete = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onConfirm();
      onClose();
    } catch {
      // Keep dialog open; toast error is surfaced by caller.
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent size="xs">
        <DialogMain>
          <DialogHeader>
            <DialogHeading>
              <DialogTitle>{t("wiki_collections.delete_modal.title")}</DialogTitle>
            </DialogHeading>
          </DialogHeader>
          <DialogBody>
            <p className="text-body-sm-regular break-words text-secondary">{collection.name}</p>
          </DialogBody>
        </DialogMain>
        <DialogActions>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            stretch="auto"
            label={t("common.cancel")}
            disabled={busy}
            onClick={onClose}
          />
          <Button
            type="button"
            variant="danger"
            size="sm"
            stretch="auto"
            label={t("wiki_collections.delete_modal.submit")}
            disabled={busy}
            loading={busy}
            onClick={() => void confirmDelete()}
          />
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
}

export function CreateWikiPageDialog({
  parentNode,
  onClose,
  onSubmit,
}: {
  parentNode?: TWikiTreeNode;
  onClose: () => void;
  onSubmit: (name: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const trimmed = name.trim();

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!trimmed || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await onSubmit(trimmed);
      onClose();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent size="xs">
        <form onSubmit={(event) => void submit(event)} className="flex min-h-0 flex-col">
          <DialogMain>
            <DialogHeader>
              <DialogHeading>
                <DialogTitle>
                  {t(parentNode ? "wiki.project_tree.create_child_page" : "wiki.project_tree.create_root_page")}
                </DialogTitle>
              </DialogHeading>
            </DialogHeader>
            <DialogBody>
              {parentNode && (
                <p className="mb-2 text-body-xs-regular text-tertiary">
                  {t("wiki.project_tree.target_parent")}: {parentNode.name}
                </p>
              )}
              <label className="flex flex-col gap-1 text-body-sm-regular">
                <span>{t("wiki.project_tree.page_title")}</span>
                <input
                  className={inputClass}
                  value={name}
                  maxLength={255}
                  required
                  disabled={busy}
                  onChange={(event) => setName(event.target.value)}
                />
              </label>
              {failed && (
                <p role="alert" className="mt-2 text-body-sm-regular text-danger-primary">
                  {t("wiki_collections.toasts.create_page_error")}
                </p>
              )}
            </DialogBody>
          </DialogMain>
          <DialogActions>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              stretch="auto"
              label={t("common.cancel")}
              disabled={busy}
              onClick={onClose}
            />
            <Button
              type="submit"
              variant="primary"
              size="sm"
              stretch="auto"
              label={t("common.create")}
              disabled={!trimmed || busy}
              loading={busy}
            />
          </DialogActions>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function MoveWikiPageDialog({
  basePath,
  node,
  collections,
  activeCollectionId,
  activeTreeNodes,
  canCrossCollection,
  onClose,
  onSubmit,
}: {
  basePath: string;
  node: TWikiTreeNode;
  collections: TWikiCollection[];
  activeCollectionId?: string;
  activeTreeNodes: TWikiTreeNode[];
  canCrossCollection: boolean;
  onClose: () => void;
  onSubmit: (payload: TWikiMovePagePayload) => Promise<void>;
}) {
  const { t } = useTranslation();
  const initialCollectionId = node.collection_id ?? activeCollectionId ?? collections[0]?.id ?? "";
  const [targetCollectionId, setTargetCollectionId] = useState(initialCollectionId);
  const [targetParentId, setTargetParentId] = useState(
    node.collection_id === initialCollectionId ? (node.parent_id ?? "") : ""
  );
  const [candidateNodes, setCandidateNodes] = useState<TWikiTreeNode[]>(
    initialCollectionId === activeCollectionId ? activeTreeNodes : []
  );
  const [loadingCandidates, setLoadingCandidates] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const availableCollections =
    canCrossCollection || node.collection_id === null
      ? collections
      : collections.filter((item) => item.id === node.collection_id);

  useEffect(() => {
    if (!targetCollectionId) {
      setCandidateNodes([]);
      return;
    }
    if (targetCollectionId === activeCollectionId) {
      setCandidateNodes(activeTreeNodes);
      return;
    }
    let cancelled = false;
    const loadCandidates = async () => {
      setLoadingCandidates(true);
      try {
        const nodes = await projectWikiService.fetchTree(basePath, targetCollectionId);
        if (!cancelled) setCandidateNodes(nodes);
      } catch {
        if (!cancelled) setCandidateNodes([]);
      } finally {
        if (!cancelled) setLoadingCandidates(false);
      }
    };
    void loadCandidates();
    return () => {
      cancelled = true;
    };
  }, [basePath, targetCollectionId, activeCollectionId, activeTreeNodes]);

  const excludeIds = targetCollectionId === node.collection_id ? getSubtreeIds(candidateNodes, node.id) : undefined;
  const parentOptions = getParentDisplayCandidates(candidateNodes, excludeIds);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!targetCollectionId || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await onSubmit({
        from: {
          collection_id: node.collection_id,
          parent_id: node.parent_id,
        },
        collection_id: targetCollectionId,
        parent_id: targetParentId || null,
        before_id: null,
      });
      onClose();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent size="sm">
        <form onSubmit={(event) => void submit(event)} className="flex min-h-0 flex-col">
          <DialogMain>
            <DialogHeader>
              <DialogHeading>
                <DialogTitle>
                  {t(node.collection_id === null ? "wiki.project_tree.adopt_page" : "wiki.project_tree.move_page")}
                </DialogTitle>
              </DialogHeading>
            </DialogHeader>
            <DialogBody>
              <div className="flex flex-col gap-3 text-body-sm-regular">
                <p className="font-medium break-words text-primary">
                  {node.name || t("wiki_collections.list.untitled")}
                </p>
                <label className="flex flex-col gap-1">
                  <span>{t("wiki.project_tree.target_collection")}</span>
                  <select
                    className={inputClass}
                    value={targetCollectionId}
                    disabled={busy || availableCollections.length === 0}
                    onChange={(event) => {
                      setTargetCollectionId(event.target.value);
                      setTargetParentId("");
                    }}
                  >
                    {availableCollections.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span>{t("wiki.project_tree.target_parent")}</span>
                  <select
                    className={inputClass}
                    value={targetParentId}
                    disabled={busy || loadingCandidates}
                    onChange={(event) => setTargetParentId(event.target.value)}
                  >
                    <option value="">{t("wiki.project_tree.root_level")}</option>
                    {parentOptions.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
                {failed && (
                  <p role="alert" className="text-body-sm-regular text-danger-primary">
                    {t("wiki_collections.add_existing_page_modal.error_message")}
                  </p>
                )}
              </div>
            </DialogBody>
          </DialogMain>
          <DialogActions>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              stretch="auto"
              label={t("common.cancel")}
              disabled={busy}
              onClick={onClose}
            />
            <Button
              type="submit"
              variant="primary"
              size="sm"
              stretch="auto"
              label={t("wiki_collections.add_existing_page_modal.submit")}
              disabled={!targetCollectionId || busy}
              loading={busy}
            />
          </DialogActions>
        </form>
      </DialogContent>
    </Dialog>
  );
}
