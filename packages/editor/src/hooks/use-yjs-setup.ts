/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { HocuspocusProvider } from "@hocuspocus/provider";
// react
import { useCallback, useEffect, useRef, useState } from "react";
// indexeddb
import { IndexeddbPersistence } from "y-indexeddb";
// yjs
import type * as Y from "yjs";
// plane constants & types
import { LIVE_CLOSE_CODES } from "@plane/constants";
import type { TWikiPresenceEntry } from "@plane/types";
// helpers
import { extractAwarenessPresenceList } from "@/helpers/presence";
import { SingleUsePageSocket } from "@/helpers/single-use-page-socket";
// types
import type { CollaborationState, CollabStage, CollaborationError, TServerHandler } from "@/types/collaboration";

// Helper to check if a close code indicates a legacy forced close (protocol 1)
const isLegacyForcedCloseCode = (code: number | undefined): boolean => {
  if (!code) return false;
  return code >= LIVE_CLOSE_CODES.FORCE_CLOSE && code <= LIVE_CLOSE_CODES.SECURITY_VIOLATION;
};

const isTerminalCollaborationError = (error: CollaborationError): boolean =>
  error.type === "access-revoked" || error.type === "auth-failed" || error.type === "forced-close";

const MAX_PROTOCOL2_RECHECKS = 2;
const DEFAULT_MAX_RETRIES = 3;

const purgeIndexedDbDatabases = (names: Array<string | undefined>) => {
  if (typeof indexedDB === "undefined") return;
  const uniqueNames = Array.from(new Set(names.filter((name): name is string => Boolean(name))));
  for (const name of uniqueNames) {
    try {
      indexedDB.deleteDatabase(name);
    } catch {
      // Ignore cleanup errors in environments without writable IndexedDB
    }
  }
};

const appendProtocolQuery = (serverUrl: string, protocol: 1 | 2): string => {
  if (protocol !== 2) return serverUrl;
  try {
    const parsed = new URL(serverUrl);
    parsed.searchParams.set("protocol", "2");
    return parsed.toString();
  } catch {
    if (serverUrl.includes("protocol=2")) return serverUrl;
    return `${serverUrl}${serverUrl.includes("?") ? "&" : "?"}protocol=2`;
  }
};

type UseYjsSetupArgs = {
  docId: string;
  pageId?: string;
  serverUrl: string;
  authToken: string;
  mode?: "viewer" | "editor";
  canWriteSchemaV2?: boolean;
  protocol?: 1 | 2;
  disableIndexedDb?: boolean;
  onStateChange?: (state: CollaborationState) => void;
  onTokenRefresh?: TServerHandler["onTokenRefresh"];
  onAccessRevoked?: (reason: { code?: number; signalCode?: string; epoch?: string }) => void;
  onThreadChanged?: (payload: { page_id?: string; revision?: string; thread_id?: string }) => void;
  onPresenceChange?: (entries: TWikiPresenceEntry[]) => void;
  options?: {
    maxConnectionAttempts?: number;
  };
};

type AccessSignal = {
  code?: string;
  epoch?: string;
  retry?: "never" | "reauthorize";
};

export const useYjsSetup = ({
  docId,
  pageId,
  serverUrl,
  authToken,
  mode,
  canWriteSchemaV2,
  protocol = 1,
  disableIndexedDb,
  onStateChange,
  onTokenRefresh,
  onAccessRevoked,
  onThreadChanged,
  onPresenceChange,
}: UseYjsSetupArgs) => {
  const shouldDisableIndexedDb = disableIndexedDb ?? protocol === 2;
  const basePageKey = pageId ?? docId;

  // Refreshed protocol-2 session override so re-auth builds a brand-new provider without waiting for external props
  const [refreshedSession, setRefreshedSession] = useState<{
    baseKey: string;
    docId: string;
    serverUrl: string;
    authToken: string;
    mode?: "viewer" | "editor";
    canWriteSchemaV2?: boolean;
  } | null>(null);

  const activeDocId = refreshedSession && refreshedSession.baseKey === basePageKey ? refreshedSession.docId : docId;
  const activeServerUrl =
    refreshedSession && refreshedSession.baseKey === basePageKey ? refreshedSession.serverUrl : serverUrl;
  const activeAuthToken =
    refreshedSession && refreshedSession.baseKey === basePageKey ? refreshedSession.authToken : authToken;
  const activeMode = refreshedSession?.baseKey === basePageKey ? refreshedSession.mode : mode;
  const activeCanWriteSchemaV2 =
    refreshedSession?.baseKey === basePageKey ? refreshedSession.canWriteSchemaV2 : canWriteSchemaV2;

  // Current collaboration stage
  const [stage, setStage] = useState<CollabStage>({ kind: "initial" });

  // Cache readiness state
  const [hasCachedContent, setHasCachedContent] = useState(false);
  const [isCacheReady, setIsCacheReady] = useState(shouldDisableIndexedDb);

  // Provider and Y.Doc in state (nullable until effect runs)
  const [yjsSession, setYjsSession] = useState<{
    provider: HocuspocusProvider;
    ydoc: Y.Doc;
    isLive: () => boolean;
  } | null>(null);

  // Refs for callbacks and lifecycle state
  const retryCountRef = useRef(0);
  const recheckAttemptsRef = useRef(0);
  const recheckTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const forcedCloseSignalRef = useRef(false);
  const pendingAccessSignalRef = useRef<AccessSignal | null>(null);
  const isTerminalRevokedRef = useRef(false);
  const stageRef = useRef<CollabStage>({ kind: "initial" });
  const lastReconnectTimeRef = useRef(0);
  const prevBasePageKeyRef = useRef(basePageKey);

  const onTokenRefreshRef = useRef(onTokenRefresh);
  onTokenRefreshRef.current = onTokenRefresh;
  const onAccessRevokedRef = useRef(onAccessRevoked);
  onAccessRevokedRef.current = onAccessRevoked;
  const onThreadChangedRef = useRef(onThreadChanged);
  onThreadChangedRef.current = onThreadChanged;
  const onPresenceChangeRef = useRef(onPresenceChange);
  onPresenceChangeRef.current = onPresenceChange;

  // Reset per-page recheck budget and terminal lock only when switching to a different page
  if (prevBasePageKeyRef.current !== basePageKey) {
    prevBasePageKeyRef.current = basePageKey;
    recheckAttemptsRef.current = 0;
    isTerminalRevokedRef.current = false;
  }

  // Create/destroy provider in effect (not during render)
  useEffect(() => {
    if (isTerminalRevokedRef.current) return;
    let disposed = false;
    let destroyed = false;
    let stopped = false;
    const refresh = new AbortController();
    clearTimeout(recheckTimerRef.current);
    retryCountRef.current = 0;
    forcedCloseSignalRef.current = false;
    pendingAccessSignalRef.current = null;
    stageRef.current = { kind: "connecting" };
    setStage(stageRef.current);

    if (shouldDisableIndexedDb) {
      setIsCacheReady(true);
      setHasCachedContent(false);
    }

    const effectiveUrl = appendProtocolQuery(activeServerUrl, protocol);
    const ownedSocket = protocol === 2 ? new SingleUsePageSocket(effectiveUrl) : null;
    const provider = new HocuspocusProvider({
      name: activeDocId,
      token: activeAuthToken,
      url: effectiveUrl,
      ...(ownedSocket ? { websocketProvider: ownedSocket } : {}),
      onAuthenticationFailed: () => {
        if (stopped) return;
        isTerminalRevokedRef.current = true;
        refresh.abort();
        if (protocol === 2) {
          stopped = true;
          pauseProvider();
          purgeIndexedDbDatabases([activeDocId, pageId]);
          permanentlyStopProvider();
          setYjsSession(null);
        } else {
          pauseProvider();
        }
        const error: CollaborationError = {
          type: "auth-failed",
          code: protocol === 2 ? LIVE_CLOSE_CODES.ACCESS_REVOKED : undefined,
          message: "Authentication failed",
        };
        const newStage = { kind: "disconnected" as const, error };
        stageRef.current = newStage;
        setStage(newStage);
        onAccessRevokedRef.current?.({
          code: protocol === 2 ? LIVE_CLOSE_CODES.ACCESS_REVOKED : undefined,
          signalCode: "auth_failed",
        });
      },
      onConnect: () => {
        if (stopped || isTerminalRevokedRef.current) {
          if (!ownedSocket) provider.disconnect();
          return;
        }
        retryCountRef.current = 0;
        const newStage = { kind: "awaiting-sync" as const };
        stageRef.current = newStage;
        setStage(newStage);
      },
      onStatus: ({ status: providerStatus }) => {
        if (stopped || isTerminalRevokedRef.current) return;
        if (providerStatus === "connecting") {
          const isReconnecting = retryCountRef.current > 0;
          setStage(isReconnecting ? { kind: "reconnecting", attempt: retryCountRef.current } : { kind: "connecting" });
        } else if (providerStatus === "disconnected") {
          // Wait for handleClose to determine final stage
        } else if (providerStatus === "connected") {
          const newStage = { kind: "awaiting-sync" as const };
          stageRef.current = newStage;
          setStage(newStage);
        }
      },
      onSynced: () => {
        if (stopped || isTerminalRevokedRef.current) return;
        retryCountRef.current = 0;
        recheckAttemptsRef.current = 0;
        const newStage = { kind: "synced" as const };
        stageRef.current = newStage;
        setStage(newStage);
      },
    });

    const pauseProvider = () => {
      const wsProvider = provider.configuration.websocketProvider;
      if (wsProvider) {
        try {
          wsProvider.shouldConnect = false;
          wsProvider.disconnect();
        } catch (error) {
          console.error(`Error pausing websocketProvider:`, error);
        }
      }
    };

    const permanentlyStopProvider = () => {
      stopped = true;
      if (destroyed) return;
      destroyed = true;
      try {
        provider.destroy();
      } catch (error) {
        console.error("Error destroying provider:", error);
      } finally {
        if (ownedSocket) {
          ownedSocket.destroy();
          provider.document.destroy();
        }
      }
    };

    const enterTerminalRevoked = (params: {
      error: CollaborationError;
      signalCode?: string;
      epoch?: string;
      code?: number;
    }) => {
      stopped = true;
      isTerminalRevokedRef.current = true;
      refresh.abort();
      retryCountRef.current = 0;
      forcedCloseSignalRef.current = false;
      clearTimeout(recheckTimerRef.current);
      try {
        provider.awareness?.setLocalState?.({ cursor: null });
      } catch {
        // Ignore awareness cleanup errors on revoked provider
      }
      onPresenceChangeRef.current?.([]);
      pauseProvider();
      purgeIndexedDbDatabases([activeDocId, pageId]);
      permanentlyStopProvider();
      setYjsSession(null);
      const newStage = { kind: "disconnected" as const, error: params.error };
      stageRef.current = newStage;
      setStage(newStage);
      if (params.error.type === "access-revoked") {
        onAccessRevokedRef.current?.({ code: params.code, signalCode: params.signalCode, epoch: params.epoch });
      }
    };

    const scheduleTokenRefresh = (closeCode: number | undefined, signalCode: string | undefined) => {
      if (!onTokenRefreshRef.current || recheckAttemptsRef.current >= MAX_PROTOCOL2_RECHECKS) {
        enterTerminalRevoked({
          code: closeCode ?? LIVE_CLOSE_CODES.ACCESS_RECHECK_REQUIRED,
          signalCode,
          error: {
            type: "access-recheck-failed",
            code: closeCode ?? LIVE_CLOSE_CODES.ACCESS_RECHECK_REQUIRED,
            message: "Unable to re-authorize collaboration session",
          },
        });
        return;
      }

      const attempt = ++recheckAttemptsRef.current;
      const reauthStage = { kind: "reauthorizing" as const, attempt };
      stageRef.current = reauthStage;
      setStage(reauthStage);

      const baseDelay = attempt === 1 ? 300 : 800;
      const jitter = Math.floor(Math.random() * 500);
      clearTimeout(recheckTimerRef.current);
      recheckTimerRef.current = setTimeout(() => {
        if (disposed || isTerminalRevokedRef.current) return;
        const refreshFn = onTokenRefreshRef.current;
        if (!refreshFn) return;

        void (async () => {
          try {
            const nextSession = await refreshFn({ code: closeCode, signalCode, attempt, signal: refresh.signal });
            if (disposed || isTerminalRevokedRef.current) return;
            if (!nextSession) {
              enterTerminalRevoked({
                code: LIVE_CLOSE_CODES.ACCESS_REVOKED,
                signalCode: "access_revoked",
                error: {
                  type: "access-revoked",
                  code: LIVE_CLOSE_CODES.ACCESS_REVOKED,
                  message: "Access revoked",
                },
              });
              return;
            }
            if ("type" in nextSession) {
              isTerminalRevokedRef.current = true; // lock this page, without reporting ACL revocation
              refresh.abort();
              clearTimeout(recheckTimerRef.current);
              onPresenceChangeRef.current?.([]);
              pauseProvider();
              permanentlyStopProvider();
              setYjsSession(null);
              const newStage = { kind: "disconnected" as const, error: nextSession };
              stageRef.current = newStage;
              setStage(newStage);
              return;
            }
            setRefreshedSession({
              baseKey: basePageKey,
              docId: nextSession.room ?? activeDocId,
              serverUrl: nextSession.url,
              authToken: nextSession.token ?? "",
              mode: nextSession.mode,
              canWriteSchemaV2: nextSession.canWriteSchemaV2,
            });
          } catch {
            if (disposed || isTerminalRevokedRef.current) return;
            if (recheckAttemptsRef.current < MAX_PROTOCOL2_RECHECKS) {
              scheduleTokenRefresh(closeCode, signalCode);
            } else {
              enterTerminalRevoked({
                code: closeCode ?? LIVE_CLOSE_CODES.ACCESS_RECHECK_REQUIRED,
                signalCode,
                error: {
                  type: "access-recheck-failed",
                  code: closeCode ?? LIVE_CLOSE_CODES.ACCESS_RECHECK_REQUIRED,
                  message: "Access recheck failed after retries",
                },
              });
            }
          }
        })();
      }, baseDelay + jitter);
    };

    const handleStateless = ({ payload }: { payload: string }) => {
      if (stopped) return;

      try {
        const message: unknown = JSON.parse(payload);
        if (typeof message !== "object" || message === null || !("type" in message)) return;
        const typed = message as Record<string, unknown>;

        if (typed.type === "force_close") {
          forcedCloseSignalRef.current = true;
          return;
        }

        if (typed.type === "page_access") {
          const code = typeof typed.code === "string" ? typed.code : undefined;
          const epoch = typeof typed.epoch === "string" ? typed.epoch : undefined;
          const retry = typed.retry === "never" || typed.retry === "reauthorize" ? typed.retry : undefined;
          pendingAccessSignalRef.current = { code, epoch, retry };
          return;
        }

        if (typed.type === "thread_changed") {
          onThreadChangedRef.current?.({
            page_id: typeof typed.page_id === "string" ? typed.page_id : undefined,
            revision: typeof typed.revision === "string" ? typed.revision : undefined,
            thread_id: typeof typed.thread_id === "string" ? typed.thread_id : undefined,
          });
        }
      } catch {
        // Legacy stateless action names are not JSON.
      }
    };

    const handleClose = (closeEvent: { event?: { code?: number; reason?: string } }) => {
      if (stopped) return;

      const closeCode = closeEvent.event?.code;
      const wsProvider = provider.configuration.websocketProvider;
      const shouldConnect = wsProvider.shouldConnect;
      const accessSignal = pendingAccessSignalRef.current;
      pendingAccessSignalRef.current = null;

      // Protocol 2 definitive revocation (4403 or access_revoked / retry: never)
      if (
        closeCode === LIVE_CLOSE_CODES.ACCESS_REVOKED ||
        accessSignal?.retry === "never" ||
        accessSignal?.code === "access_revoked"
      ) {
        enterTerminalRevoked({
          code: closeCode ?? LIVE_CLOSE_CODES.ACCESS_REVOKED,
          signalCode: accessSignal?.code ?? "access_revoked",
          epoch: accessSignal?.epoch,
          error: {
            type: "access-revoked",
            code: closeCode ?? LIVE_CLOSE_CODES.ACCESS_REVOKED,
            message: "Page access revoked",
            epoch: accessSignal?.epoch,
          },
        });
        return;
      }

      // Protocol 2 epoch/availability/opaque close -> destroy old provider and re-authorize via fresh token
      if (protocol === 2) {
        // Destroy old provider & purge caches immediately; never reuse old room/token/Y.Doc
        stopped = true;
        onPresenceChangeRef.current?.([]);
        pauseProvider();
        purgeIndexedDbDatabases([activeDocId, pageId]);
        permanentlyStopProvider();
        setYjsSession(null);
        scheduleTokenRefresh(closeCode, accessSignal?.code);
        return;
      }

      // Protocol 1 legacy behavior
      const isForcedClose =
        isLegacyForcedCloseCode(closeCode) || forcedCloseSignalRef.current || shouldConnect === false;

      if (isForcedClose) {
        const isManualDisconnect =
          shouldConnect === false && !isLegacyForcedCloseCode(closeCode) && !forcedCloseSignalRef.current;
        if (!isManualDisconnect) {
          isTerminalRevokedRef.current = true;
        }

        const error: CollaborationError = {
          type: "forced-close",
          code: closeCode || 0,
          message: isManualDisconnect ? "Manually disconnected" : "Server forced connection close",
        };
        const newStage = { kind: "disconnected" as const, error };
        stageRef.current = newStage;
        setStage(newStage);

        retryCountRef.current = 0;
        forcedCloseSignalRef.current = false;

        if (!isManualDisconnect) {
          pauseProvider();
        }
      } else {
        retryCountRef.current++;

        if (retryCountRef.current >= DEFAULT_MAX_RETRIES) {
          const error: CollaborationError = {
            type: "max-retries",
            message: `Failed to connect after ${DEFAULT_MAX_RETRIES} attempts`,
          };
          const newStage = { kind: "disconnected" as const, error };
          stageRef.current = newStage;
          setStage(newStage);

          pauseProvider();
        } else {
          const newStage = { kind: "reconnecting" as const, attempt: retryCountRef.current };
          stageRef.current = newStage;
          setStage(newStage);
        }
      }
    };

    provider.on("stateless", handleStateless);
    provider.on("close", handleClose);

    const canAutoResumeOnFocusOrOnline = () => {
      if (stopped || isTerminalRevokedRef.current) return false;
      if (protocol === 2) return false;
      if (stageRef.current.kind === "disconnected" && isTerminalCollaborationError(stageRef.current.error)) {
        return false;
      }
      return true;
    };

    // Handle page visibility changes (sleep/wake, tab switching) for protocol 1 transient disconnects only
    const handleVisibilityChange = (event?: Event) => {
      if (!canAutoResumeOnFocusOrOnline()) return;

      const isVisible = document.visibilityState === "visible";
      const isFocus = event?.type === "focus";

      if (isVisible || isFocus) {
        const now = Date.now();
        if (now - lastReconnectTimeRef.current < 1000) {
          return;
        }

        const wsProvider = provider.configuration.websocketProvider;
        if (!wsProvider) return;

        const ws = wsProvider.webSocket;
        const isStale = ws?.readyState === WebSocket.CLOSED || ws?.readyState === WebSocket.CLOSING;

        if (isStale || stageRef.current.kind === "disconnected") {
          lastReconnectTimeRef.current = now;
          wsProvider.shouldConnect = true;
          retryCountRef.current = 0;

          const newStage = { kind: "connecting" as const };
          stageRef.current = newStage;
          setStage(newStage);

          wsProvider.disconnect();
          wsProvider.connect();
        }
      }
    };

    // Handle online events for protocol 1 transient disconnects only
    const handleOnline = () => {
      if (!canAutoResumeOnFocusOrOnline()) return;

      const wsProvider = provider.configuration.websocketProvider;
      if (wsProvider) {
        wsProvider.shouldConnect = true;
        wsProvider.disconnect();
        wsProvider.connect();
      }
    };

    setYjsSession({ provider, ydoc: provider.document, isLive: () => !disposed && !stopped });
    if (ownedSocket) {
      provider.attach();
      void ownedSocket.connect().catch(() => {
        if (!disposed && !stopped) handleClose({});
      });
    } else {
      document.addEventListener("visibilitychange", handleVisibilityChange);
      window.addEventListener("focus", handleVisibilityChange);
      window.addEventListener("online", handleOnline);
    }

    return () => {
      disposed = true;
      refresh.abort();
      clearTimeout(recheckTimerRef.current);
      try {
        provider.off("stateless", handleStateless);
        provider.off("close", handleClose);
      } catch (error) {
        console.error(`Error unregistering close handler:`, error);
      }

      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("focus", handleVisibilityChange);
      window.removeEventListener("online", handleOnline);

      permanentlyStopProvider();
    };
  }, [activeDocId, activeServerUrl, activeAuthToken, protocol, shouldDisableIndexedDb, pageId, basePageKey]);

  // IndexedDB persistence lifecycle (disabled in protocol 2)
  useEffect(() => {
    if (!yjsSession || shouldDisableIndexedDb) return;

    const idbPersistence = new IndexeddbPersistence(activeDocId, yjsSession.provider.document);

    const onIdbSynced = () => {
      const yFragment = idbPersistence.doc.getXmlFragment("default");
      const docLength = yFragment?.length ?? 0;
      setIsCacheReady(true);
      setHasCachedContent(docLength > 0);
    };

    idbPersistence.on("synced", onIdbSynced);

    return () => {
      idbPersistence.off("synced", onIdbSynced);
      try {
        idbPersistence.destroy();
      } catch (error) {
        console.error(`Error destroying local provider:`, error);
      }
    };
  }, [activeDocId, yjsSession, shouldDisableIndexedDb]);

  // Observe Y.Doc content changes to update hasCachedContent (catches fallback scenario)
  useEffect(() => {
    if (!yjsSession || !isCacheReady || shouldDisableIndexedDb) return;

    const fragment = yjsSession.ydoc.getXmlFragment("default");
    let lastHasContent = false;

    const updateCachedContentFlag = () => {
      const len = fragment?.length ?? 0;
      const hasContent = len > 0;

      if (hasContent !== lastHasContent) {
        lastHasContent = hasContent;
        setHasCachedContent(hasContent);
      }
    };
    updateCachedContentFlag();

    fragment.observeDeep(updateCachedContentFlag);

    return () => {
      try {
        fragment.unobserveDeep(updateCachedContentFlag);
      } catch (error) {
        console.error("Error unobserving fragment:", error);
      }
    };
  }, [yjsSession, isCacheReady, shouldDisableIndexedDb]);

  // Subscribe to Protocol 2 awareness presence changes and clear cleanly on disconnect/revocation
  useEffect(() => {
    const awareness = yjsSession?.provider.awareness;
    if (!yjsSession || protocol !== 2 || !awareness || stage.kind === "disconnected") {
      onPresenceChangeRef.current?.([]);
      return;
    }

    const syncPresence = () => {
      if (yjsSession.isLive()) onPresenceChangeRef.current?.(extractAwarenessPresenceList(awareness));
    };

    syncPresence();
    if (typeof awareness.on === "function") {
      awareness.on("change", syncPresence);
    }

    return () => {
      if (typeof awareness.off === "function") {
        awareness.off("change", syncPresence);
      }
      onPresenceChangeRef.current?.([]);
    };
  }, [yjsSession, protocol, stage.kind]);

  // Notify state changes callback
  const stateChangeCallbackRef = useRef(onStateChange);
  stateChangeCallbackRef.current = onStateChange;

  useEffect(() => {
    if (!stateChangeCallbackRef.current) return;

    const isServerSynced = stage.kind === "synced";
    const isServerDisconnected = stage.kind === "disconnected";
    const isTerminalRevoked = stage.kind === "disconnected" && isTerminalCollaborationError(stage.error);

    const state: CollaborationState = {
      stage,
      isServerSynced,
      isServerDisconnected,
      isTerminalRevoked,
      protocol,
      mode: activeMode,
      canWriteSchemaV2: activeCanWriteSchemaV2,
    };

    stateChangeCallbackRef.current(state);
  }, [stage, protocol, activeMode, activeCanWriteSchemaV2]);

  const isServerSynced = stage.kind === "synced";
  const isServerDisconnected = stage.kind === "disconnected";
  const isTerminalRevoked = stage.kind === "disconnected" && isTerminalCollaborationError(stage.error);
  const isDocReady = isServerSynced || isServerDisconnected || (isCacheReady && hasCachedContent);

  const signalForcedClose = useCallback((value: boolean) => {
    forcedCloseSignalRef.current = value;
  }, []);

  if (!yjsSession) {
    return null;
  }

  return {
    provider: yjsSession.provider,
    ydoc: yjsSession.ydoc,
    state: {
      stage,
      hasCachedContent,
      isCacheReady,
      isServerSynced,
      isServerDisconnected,
      isTerminalRevoked,
      isDocReady,
      protocol,
      mode: activeMode,
      canWriteSchemaV2: activeCanWriteSchemaV2,
    },
    actions: {
      signalForcedClose,
    },
  };
};
