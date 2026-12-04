/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { observer } from "mobx-react";
import Link from "next/link";
import { useLocation } from "react-router";
import { useSWRConfig } from "swr";
// plane imports
import { Button } from "@makeplane/propel/elements/button";
import { PagesOutline, WorkItemsOutline } from "@makeplane/propel/icons";
import { EPageAccess, LIVE_BASE_PATH, LIVE_BASE_URL } from "@plane/constants";
import { setToast } from "@plane/blocks/toast";
import { CollaborativeDocumentEditorWithRef } from "@plane/editor";
import type {
  CollaborationState,
  EditorRefApi,
  EditorTitleRefApi,
  TAIMenuProps,
  TDisplayConfig,
  TFileHandler,
  TInlineCommentCaptureResult,
  TRealtimeConfig,
  TEmbedHandler,
  TMentionHandler,
  TWorkItemFromSelectionHandler,
  TServerHandler,
} from "@plane/editor";
import { useTranslation } from "@plane/i18n";
import type {
  TLiveTokenResponse,
  TCreatedPageWorkItem,
  TPageCommentSelection,
  TPageEmbedRef,
  TPageEmbedRefKind,
  TSearchEntityRequestPayload,
  TSearchResponse,
  TWebhookConnectionQueryParams,
} from "@plane/types";
import { ERowVariant, Row } from "@plane/blocks/layout";
import { cn, generateRandomColor, hslToHex } from "@plane/utils";
// components
import { EditorMentionsRoot } from "@/components/editor/embeds/mentions";
import { EmbedPickerDialog } from "@/components/pages/links/embed-picker-dialog";
import { revalidatePageWorkItemLinks, revalidateWorkItemPageLinks } from "@/components/pages/links/page-link-widgets";
import { searchPageLinkTargets } from "@/components/pages/links/target-picker";
import { CreateWorkItemFromSelection } from "@/components/pages/links/work-item-selection";
import { createPageEmbedResolver } from "@/services/wiki/page-embeds";
import { forgetPageLiveTerminal, getPageLiveTerminal, rememberPageLiveTerminal } from "@/services/wiki/page-live-visit";
import type { PageLiveVisitError } from "@/services/wiki/page-live-visit";
// hooks
import { useEditorMention } from "@/hooks/editor";
import { useMember } from "@/hooks/store/use-member";
import { useWorkspace } from "@/hooks/store/use-workspace";
import { useUser } from "@/hooks/store/user";
import { usePageFilters } from "@/hooks/use-page-filters";
import { useParseEditorContent } from "@/hooks/use-parse-editor-content";
// plane web imports
import type { TCustomEventHandlers } from "@/hooks/use-realtime-page-events";
import { useRealtimePageEvents } from "@/hooks/use-realtime-page-events";
import type { TExtendedEditorExtensionsConfig } from "@/hooks/pages";
import type { EPageStoreType } from "@/hooks/store";
import { useEditorFlagging } from "@/hooks/use-editor-flagging";
// services
import { extractWikiApiError, workspaceWikiService } from "@/services/wiki/workspace-wiki.service";
// store
import type { TPageInstance } from "@/store/pages/base-page";
// local imports
import { PageContentLoader } from "../loaders/page-content-loader";
import { PageEditorHeaderRoot } from "./header";
import { PageContentBrowser } from "./summary";
import { EditorAIMenu } from "./ai/menu";

export type TEditorBodyConfig = {
  fileHandler: TFileHandler;
};

export type TEditorBodyHandlers = {
  fetchEntity: (payload: TSearchEntityRequestPayload) => Promise<TSearchResponse>;
  getRedirectionLink: (pageId?: string) => string;
};

type Props = {
  config: TEditorBodyConfig;
  editorReady: boolean;
  editorForwardRef: React.RefObject<EditorRefApi | null>;
  handleEditorReady: (status: boolean) => void;
  handleOpenNavigationPane: () => void;
  handlers: TEditorBodyHandlers;
  isNavigationPaneOpen: boolean;
  page: TPageInstance;
  webhookConnectionParams: TWebhookConnectionQueryParams;
  projectId?: string;
  workspaceSlug: string;
  storeType: EPageStoreType;
  customRealtimeEventHandlers?: TCustomEventHandlers;
  extendedEditorProps: TExtendedEditorExtensionsConfig;
  isFetchingFallbackBinary?: boolean;
  onCollaborationStateChange?: (state: CollaborationState) => void;
  canComment?: boolean;
  onAddInlineComment?: (capture: TInlineCommentCaptureResult) => void;
  onInlineThreadClick?: (threadId: string) => void;
  onAccessRevokedChange?: (revoked: boolean) => void;
};

function buildCollaborationWsUrl(webhookConnectionParams: TWebhookConnectionQueryParams): string | undefined {
  // Construct the WebSocket Collaboration URL (?protocol=2; credentials are sent in the Hocuspocus auth frame only)
  try {
    const LIVE_SERVER_BASE_URL = LIVE_BASE_URL?.trim() || window.location.origin;
    const WS_LIVE_URL = new URL(LIVE_SERVER_BASE_URL);
    const isSecureEnvironment = window.location.protocol === "https:";
    WS_LIVE_URL.protocol = isSecureEnvironment ? "wss" : "ws";
    WS_LIVE_URL.pathname = `${LIVE_BASE_PATH}/collaboration`;

    Object.entries(webhookConnectionParams)
      .filter(([_, value]) => value !== undefined && value !== null)
      .forEach(([key, value]) => {
        WS_LIVE_URL.searchParams.set(key, String(value));
      });
    WS_LIVE_URL.searchParams.set("protocol", "2");

    return WS_LIVE_URL.toString();
  } catch (error) {
    console.error("Error creating realtime config", error);
    return undefined;
  }
}

/**
 * Builds Protocol 2 realtime collaboration config from a fetched live token session.
 */
function buildRealtimeConfig(
  webhookConnectionParams: TWebhookConnectionQueryParams,
  liveSession: TLiveTokenResponse | null
): TRealtimeConfig | undefined {
  if (!liveSession) return undefined;
  const url = buildCollaborationWsUrl(webhookConnectionParams);
  if (!url) return undefined;
  return {
    url,
    protocol: 2,
    room: liveSession.room,
    token: liveSession.token,
    epoch: liveSession.epoch,
    mode: liveSession.mode,
    canWriteSchemaV2: liveSession.can_write_schema_v2 === true,
    disableIndexedDb: true,
  };
}

export const PageEditorBody = observer(function PageEditorBody(props: Props) {
  const {
    config,
    editorReady,
    editorForwardRef,
    handleEditorReady,
    handleOpenNavigationPane,
    handlers,
    isNavigationPaneOpen,
    page,
    storeType,
    webhookConnectionParams,
    projectId,
    workspaceSlug,
    extendedEditorProps,
    isFetchingFallbackBinary,
    onCollaborationStateChange,
    canComment,
    onAddInlineComment,
    onInlineThreadClick,
    onAccessRevokedChange,
  } = props;
  const { mutate } = useSWRConfig();
  // states
  const [liveSession, setLiveSession] = useState<TLiveTokenResponse | null>(null);
  const location = useLocation();
  const visitKey = JSON.stringify([workspaceSlug, page.id, location.pathname, location.key]);
  const visitKeyRef = useRef(visitKey);
  visitKeyRef.current = visitKey;
  const [liveSessionError, setLiveSessionError] = useState<PageLiveVisitError | null>(
    () => getPageLiveTerminal(visitKey) ?? null
  );
  const [syncedRichWriteAllowed, setSyncedRichWriteAllowed] = useState(false);
  const [sessionRetryNonce, setSessionRetryNonce] = useState(0);
  const [embedKind, setEmbedKind] = useState<TPageEmbedRefKind | null>(null);
  const settleEmbedRef = useRef<((value: TPageEmbedRef | null) => void) | null>(null);
  const [selection, setSelection] = useState<TPageCommentSelection | null>(null);
  const selectionEditor = useRef<EditorRefApi | null>(null);
  const syncedRef = useRef(false);
  // refs
  const titleEditorRef = useRef<EditorTitleRefApi>(null);
  // store hooks
  const { data: currentUser, projectsWithCreatePermissions } = useUser();
  const { getWorkspaceBySlug } = useWorkspace();
  const { getUserDetails } = useMember();
  // derived values
  const {
    id: pageId,
    isContentEditable,
    editor: { editorRef, updateAssetsList, setOnlinePresence },
    setSyncingStatus,
  } = page;
  const workspaceId = getWorkspaceBySlug(workspaceSlug)?.id ?? "";
  // use editor mention
  const { fetchMentions } = useEditorMention({
    enableAdvancedMentions: true,
    searchEntity: handlers.fetchEntity,
  });
  // editor flaggings
  const { document: documentEditorExtensions } = useEditorFlagging({
    workspaceSlug,
    projectId,
    storeType,
  });
  // parse content
  const { getEditorMetaData } = useParseEditorContent({
    projectId,
    workspaceSlug,
  });
  // page filters
  const { fontSize, fontStyle, isFullWidth } = usePageFilters();
  // translation
  const { t } = useTranslation();
  // derived values
  const displayConfig: TDisplayConfig = useMemo(
    () => ({
      fontSize,
      fontStyle,
      wideLayout: isFullWidth,
    }),
    [fontSize, fontStyle, isFullWidth]
  );

  // Use the new hook to handle page events
  const { updatePageProperties } = useRealtimePageEvents({
    storeType,
    page,
    getUserDetails,
    handlers,
  });

  // Set syncing status when page changes and reset collaboration state
  useEffect(() => {
    syncedRef.current = false;
    setSyncingStatus("syncing");
    setOnlinePresence([]);
    onCollaborationStateChange?.({
      stage: { kind: "connecting" },
      isServerSynced: false,
      isServerDisconnected: false,
    });
    return () => {
      settleEmbedRef.current?.(null);
      settleEmbedRef.current = null;
      setOnlinePresence([]);
    };
  }, [pageId, setSyncingStatus, setOnlinePresence, onCollaborationStateChange]);

  const clearPageCaches = useCallback(() => {
    void mutate(
      (key) => {
        if (typeof key === "string") {
          return Boolean(pageId && key.includes(pageId));
        }
        if (Array.isArray(key)) {
          return Boolean(pageId && key.includes(pageId));
        }
        return false;
      },
      undefined,
      { revalidate: false }
    );
    void mutate((key) => Array.isArray(key) && key[0] === "WORKSPACE_WIKI_PAGES");
  }, [mutate, pageId]);

  const showTerminal = useCallback(
    (terminal: PageLiveVisitError) => {
      const firstTerminalForVisit = !getPageLiveTerminal(visitKeyRef.current);
      rememberPageLiveTerminal(visitKeyRef.current, terminal);
      syncedRef.current = false;
      setLiveSession(null);
      setLiveSessionError(terminal);
      setSyncedRichWriteAllowed(false);
      setSyncingStatus("error");
      setOnlinePresence([]);
      if (terminal.kind === "revoked") {
        onAccessRevokedChange?.(true);
        if (firstTerminalForVisit) clearPageCaches();
      }
      if (terminal.kind === "upgrade") {
        onCollaborationStateChange?.({
          stage: {
            kind: "disconnected",
            error: { type: "schema-upgrade-required", requiredSchemaVersion: terminal.requiredSchemaVersion },
          },
          isServerSynced: false,
          isServerDisconnected: true,
          protocol: 2,
        });
      }
    },
    [clearPageCaches, onAccessRevokedChange, onCollaborationStateChange, setOnlinePresence, setSyncingStatus]
  );

  const initialTicketUi = useRef({ onAccessRevokedChange, page, showTerminal });
  initialTicketUi.current = { onAccessRevokedChange, page, showTerminal };

  // One opening per page visit or explicit retry; reactive store/SWR updates are not an authorization request.
  useEffect(() => {
    if (!workspaceSlug || !pageId) return;
    const remembered = getPageLiveTerminal(visitKeyRef.current);
    if (remembered) {
      initialTicketUi.current.showTerminal(remembered);
      return;
    }
    const attemptController = new AbortController();
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const { signal } = attemptController;
    setLiveSession(null);
    setLiveSessionError(null);

    const attemptFetch = async (attempt: number) => {
      if (signal.aborted || getPageLiveTerminal(visitKeyRef.current)) return;
      try {
        const nextSession = await workspaceWikiService.fetchLiveToken(workspaceSlug, pageId, signal);
        if (signal.aborted) return;
        setLiveSession(nextSession);
        initialTicketUi.current.onAccessRevokedChange?.(false);
        if (nextSession.content_revision) {
          initialTicketUi.current.page.mutateProperties({ content_revision: nextSession.content_revision });
        }
      } catch (error) {
        if (signal.aborted) return;
        const parsed = extractWikiApiError(error);
        if (parsed.status === 409 && parsed.code === "page_schema_upgrade_required") {
          initialTicketUi.current.showTerminal({
            kind: "upgrade",
            requiredSchemaVersion: parsed.requiredSchemaVersion,
          });
          return;
        }
        if (parsed.status === 403 || parsed.status === 404 || parsed.code === "page_access_revoked") {
          initialTicketUi.current.showTerminal({ kind: "revoked", message: parsed.message });
          return;
        }
        if (parsed.status === 503 && attempt < 2) {
          const delay = (attempt + 1) * 400 + Math.floor(Math.random() * 250);
          retryTimer = setTimeout(() => void attemptFetch(attempt + 1), delay);
          return;
        }
        initialTicketUi.current.showTerminal({ kind: "unavailable", message: parsed.message });
      }
    };

    // Skip a speculative StrictMode mount cleaned up before opening a ticket.
    queueMicrotask(() => void attemptFetch(0));
    return () => {
      attemptController.abort();
      clearTimeout(retryTimer);
    };
  }, [workspaceSlug, pageId, sessionRetryNonce]);

  const getAIMenu = useCallback(
    ({ isOpen, onClose }: TAIMenuProps) => (
      <EditorAIMenu
        editorRef={editorRef}
        isOpen={isOpen}
        onClose={onClose}
        workspaceId={workspaceId}
        workspaceSlug={workspaceSlug}
      />
    ),
    [editorRef, workspaceId, workspaceSlug]
  );

  const serverHandler: TServerHandler = useMemo(
    () => ({
      onStateChange: (state) => {
        syncedRef.current = state.isServerSynced;
        setSyncedRichWriteAllowed(state.isServerSynced && state.mode === "editor" && state.canWriteSchemaV2 === true);
        onCollaborationStateChange?.(state);
        setSyncingStatus(state.isServerDisconnected ? "error" : state.isServerSynced ? "synced" : "syncing");
        if (state.stage.kind !== "disconnected") return;
        const { error } = state.stage;
        if (error.type === "schema-upgrade-required") {
          showTerminal({ kind: "upgrade", requiredSchemaVersion: error.requiredSchemaVersion });
        } else if (error.type === "access-recheck-failed") {
          showTerminal({ kind: "unavailable" });
        }
      },
      onTokenRefresh: async ({ signal }) => {
        if (!workspaceSlug || !pageId || signal.aborted) return null;
        const url = buildCollaborationWsUrl(webhookConnectionParams);
        if (!url) throw new Error("Failed to construct collaboration WebSocket URL");
        try {
          const next = await workspaceWikiService.fetchLiveToken(workspaceSlug, pageId, signal);
          if (signal.aborted) return null;
          // The Editor socket owner alone consumes this response and installs the next session.
          return {
            url,
            protocol: 2,
            room: next.room,
            token: next.token,
            epoch: next.epoch,
            mode: next.mode,
            canWriteSchemaV2: next.can_write_schema_v2 === true,
            disableIndexedDb: true,
            contentRevision: next.content_revision,
          };
        } catch (error) {
          if (signal.aborted) return null;
          const parsed = extractWikiApiError(error);
          if (parsed.status === 409 && parsed.code === "page_schema_upgrade_required") {
            return { type: "schema-upgrade-required", requiredSchemaVersion: parsed.requiredSchemaVersion };
          }
          if (parsed.status === 403 || parsed.status === 404 || parsed.code === "page_access_revoked") return null;
          throw error;
        }
      },
      onAccessRevoked: () => showTerminal({ kind: "revoked" }),
      onPresenceChange: (entries) => {
        setOnlinePresence(entries);
      },
      onThreadChanged: () => {
        if (!workspaceSlug || !pageId) return;
        void mutate(
          (key) =>
            Array.isArray(key) && key[0] === "PAGE_COMMENT_THREADS" && key[1] === workspaceSlug && key[2] === pageId
        );
      },
    }),
    [
      mutate,
      onCollaborationStateChange,
      pageId,
      setSyncingStatus,
      setOnlinePresence,
      showTerminal,
      webhookConnectionParams,
      workspaceSlug,
    ]
  );

  const realtimeConfig = useMemo(
    () => buildRealtimeConfig(webhookConnectionParams, liveSession),
    [webhookConnectionParams, liveSession]
  );

  const userConfig = useMemo(
    () => ({
      id: currentUser?.id ?? "",
      name: currentUser?.display_name ?? "",
      color: hslToHex(generateRandomColor(currentUser?.id ?? "")),
    }),
    [currentUser?.display_name, currentUser?.id]
  );

  const blockWidthClassName = cn(
    "mx-auto block w-full max-w-[720px] bg-transparent transition-all duration-200 ease-in-out",
    {
      "max-w-[1152px]": isFullWidth,
    }
  );

  const canWriteRich = isContentEditable && syncedRichWriteAllowed;
  // A schema-v2 page can receive a viewer ticket while body writes are gated;
  // the selection endpoint still authorizes this separate action from the page ACL.
  const canCreateFromSelection = Boolean(
    isContentEditable &&
    liveSession &&
    editorReady &&
    projectsWithCreatePermissions &&
    Object.keys(projectsWithCreatePermissions).length
  );

  const onWriteRef = useRef(canWriteRich);
  onWriteRef.current = canWriteRich;
  const finishEmbedPick = useCallback((value: TPageEmbedRef | null) => {
    settleEmbedRef.current?.(value);
    settleEmbedRef.current = null;
    setEmbedKind(null);
  }, []);
  useEffect(() => {
    if (!canWriteRich) finishEmbedPick(null);
    if (!canCreateFromSelection) setSelection(null);
  }, [canWriteRich, canCreateFromSelection, finishEmbedPick]);

  const embedHandler = useMemo<TEmbedHandler>(
    () => ({
      resolveEmbedRef: createPageEmbedResolver((refIds) =>
        workspaceWikiService.resolveEmbedRefs(workspaceSlug, pageId!, refIds)
      ),
      pickEmbed: (kind) => {
        if (!onWriteRef.current || !syncedRef.current || settleEmbedRef.current) return Promise.resolve(null);
        return new Promise((resolve) => {
          settleEmbedRef.current = resolve;
          setEmbedKind(kind);
        });
      },
    }),
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Rotate embedHandler when user changes so OpaqueEmbedNodeView drops cached ACL results and re-resolves.
    [workspaceSlug, pageId, currentUser?.id]
  );

  const registerEmbed = useCallback(
    async (kind: TPageEmbedRefKind, targetId: string) => {
      if (!pageId || !onWriteRef.current || !syncedRef.current) return null;
      try {
        const ref = await workspaceWikiService.registerEmbedRef(workspaceSlug, pageId, kind, targetId);
        return onWriteRef.current && syncedRef.current && ref.kind === kind ? ref : null;
      } catch {
        setToast({ type: "error", title: t("wiki_links.unavailable") });
        return null;
      }
    },
    [pageId, t, workspaceSlug]
  );

  const mentionHandler = useMemo<TMentionHandler>(
    () => ({
      searchCallback: async (query) => {
        const users = await fetchMentions(query);
        if (!query.trim() || !onWriteRef.current || !syncedRef.current) return users;
        const sections = await Promise.allSettled(
          (["issue", "page"] as const).map(async (kind) => ({
            key: kind,
            title: t(kind === "page" ? "common.pages" : "wiki_links.work_items"),
            items: (await searchPageLinkTargets(workspaceSlug, kind, query.trim(), pageId)).map(({ id, name }) => ({
              id,
              entity_identifier: id,
              entity_name: kind,
              title: name,
              icon: kind === "page" ? <PagesOutline className="size-4" /> : <WorkItemsOutline className="size-4" />,
            })),
          }))
        );
        if (!onWriteRef.current || !syncedRef.current) return users;
        return [
          ...users,
          ...sections.flatMap((res) => (res.status === "fulfilled" && res.value.items.length ? [res.value] : [])),
        ];
      },
      registerEmbed,
      renderComponent: (mentionProps) => <EditorMentionsRoot {...mentionProps} />,
      getMentionedEntityDetails: (id) => ({ display_name: getUserDetails(id)?.display_name ?? "" }),
    }),
    [fetchMentions, getUserDetails, pageId, registerEmbed, t, workspaceSlug]
  );

  const workItemHandler = useMemo<TWorkItemFromSelectionHandler>(
    () => ({
      canCreateWorkItem: canCreateFromSelection,
      onCreateFromSelection: (capture) => {
        if (!syncedRef.current || !capture.ok) {
          setToast({ type: "error", title: t("wiki_links.stale_selection") });
          return;
        }
        selectionEditor.current = editorForwardRef.current;
        setSelection(capture.selection);
      },
    }),
    [canCreateFromSelection, editorForwardRef, t]
  );

  const onWorkItemCreated = (result: TCreatedPageWorkItem, anchor: TPageCommentSelection) => {
    setSelection(null);
    const active = editorForwardRef.current;
    const canInsert = Boolean(
      result.embed_ref_id && active && active === selectionEditor.current && onWriteRef.current && syncedRef.current
    );
    const inserted = canInsert && active?.insertOpaqueEmbed?.({ ref_id: result.embed_ref_id!, anchor });
    if (pageId && currentUser?.id) {
      void Promise.allSettled([
        revalidatePageWorkItemLinks(mutate, workspaceSlug, pageId, currentUser.id),
        revalidateWorkItemPageLinks(
          mutate,
          workspaceSlug,
          result.work_item.project_id,
          result.work_item.id,
          currentUser.id
        ),
      ]);
    }
    setToast({
      type: "success",
      title: t("wiki_links.created_work_item"),
      ...(canInsert && !inserted ? { message: t("wiki_links.stale_selection") } : {}),
    });
  };

  const commentHandler = useMemo(
    () =>
      onAddInlineComment
        ? {
            canComment: Boolean(canComment) && !liveSessionError,
            onAddComment: onAddInlineComment,
            onThreadClick: onInlineThreadClick,
          }
        : undefined,
    [canComment, liveSessionError, onAddInlineComment, onInlineThreadClick]
  );

  if (liveSessionError?.kind === "upgrade") {
    return (
      <div role="alert" className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
        <h3 className="text-body-md-semibold">{t("wiki_links.upgrade_title")}</h3>
        <p>
          {liveSessionError.requiredSchemaVersion
            ? t("wiki_links.upgrade_version", { version: liveSessionError.requiredSchemaVersion })
            : t("wiki_links.upgrade_description")}
        </p>
        <Button variant="primary" size="sm" stretch="auto" onClick={() => window.location.reload()}>
          {t("common.refresh")}
        </Button>
      </div>
    );
  }

  if (liveSessionError) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center px-6 text-center">
        <h3 className="text-body-md-semibold text-primary">
          {liveSessionError.kind === "revoked"
            ? t("wiki_acl.access_revoked_title")
            : t("wiki_acl.session_unavailable_title")}
        </h3>
        <p className="mt-2 max-w-md text-body-xs-regular text-secondary">
          {liveSessionError.message ||
            (liveSessionError.kind === "revoked"
              ? t("wiki_acl.access_revoked_description")
              : t("wiki_acl.session_unavailable_description"))}
        </p>
        <div className="mt-5 flex items-center gap-2">
          {liveSessionError.kind === "unavailable" && (
            <Button
              variant="primary"
              size="sm"
              stretch="auto"
              onClick={() => {
                forgetPageLiveTerminal(visitKeyRef.current);
                setSessionRetryNonce((n) => n + 1);
              }}
            >
              {t("wiki_acl.retry_connection")}
            </Button>
          )}
          <Button variant="secondary" size="sm" stretch="auto" render={<Link href={`/${workspaceSlug}/wiki/`} />}>
            {t("wiki_acl.back_to_wiki")}
          </Button>
        </div>
      </div>
    );
  }

  const isPageLoading = pageId === undefined || !realtimeConfig;

  if (isPageLoading) return <PageContentLoader className={blockWidthClassName} />;

  return (
    <Row
      className="vertical-scrollbar relative scrollbar-md flex size-full flex-col overflow-x-hidden overflow-y-auto duration-200"
      variant={ERowVariant.HUGGING}
    >
      {embedKind && canWriteRich && (
        <EmbedPickerDialog
          workspaceSlug={workspaceSlug}
          pageId={pageId}
          kind={embedKind}
          register={registerEmbed}
          close={finishEmbedPick}
        />
      )}
      {selection && canCreateFromSelection && (
        <CreateWorkItemFromSelection
          workspaceSlug={workspaceSlug}
          pageId={pageId}
          projectId={projectId}
          mayOfferCopy={page.access === EPageAccess.PUBLIC && !page.collection_id && page.sharing_mode === "inherit"}
          selection={selection}
          editorRef={editorForwardRef}
          close={() => setSelection(null)}
          onCreated={onWorkItemCreated}
        />
      )}
      <div id="page-content-container" className="relative w-full flex-shrink-0">
        {/* table of content */}
        {!isNavigationPaneOpen && (
          <div className="page-summary-container pointer-events-none absolute top-[64px] right-0 z-[5] h-full">
            <div className="pointer-events-auto sticky top-[72px]">
              <div className="group/page-toc relative px-page-x">
                {/* oxlint-disable-next-line jsx_a11y/click-events-have-key-events */}
                <div
                  className="max-h-[50vh] !cursor-pointer overflow-hidden"
                  // oxlint-disable-next-line jsx_a11y/prefer-tag-over-role
                  role="button"
                  aria-label={t("page_navigation_pane.outline_floating_button")}
                  onClick={handleOpenNavigationPane}
                >
                  <PageContentBrowser className="overflow-y-auto" editorRef={editorRef} showOutline />
                </div>
                <div className="vertical-scrollbar pointer-events-none absolute top-0 right-0 scrollbar-sm max-h-[70vh] w-52 translate-x-1/2 overflow-y-scroll rounded-sm bg-surface-2 p-4 whitespace-nowrap opacity-0 transition-all duration-300 group-hover/page-toc:pointer-events-auto group-hover/page-toc:-translate-x-1/4 group-hover/page-toc:opacity-100">
                  <PageContentBrowser className="overflow-y-auto" editorRef={editorRef} />
                </div>
              </div>
            </div>
          </div>
        )}
        <div>
          <div className="page-header-container group/page-header">
            <div className={blockWidthClassName}>
              <PageEditorHeaderRoot page={page} projectId={projectId} />
            </div>
          </div>
          <CollaborativeDocumentEditorWithRef
            editable={isContentEditable}
            id={pageId}
            fileHandler={config.fileHandler}
            handleEditorReady={handleEditorReady}
            ref={editorForwardRef}
            titleRef={titleEditorRef}
            containerClassName="h-full p-0 pb-64"
            displayConfig={displayConfig}
            getEditorMetaData={getEditorMetaData}
            mentionHandler={mentionHandler}
            embedHandler={embedHandler}
            workItemHandler={workItemHandler}
            commentHandler={commentHandler}
            updatePageProperties={updatePageProperties}
            realtimeConfig={realtimeConfig}
            serverHandler={serverHandler}
            user={userConfig}
            disabledExtensions={documentEditorExtensions.disabled}
            flaggedExtensions={documentEditorExtensions.flagged}
            aiHandler={{
              menu: getAIMenu,
            }}
            onAssetChange={updateAssetsList}
            extendedEditorProps={extendedEditorProps}
            isFetchingFallbackBinary={isFetchingFallbackBinary}
          />
        </div>
      </div>
    </Row>
  );
});
