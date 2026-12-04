/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { observer } from "mobx-react";
import useSWR from "swr";
// plane imports
import type {
  CollaborationState,
  EditorRefApi,
  TInlineCommentCaptureResult,
  TInlineCommentHighlightItem,
} from "@plane/editor";
import { EUserPermissions, EUserPermissionsLevel } from "@plane/constants";
import { useTranslation } from "@plane/i18n";
import type {
  TDocumentPayload,
  TPage,
  TPageCommentThread,
  TPageVersion,
  TWebhookConnectionQueryParams,
  TWikiCursorPage,
} from "@plane/types";
// hooks
import { useUserPermissions } from "@/hooks/store/user";
import { usePageFallback } from "@/hooks/use-page-fallback";
import type { PageUpdateHandler, TCustomEventHandlers } from "@/hooks/use-realtime-page-events";
import { usePagesPaneExtensions, useExtendedEditorProps } from "@/hooks/pages";
import type { EPageStoreType } from "@/hooks/store";
// services
import { workspaceWikiService } from "@/services/wiki/workspace-wiki.service";
// store
import type { TPageInstance } from "@/store/pages/base-page";
// ui
import { Banner } from "@makeplane/propel/components/banner";
// local imports
import { PageNavigationPaneRoot } from "../navigation-pane";
import { PageVersionsOverlay } from "../version";
import { PagesVersionEditor } from "../version/editor";
import { PageEditorBody } from "./editor-body";
import type { TEditorBodyConfig, TEditorBodyHandlers } from "./editor-body";
import { PageEditorToolbarRoot } from "./toolbar";

export type TPageRootHandlers = {
  create: (payload: Partial<TPage>) => Promise<Partial<TPage> | undefined>;
  fetchAllVersions: (pageId: string) => Promise<TPageVersion[] | undefined>;
  fetchDescriptionBinary: () => Promise<ArrayBuffer>;
  fetchVersionDetails: (pageId: string, versionId: string) => Promise<TPageVersion | undefined>;
  restoreVersion: (pageId: string, versionId: string) => Promise<void>;
  updateDescription: (document: TDocumentPayload) => Promise<void>;
} & TEditorBodyHandlers;

export type TPageRootConfig = TEditorBodyConfig;

type TPageRootProps = {
  config: TPageRootConfig;
  handlers: TPageRootHandlers;
  page: TPageInstance;
  storeType: EPageStoreType;
  webhookConnectionParams: TWebhookConnectionQueryParams;
  projectId?: string;
  workspaceSlug: string;
  customRealtimeEventHandlers?: TCustomEventHandlers;
};

export const PageRoot = observer(function PageRoot(props: TPageRootProps) {
  const {
    config,
    handlers,
    page,
    projectId,
    storeType,
    webhookConnectionParams,
    workspaceSlug,
    customRealtimeEventHandlers,
  } = props;
  // states
  const [editorReady, setEditorReady] = useState(false);
  const [collaborationState, setCollaborationState] = useState<CollaborationState | null>(null);
  const [showContentTooLargeBanner, setShowContentTooLargeBanner] = useState(false);
  const [isAccessRevoked, setIsAccessRevoked] = useState(false);
  const [pendingInlineCapture, setPendingInlineCapture] = useState<TInlineCommentCaptureResult | null>(null);
  const [activeCommentThreadId, setActiveCommentThreadId] = useState<string | null>(null);
  // translation
  const { t } = useTranslation();
  const { allowPermissions } = useUserPermissions();
  // refs
  const editorRef = useRef<EditorRefApi>(null);
  // derived values
  const {
    id: pageId,
    isContentEditable,
    editor: { setEditorRef },
  } = page;

  const isGuest =
    !allowPermissions(
      [EUserPermissions.ADMIN, EUserPermissions.MEMBER],
      EUserPermissionsLevel.PROJECT,
      workspaceSlug,
      projectId
    ) && allowPermissions([EUserPermissions.GUEST], EUserPermissionsLevel.PROJECT, workspaceSlug, projectId);
  const canComment = page.capabilities?.can_comment ?? (!isGuest && !page.archived_at);

  useEffect(() => {
    setIsAccessRevoked(false);
    setPendingInlineCapture(null);
    setActiveCommentThreadId(null);
  }, [pageId]);

  const isSchemaUpgradeRequired =
    collaborationState?.stage.kind === "disconnected" &&
    collaborationState.stage.error.type === "schema-upgrade-required";
  const isReauthorizing = collaborationState?.stage.kind === "reauthorizing";
  const hidePagePanes = isAccessRevoked || isSchemaUpgradeRequired || isReauthorizing;

  useEffect(() => {
    if (hidePagePanes) {
      setPendingInlineCapture(null);
      setActiveCommentThreadId(null);
    }
  }, [hidePagePanes]);

  // Protocol 2 disables legacy REST 10s fallback polling, especially when revoked or re-checking
  const { isFetchingFallbackBinary } = usePageFallback({
    editorRef,
    fetchPageDescription: handlers.fetchDescriptionBinary,
    page,
    collaborationState,
    updatePageDescription: handlers.updateDescription,
    protocol: 2,
    isFallbackDisabled: isAccessRevoked || Boolean(collaborationState?.isTerminalRevoked) || isSchemaUpgradeRequired,
  });

  const handleEditorReady = useCallback(
    (status: boolean) => {
      setEditorReady(status);
      setEditorRef(status ? editorRef.current : null);
    },
    [setEditorRef]
  );

  const handleClearPendingInlineCapture = useCallback(() => {
    setPendingInlineCapture(null);
  }, []);

  // Get extensions and navigation logic from hook
  const {
    editorExtensionHandlers,
    navigationPaneExtensions,
    handleOpenNavigationPane,
    handleOpenCommentsPane,
    handleCloseNavigationPane,
    isNavigationPaneOpen,
  } = usePagesPaneExtensions({
    page,
    editorRef,
    workspaceSlug,
    canComment,
    isRevoked: isAccessRevoked,
    pendingInlineCapture,
    onClearPendingInlineCapture: handleClearPendingInlineCapture,
    activeThreadId: activeCommentThreadId,
    onSelectThreadId: setActiveCommentThreadId,
  });

  // Sync open inline comment decorations even while comments pane is collapsed
  const { data: openThreadsPage } = useSWR<TWikiCursorPage<TPageCommentThread>>(
    workspaceSlug && pageId && !hidePagePanes ? ["PAGE_COMMENT_THREADS", workspaceSlug, pageId, "open"] : null,
    () => workspaceWikiService.listCommentThreads(workspaceSlug, pageId!, { state: "open" })
  );

  useEffect(() => {
    if (!editorRef.current || !editorReady) return;
    if (isAccessRevoked) {
      editorRef.current.setInlineCommentHighlights?.([]);
      editorRef.current.setActiveInlineCommentThread?.(null);
      return;
    }
    const items: TInlineCommentHighlightItem[] = (openThreadsPage?.results ?? [])
      .filter(
        (item): item is TPageCommentThread & { anchor: NonNullable<TPageCommentThread["anchor"]> } =>
          item.kind === "inline" && Boolean(item.anchor)
      )
      .map((item) => ({
        id: item.id,
        state: item.state,
        anchor: item.anchor,
      }));
    editorRef.current.setInlineCommentHighlights?.(items);
  }, [openThreadsPage?.results, editorReady, isAccessRevoked]);

  const handleAddInlineComment = useCallback(
    (capture: TInlineCommentCaptureResult) => {
      setPendingInlineCapture(capture);
      handleOpenCommentsPane();
    },
    [handleOpenCommentsPane]
  );

  const handleInlineThreadClick = useCallback(
    (threadId: string) => {
      setActiveCommentThreadId(threadId);
      handleOpenCommentsPane();
    },
    [handleOpenCommentsPane]
  );

  // Type-safe error handler for content too large errors
  const errorHandler: PageUpdateHandler<"error"> = (params) => {
    const { data } = params;

    if (data.error_code === "content_too_large") {
      setShowContentTooLargeBanner(true);
    }

    customRealtimeEventHandlers?.error?.(params);
  };

  const mergedCustomEventHandlers: TCustomEventHandlers = {
    ...customRealtimeEventHandlers,
    error: errorHandler,
  };

  // Get extended editor extensions configuration
  const extendedEditorProps = useExtendedEditorProps({
    workspaceSlug,
    page,
    storeType,
    fetchEntity: handlers.fetchEntity,
    getRedirectionLink: handlers.getRedirectionLink,
    extensionHandlers: editorExtensionHandlers,
    projectId,
  });

  const handleRestoreVersion = useCallback(
    async (descriptionHTML: string) => {
      editorRef.current?.clearEditor();
      editorRef.current?.setEditorValue(descriptionHTML);
    },
    [editorRef]
  );

  // reset editor ref on unmount
  useEffect(
    () => () => {
      setEditorRef(null);
    },
    [setEditorRef]
  );

  return (
    <div className="relative flex size-full overflow-hidden transition-all duration-300 ease-in-out">
      <div className="flex size-full flex-col overflow-hidden">
        <PageVersionsOverlay
          editorComponent={PagesVersionEditor}
          fetchAllVersions={handlers.fetchAllVersions}
          fetchVersionDetails={handlers.fetchVersionDetails}
          handleRestore={handleRestoreVersion}
          pageId={pageId ?? ""}
          restoreEnabled={isContentEditable && !hidePagePanes}
          storeType={storeType}
          workspaceSlug={workspaceSlug}
        />
        {showContentTooLargeBanner && (
          <Banner placement="page" variant="warning" title={t("page_content_limit_banner.message")} />
        )}
        {/* positioning context for the floating navigation pane button when the toolbar is hidden */}
        <div className="relative flex min-h-0 w-full flex-1 flex-col overflow-hidden">
          <PageEditorToolbarRoot
            handleOpenNavigationPane={handleOpenNavigationPane}
            isNavigationPaneOpen={isNavigationPaneOpen}
            page={page}
          />
          <PageEditorBody
            key={pageId}
            config={config}
            customRealtimeEventHandlers={mergedCustomEventHandlers}
            editorReady={editorReady}
            editorForwardRef={editorRef}
            handleEditorReady={handleEditorReady}
            handleOpenNavigationPane={handleOpenNavigationPane}
            handlers={handlers}
            isNavigationPaneOpen={isNavigationPaneOpen}
            page={page}
            projectId={projectId}
            storeType={storeType}
            webhookConnectionParams={webhookConnectionParams}
            workspaceSlug={workspaceSlug}
            extendedEditorProps={extendedEditorProps}
            isFetchingFallbackBinary={isFetchingFallbackBinary}
            onCollaborationStateChange={setCollaborationState}
            canComment={canComment}
            onAddInlineComment={handleAddInlineComment}
            onInlineThreadClick={handleInlineThreadClick}
            onAccessRevokedChange={setIsAccessRevoked}
          />
        </div>
      </div>
      {!hidePagePanes && (
        <PageNavigationPaneRoot
          storeType={storeType}
          handleClose={handleCloseNavigationPane}
          isNavigationPaneOpen={isNavigationPaneOpen}
          page={page}
          versionHistory={{
            fetchAllVersions: handlers.fetchAllVersions,
            fetchVersionDetails: handlers.fetchVersionDetails,
          }}
          extensions={navigationPaneExtensions}
        />
      )}
    </div>
  );
});
