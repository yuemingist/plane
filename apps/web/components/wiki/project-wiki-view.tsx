/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useMemo, useState } from "react";
import { observer } from "mobx-react";
import useSWR from "swr";
import { Badge } from "@makeplane/propel/components/badge";
import { Button } from "@makeplane/propel/components/button";
import { setToast } from "@plane/blocks/toast";
import { EUserPermissions, EUserPermissionsLevel } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import { useUserPermissions } from "@/hooks/store/user";
import { useAppRouter } from "@/hooks/use-app-router";
import type { TWikiCollection, TWikiMovePagePayload, TWikiTreeNode } from "@/services/project/project-wiki.service";
import {
  isCollectionNotEmptyError,
  isWikiTreeChangedError,
  projectWikiBasePath,
  projectWikiService,
} from "@/services/project/project-wiki.service";
import { AccessChangePendingTimeoutError } from "@/services/wiki/workspace-wiki.service";
import { CollectionMembersModal } from "./collection-members-modal";
import type { TWikiTreeBranch } from "./project-wiki.utils";
import { buildWikiTree, getSiblingBeforeIdAfterStep, swapOrderIds } from "./project-wiki.utils";
import { CollectionNameDialog, CreateWikiPageDialog, DeleteCollectionDialog, MoveWikiPageDialog } from "./wiki-dialogs";
import { WikiExportModal } from "./wiki-export-modal";

type Props = {
  workspaceSlug: string;
  projectId: string;
};

type WikiModalState =
  | { type: "create-collection" }
  | { type: "rename-collection"; collection: TWikiCollection }
  | { type: "delete-collection"; collection: TWikiCollection }
  | { type: "collection-members"; collection: TWikiCollection }
  | { type: "create-page"; parentNode?: TWikiTreeNode }
  | { type: "move-page"; node: TWikiTreeNode }
  | { type: "export-pages"; pageIds: string[]; title?: string; defaultIncludeChildren?: boolean };

function WikiTreeBranchRow({
  branch,
  siblings,
  index,
  depth,
  workspaceSlug,
  projectId,
  collapsedIds,
  selectedIds,
  canEditCollection,
  busy,
  onToggleCollapse,
  onToggleSelect,
  onOpenPage,
  onCreateChild,
  onMoveStep,
  onOpenMoveModal,
  onExportNode,
}: {
  branch: TWikiTreeBranch;
  siblings: TWikiTreeBranch[];
  index: number;
  depth: number;
  workspaceSlug: string;
  projectId: string;
  collapsedIds: Set<string>;
  selectedIds: Set<string>;
  canEditCollection: boolean;
  busy: boolean;
  onToggleCollapse: (id: string) => void;
  onToggleSelect: (id: string, checked: boolean) => void;
  onOpenPage: (href: string) => void;
  onCreateChild: (node: TWikiTreeNode) => void;
  onMoveStep: (node: TWikiTreeNode, siblings: TWikiTreeNode[], direction: "up" | "down") => void;
  onOpenMoveModal: (node: TWikiTreeNode) => void;
  onExportNode: (node: TWikiTreeBranch) => void;
}) {
  const { t } = useTranslation();
  const isCollapsed = collapsedIds.has(branch.id);
  const isSelected = selectedIds.has(branch.id);
  const hasChildren = branch.children.length > 0;
  const pageHref = `/${workspaceSlug}/projects/${projectId}/pages/${branch.id}`;
  const title = branch.name || t("wiki_collections.list.untitled");

  return (
    <li className="flex flex-col">
      <div
        className="flex flex-wrap items-center justify-between gap-2 rounded-md px-2 py-1.5 hover:bg-layer-1"
        style={{ paddingLeft: `${depth * 18 + 8}px` }}
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {hasChildren ? (
            <button
              type="button"
              aria-label={t(isCollapsed ? "wiki_collections.list.expand_page" : "wiki_collections.list.collapse_page")}
              className="grid size-5 shrink-0 place-items-center rounded text-tertiary hover:bg-layer-2 hover:text-primary"
              onClick={() => onToggleCollapse(branch.id)}
            >
              {isCollapsed ? "▸" : "▾"}
            </button>
          ) : (
            <span className="inline-block size-5 shrink-0" aria-hidden="true" />
          )}
          <input
            type="checkbox"
            aria-label={t("wiki_export.select_page", { name: title })}
            checked={isSelected}
            onChange={(event) => onToggleSelect(branch.id, event.target.checked)}
            className="size-3.5 shrink-0 rounded border border-subtle"
          />
          <a
            href={pageHref}
            className="truncate text-body-sm-medium text-primary hover:text-accent-primary hover:underline"
            onClick={(event) => {
              event.preventDefault();
              onOpenPage(pageHref);
            }}
          >
            {title}
          </a>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {canEditCollection && branch.capabilities.can_edit && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              stretch="auto"
              disabled={busy}
              label={t("wiki.project_tree.create_child_page")}
              onClick={() => onCreateChild(branch)}
            />
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            stretch="auto"
            disabled={busy}
            label={t(hasChildren ? "wiki_export.export_subtree" : "wiki_export.export_action")}
            onClick={() => onExportNode(branch)}
          />
          {branch.capabilities.can_move && (
            <>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                stretch="auto"
                disabled={busy || index === 0}
                label={t("wiki.project_tree.move_page_up")}
                onClick={() => onMoveStep(branch, siblings, "up")}
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                stretch="auto"
                disabled={busy || index === siblings.length - 1}
                label={t("wiki.project_tree.move_page_down")}
                onClick={() => onMoveStep(branch, siblings, "down")}
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                stretch="auto"
                disabled={busy}
                label={t("wiki.project_tree.move_page")}
                onClick={() => onOpenMoveModal(branch)}
              />
            </>
          )}
        </div>
      </div>
      {hasChildren && !isCollapsed && (
        <ul className="flex flex-col">
          {branch.children.map((child, childIndex) => (
            <WikiTreeBranchRow
              key={child.id}
              branch={child}
              siblings={branch.children}
              index={childIndex}
              depth={depth + 1}
              workspaceSlug={workspaceSlug}
              projectId={projectId}
              collapsedIds={collapsedIds}
              selectedIds={selectedIds}
              canEditCollection={canEditCollection}
              busy={busy}
              onToggleCollapse={onToggleCollapse}
              onToggleSelect={onToggleSelect}
              onOpenPage={onOpenPage}
              onCreateChild={onCreateChild}
              onMoveStep={onMoveStep}
              onOpenMoveModal={onOpenMoveModal}
              onExportNode={onExportNode}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

export const ProjectWikiView = observer(function ProjectWikiView({ workspaceSlug, projectId }: Props) {
  const { t } = useTranslation();
  const router = useAppRouter();
  const { allowPermissions } = useUserPermissions();
  const basePath = projectWikiBasePath(workspaceSlug, projectId);
  const isAdmin = allowPermissions([EUserPermissions.ADMIN], EUserPermissionsLevel.PROJECT, workspaceSlug, projectId);

  const [selectedCollectionId, setSelectedCollectionId] = useState<string>();
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());
  const [selectedPageIds, setSelectedPageIds] = useState<Set<string>>(() => new Set());
  const [modal, setModal] = useState<WikiModalState>();
  const [busy, setBusy] = useState(false);

  const {
    data: collections,
    error: collectionsError,
    mutate: mutateCollections,
  } = useSWR(["PROJECT_WIKI_COLLECTIONS", basePath], () => projectWikiService.listCollections(basePath));

  const activeCollection = useMemo(() => {
    if (!collections?.length) return undefined;
    return collections.find((item) => item.id === selectedCollectionId) ?? collections[0];
  }, [collections, selectedCollectionId]);

  const activeCollectionId = activeCollection?.id;
  const canManageCollections = (collections?.some((item) => item.capabilities.can_manage) ?? false) || isAdmin;

  const {
    data: treeNodes,
    error: treeError,
    mutate: mutateTree,
  } = useSWR(activeCollectionId ? ["PROJECT_WIKI_TREE", basePath, activeCollectionId] : null, () =>
    projectWikiService.fetchTree(basePath, activeCollectionId)
  );

  const { data: unfiledNodes, mutate: mutateUnfiled } = useSWR(
    canManageCollections ? ["PROJECT_WIKI_UNFILED", basePath] : null,
    () => projectWikiService.fetchTree(basePath, null)
  );

  const treeBranches = useMemo(() => buildWikiTree(treeNodes ?? []), [treeNodes]);

  const refreshAll = async () => {
    await Promise.all([mutateCollections(), activeCollectionId ? mutateTree() : Promise.resolve(), mutateUnfiled()]);
  };

  const handleTreeConflict = async () => {
    setToast({
      type: "error",
      title: t("error"),
      message: t("wiki.project_tree.tree_changed_conflict"),
    });
    await refreshAll();
  };

  const handleReorderCollection = async (index: number, direction: "up" | "down") => {
    if (!collections || busy) return;
    const nextIds = swapOrderIds(
      collections.map((item) => item.id),
      index,
      direction
    );
    const optimistic = nextIds
      .map((id, pos) => {
        const match = collections.find((item) => item.id === id);
        return match ? { ...match, position: pos } : undefined;
      })
      .filter((item): item is TWikiCollection => !!item);

    setBusy(true);
    try {
      await mutateCollections(optimistic, { revalidate: false });
      const updated = await projectWikiService.reorderCollections(basePath, nextIds);
      await mutateCollections(updated, { revalidate: false });
    } catch (error) {
      await mutateCollections(collections, { revalidate: false });
      if (isWikiTreeChangedError(error)) {
        await handleTreeConflict();
      } else {
        setToast({ type: "error", title: t("error"), message: t("common.something_went_wrong") });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteCollection = async (collection: TWikiCollection) => {
    try {
      await projectWikiService.deleteCollection(basePath, collection.id);
      setToast({ type: "success", title: t("success"), message: t("wiki.project_tree.collection_deleted") });
      await mutateCollections();
    } catch (error) {
      if (isCollectionNotEmptyError(error)) {
        setToast({ type: "error", title: t("error"), message: t("wiki.project_tree.delete_non_empty") });
      } else if (isWikiTreeChangedError(error)) {
        await handleTreeConflict();
      } else {
        setToast({ type: "error", title: t("error"), message: t("wiki_collections.toasts.delete_error") });
      }
      throw error;
    }
  };

  const handleMovePage = async (node: TWikiTreeNode, payload: TWikiMovePagePayload) => {
    setBusy(true);
    try {
      await projectWikiService.movePage(basePath, node.id, payload);
      setToast({ type: "success", title: t("success"), message: t("wiki.project_tree.page_moved") });
      await refreshAll();
    } catch (error) {
      if (error instanceof AccessChangePendingTimeoutError) {
        setToast({
          type: "error",
          title: t("error"),
          message: t("wiki_acl.pending_timeout"),
        });
      } else if (isWikiTreeChangedError(error)) {
        await handleTreeConflict();
      } else {
        setToast({
          type: "error",
          title: t("error"),
          message: t("wiki_collections.add_existing_page_modal.error_message"),
        });
      }
      throw error;
    } finally {
      setBusy(false);
    }
  };

  const handleMoveStep = async (node: TWikiTreeNode, siblings: TWikiTreeNode[], direction: "up" | "down") => {
    if (!node.collection_id || busy) return;
    const beforeId = getSiblingBeforeIdAfterStep(siblings, node.id, direction);
    if (beforeId === undefined) return;
    await handleMovePage(node, {
      from: {
        collection_id: node.collection_id,
        parent_id: node.parent_id,
      },
      collection_id: node.collection_id,
      parent_id: node.parent_id,
      before_id: beforeId,
    }).catch(() => undefined);
  };

  const toggleCollapse = (id: string) => {
    setCollapsedIds((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="mx-auto flex w-full max-w-screen-2xl flex-col gap-5 px-page-x py-6 text-primary">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-h4-semibold">{t("wiki.project_tree.title")}</h1>
        {canManageCollections && (
          <Button
            type="button"
            variant="primary"
            size="sm"
            stretch="auto"
            disabled={busy}
            label={t("wiki_collections.create_modal.submit")}
            onClick={() => setModal({ type: "create-collection" })}
          />
        )}
      </div>

      {collectionsError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-lg border border-subtle bg-surface-1 p-4"
        >
          <span>{t("common.something_went_wrong")}</span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            stretch="auto"
            label={t("common.retry")}
            onClick={() => void mutateCollections()}
          />
        </div>
      ) : !collections ? (
        <div className="grid gap-4 lg:grid-cols-[280px_1fr]" role="status" aria-label={t("common.loading")}>
          <div className="h-64 animate-pulse rounded-lg border border-subtle bg-layer-1" aria-hidden="true" />
          <div className="h-64 animate-pulse rounded-lg border border-subtle bg-layer-1" aria-hidden="true" />
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[300px_1fr]">
          <aside className="flex flex-col gap-4">
            <section className="flex flex-col gap-3 rounded-lg border border-subtle bg-surface-1 p-4">
              <h2 className="text-body-md-semibold">{t("wiki.project_tree.collections")}</h2>
              {collections.length === 0 ? (
                <div className="flex flex-col gap-2 rounded-md border border-dashed border-subtle p-4 text-center">
                  <p className="text-body-sm-medium text-primary">{t("wiki.project_tree.no_collections_title")}</p>
                  <p className="text-body-xs-regular text-tertiary">
                    {t("wiki.project_tree.no_collections_description")}
                  </p>
                </div>
              ) : (
                <ul className="flex flex-col gap-1.5">
                  {collections.map((collection, index) => {
                    const selected = collection.id === activeCollectionId;
                    return (
                      <li
                        key={collection.id}
                        className={`flex flex-col gap-1 rounded-md border px-2.5 py-2 transition-colors ${
                          selected ? "border-accent-strong bg-layer-1" : "border-transparent hover:bg-layer-1"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            aria-current={selected ? "true" : undefined}
                            className="min-w-0 flex-1 truncate text-left text-body-sm-medium text-primary"
                            onClick={() => setSelectedCollectionId(collection.id)}
                          >
                            {collection.name}
                          </button>
                          {collection.visibility === "restricted" && (
                            <Badge size="sm" variant="neutral" label={t("wiki_acl.visibility.restricted")} />
                          )}
                        </div>
                        {collection.capabilities.can_manage && (
                          <div className="flex flex-wrap items-center gap-1">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              stretch="auto"
                              disabled={busy || index === 0}
                              label={t("wiki.project_tree.move_collection_up")}
                              onClick={() => void handleReorderCollection(index, "up")}
                            />
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              stretch="auto"
                              disabled={busy || index === collections.length - 1}
                              label={t("wiki.project_tree.move_collection_down")}
                              onClick={() => void handleReorderCollection(index, "down")}
                            />
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              stretch="auto"
                              disabled={busy}
                              label={t("common.edit")}
                              onClick={() => setModal({ type: "rename-collection", collection })}
                            />
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              stretch="auto"
                              disabled={busy}
                              label={t("common.delete")}
                              onClick={() => setModal({ type: "delete-collection", collection })}
                            />
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            {canManageCollections && (
              <section className="flex flex-col gap-2 rounded-lg border border-subtle bg-surface-1 p-4">
                <div>
                  <h2 className="text-body-md-semibold">{t("wiki.project_tree.unfiled_section")}</h2>
                  <p className="text-body-xs-regular text-tertiary">{t("wiki.project_tree.unfiled_description")}</p>
                </div>
                {!unfiledNodes ? (
                  <p role="status" className="text-body-sm-regular text-tertiary">
                    {t("common.loading")}
                  </p>
                ) : unfiledNodes.length === 0 ? (
                  <p className="text-body-sm-regular text-tertiary">{t("wiki.project_tree.no_unfiled_pages")}</p>
                ) : (
                  <ul className="divide-y divide-subtle">
                    {unfiledNodes.map((node) => {
                      const pageHref = `/${workspaceSlug}/projects/${projectId}/pages/${node.id}`;
                      return (
                        <li key={node.id} className="flex items-center justify-between gap-2 py-2">
                          <a
                            href={pageHref}
                            className="min-w-0 flex-1 truncate text-body-sm-medium text-primary hover:text-accent-primary hover:underline"
                            onClick={(event) => {
                              event.preventDefault();
                              router.push(pageHref);
                            }}
                          >
                            {node.name || t("wiki_collections.list.untitled")}
                          </a>
                          {node.capabilities.can_move && collections.length > 0 && (
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              stretch="auto"
                              disabled={busy}
                              label={t("wiki.project_tree.adopt_page")}
                              onClick={() => setModal({ type: "move-page", node })}
                            />
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            )}
          </aside>

          <section className="flex min-w-0 flex-col gap-3 rounded-lg border border-subtle bg-surface-1 p-4">
            {!activeCollection ? (
              <div className="flex flex-col items-center justify-center gap-2 py-16 text-center">
                <p className="text-body-md-semibold text-primary">{t("wiki.project_tree.no_collections_title")}</p>
                <p className="text-body-sm-regular text-tertiary">
                  {t("wiki.project_tree.no_collections_description")}
                </p>
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-subtle pb-3">
                  <div className="flex min-w-0 items-center gap-2">
                    <h2 className="text-body-md-semibold break-words">{activeCollection.name}</h2>
                    {activeCollection.visibility === "restricted" && (
                      <Badge size="sm" variant="neutral" label={t("wiki_acl.visibility.restricted")} />
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {selectedPageIds.size > 0 && (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        stretch="auto"
                        disabled={busy}
                        label={t("wiki_export.export_selected", { count: selectedPageIds.size })}
                        onClick={() =>
                          setModal({
                            type: "export-pages",
                            pageIds: Array.from(selectedPageIds),
                            defaultIncludeChildren: false,
                          })
                        }
                      />
                    )}
                    {activeCollection.visibility === "restricted" && activeCollection.capabilities.can_manage && (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        stretch="auto"
                        disabled={busy}
                        label={t("wiki_acl.manage_members")}
                        onClick={() => setModal({ type: "collection-members", collection: activeCollection })}
                      />
                    )}
                    {activeCollection.capabilities.can_edit && (
                      <Button
                        type="button"
                        variant="primary"
                        size="sm"
                        stretch="auto"
                        disabled={busy}
                        label={t("wiki.project_tree.create_root_page")}
                        onClick={() => setModal({ type: "create-page" })}
                      />
                    )}
                  </div>
                </div>

                {treeError ? (
                  <div role="alert" className="flex flex-wrap items-center gap-3">
                    <span>{t("common.something_went_wrong")}</span>
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      stretch="auto"
                      label={t("common.retry")}
                      onClick={() => void mutateTree()}
                    />
                  </div>
                ) : !treeNodes ? (
                  <div className="flex flex-col gap-2 py-4" role="status" aria-label={t("common.loading")}>
                    <div className="h-9 animate-pulse rounded bg-layer-1" aria-hidden="true" />
                    <div className="h-9 animate-pulse rounded bg-layer-1" aria-hidden="true" />
                  </div>
                ) : treeBranches.length === 0 ? (
                  <div className="flex flex-col items-center justify-center gap-1 py-12 text-center">
                    <p className="text-body-md-semibold text-primary">{t("wiki_collections.list.no_pages_title")}</p>
                    <p className="text-body-sm-regular text-tertiary">
                      {t("wiki_collections.list.no_pages_description")}
                    </p>
                  </div>
                ) : (
                  <ul className="flex flex-col gap-0.5">
                    {treeBranches.map((branch, index) => (
                      <WikiTreeBranchRow
                        key={branch.id}
                        branch={branch}
                        siblings={treeBranches}
                        index={index}
                        depth={0}
                        workspaceSlug={workspaceSlug}
                        projectId={projectId}
                        collapsedIds={collapsedIds}
                        selectedIds={selectedPageIds}
                        canEditCollection={activeCollection.capabilities.can_edit}
                        busy={busy}
                        onToggleCollapse={toggleCollapse}
                        onToggleSelect={(nodeId, checked) => {
                          setSelectedPageIds((prev) => {
                            const next = new Set(prev);
                            if (checked) next.add(nodeId);
                            else next.delete(nodeId);
                            return next;
                          });
                        }}
                        onOpenPage={(href) => router.push(href)}
                        onCreateChild={(node) => setModal({ type: "create-page", parentNode: node })}
                        onMoveStep={(node, siblings, direction) => void handleMoveStep(node, siblings, direction)}
                        onOpenMoveModal={(node) => setModal({ type: "move-page", node })}
                        onExportNode={(node) =>
                          setModal({
                            type: "export-pages",
                            pageIds: [node.id],
                            title: node.name || undefined,
                            defaultIncludeChildren: node.children.length > 0,
                          })
                        }
                      />
                    ))}
                  </ul>
                )}
              </>
            )}
          </section>
        </div>
      )}

      {modal?.type === "create-collection" && (
        <CollectionNameDialog
          onClose={() => setModal(undefined)}
          onSubmit={async (name, visibility) => {
            const created = await projectWikiService.createCollection(basePath, name, visibility);
            setSelectedCollectionId(created.id);
            setToast({ type: "success", title: t("success"), message: t("wiki_collections.toasts.created") });
            await mutateCollections();
          }}
        />
      )}

      {modal?.type === "collection-members" && (
        <CollectionMembersModal
          workspaceSlug={workspaceSlug}
          projectId={projectId}
          basePath={basePath}
          collection={modal.collection}
          onClose={() => setModal(undefined)}
          onUpdated={refreshAll}
        />
      )}

      {modal?.type === "rename-collection" && (
        <CollectionNameDialog
          collection={modal.collection}
          onClose={() => setModal(undefined)}
          onSubmit={async (name) => {
            await projectWikiService.renameCollection(basePath, modal.collection.id, name);
            setToast({ type: "success", title: t("success"), message: t("wiki_collections.toasts.renamed") });
            await mutateCollections();
          }}
        />
      )}

      {modal?.type === "delete-collection" && (
        <DeleteCollectionDialog
          collection={modal.collection}
          onClose={() => setModal(undefined)}
          onConfirm={() => handleDeleteCollection(modal.collection)}
        />
      )}

      {modal?.type === "create-page" && activeCollection && (
        <CreateWikiPageDialog
          parentNode={modal.parentNode}
          onClose={() => setModal(undefined)}
          onSubmit={async (name) => {
            try {
              await projectWikiService.createPage(basePath, {
                name,
                collection_id: activeCollection.id,
                parent_id: modal.parentNode?.id ?? null,
              });
              await mutateTree();
            } catch (error) {
              if (isWikiTreeChangedError(error)) await handleTreeConflict();
              throw error;
            }
          }}
        />
      )}

      {modal?.type === "move-page" && collections && (
        <MoveWikiPageDialog
          basePath={basePath}
          node={modal.node}
          collections={collections}
          activeCollectionId={activeCollectionId}
          activeTreeNodes={treeNodes ?? []}
          canCrossCollection={canManageCollections}
          onClose={() => setModal(undefined)}
          onSubmit={(payload) => handleMovePage(modal.node, payload)}
        />
      )}

      {modal?.type === "export-pages" && (
        <WikiExportModal
          isOpen
          onClose={() => setModal(undefined)}
          workspaceSlug={workspaceSlug}
          pageIds={modal.pageIds}
          title={modal.title}
          defaultIncludeChildren={modal.defaultIncludeChildren}
        />
      )}
    </div>
  );
});
