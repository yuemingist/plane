/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useMemo } from "react";
import type { RefObject } from "react";
import { useSearchParams } from "next/navigation";
import type { EditorRefApi, TInlineCommentCaptureResult } from "@plane/editor";
import { PageCommentsPane } from "@/components/pages/comments/page-comments-pane";
import type { TPageCommentsExtensionData } from "@/components/pages/comments/page-comments-pane";
import {
  PAGE_NAVIGATION_PANE_TAB_KEYS,
  PAGE_NAVIGATION_PANE_TABS_QUERY_PARAM,
  PAGE_NAVIGATION_PANE_VERSION_QUERY_PARAM,
} from "@/components/pages/navigation-pane";
import type { INavigationPaneExtension, INavigationPaneExtensionComponent } from "@/components/pages/navigation-pane";
import type { TPageNavigationPaneTab } from "@/components/pages/navigation-pane/tab-panels";
import { useAppRouter } from "@/hooks/use-app-router";
import { useQueryParams } from "@/hooks/use-query-params";
import type { TPageInstance } from "@/store/pages/base-page";

export type TPageExtensionHookParams = {
  page: TPageInstance;
  editorRef: RefObject<EditorRefApi | null>;
  workspaceSlug?: string;
  canComment?: boolean;
  isRevoked?: boolean;
  pendingInlineCapture?: TInlineCommentCaptureResult | null;
  onClearPendingInlineCapture?: () => void;
  activeThreadId?: string | null;
  onSelectThreadId?: (threadId: string | null) => void;
};

export const usePagesPaneExtensions = (params: TPageExtensionHookParams) => {
  const {
    editorRef,
    workspaceSlug = "",
    canComment = false,
    isRevoked = false,
    pendingInlineCapture = null,
    onClearPendingInlineCapture,
    activeThreadId = null,
    onSelectThreadId,
  } = params;
  const router = useAppRouter();
  const { updateQueryParams } = useQueryParams();
  const searchParams = useSearchParams();

  const navigationPaneExtensions: INavigationPaneExtension[] = useMemo(() => {
    if (!workspaceSlug) return [];
    const data: TPageCommentsExtensionData = {
      workspaceSlug,
      editorRef,
      canComment,
      isRevoked,
      pendingInlineCapture,
      onClearPendingInlineCapture: onClearPendingInlineCapture ?? (() => undefined),
      activeThreadId,
      onSelectThreadId: onSelectThreadId ?? (() => undefined),
    };
    return [
      {
        id: "comments",
        triggerParam: "comments",
        width: 340,
        component: PageCommentsPane as unknown as INavigationPaneExtensionComponent,
        data: data as unknown as Record<string, unknown>,
      },
    ];
  }, [
    workspaceSlug,
    editorRef,
    canComment,
    isRevoked,
    pendingInlineCapture,
    onClearPendingInlineCapture,
    activeThreadId,
    onSelectThreadId,
  ]);

  const navigationPaneQueryParam = searchParams.get(
    PAGE_NAVIGATION_PANE_TABS_QUERY_PARAM
  ) as TPageNavigationPaneTab | null;

  const isNavigationPaneOpen =
    !!navigationPaneQueryParam &&
    (PAGE_NAVIGATION_PANE_TAB_KEYS.includes(navigationPaneQueryParam) ||
      navigationPaneExtensions.some((extension) => extension.triggerParam === navigationPaneQueryParam));

  const handleOpenNavigationPane = useCallback(() => {
    const updatedRoute = updateQueryParams({
      paramsToAdd: { [PAGE_NAVIGATION_PANE_TABS_QUERY_PARAM]: "outline" },
    });
    router.push(updatedRoute);
  }, [router, updateQueryParams]);

  const handleOpenCommentsPane = useCallback(() => {
    const updatedRoute = updateQueryParams({
      paramsToAdd: { [PAGE_NAVIGATION_PANE_TABS_QUERY_PARAM]: "comments" },
      paramsToRemove: [PAGE_NAVIGATION_PANE_VERSION_QUERY_PARAM],
    });
    router.push(updatedRoute);
  }, [router, updateQueryParams]);

  const editorExtensionHandlers: Map<string, unknown> = useMemo(() => {
    const map: Map<string, unknown> = new Map();
    return map;
  }, []);

  const handleCloseNavigationPane = useCallback(() => {
    const updatedRoute = updateQueryParams({
      paramsToRemove: [PAGE_NAVIGATION_PANE_TABS_QUERY_PARAM, PAGE_NAVIGATION_PANE_VERSION_QUERY_PARAM],
    });
    router.push(updatedRoute);
  }, [router, updateQueryParams]);

  return {
    editorExtensionHandlers,
    navigationPaneExtensions,
    handleOpenNavigationPane,
    handleOpenCommentsPane,
    isNavigationPaneOpen,
    handleCloseNavigationPane,
  };
};
