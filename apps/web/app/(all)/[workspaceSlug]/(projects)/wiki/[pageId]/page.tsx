/**
 * Copyright (c) 2023-present Plane Software, Inc. and contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 * See the LICENSE file for details.
 */

import { useCallback, useEffect, useMemo } from "react";
import { observer } from "mobx-react";
import Link from "next/link";
import useSWR from "swr";
import { DocumentationOutline, PagesOutline } from "@makeplane/propel/icons";
import { Button } from "@makeplane/propel/elements/button";
import { Breadcrumbs } from "@plane/blocks/breadcrumb";
import { Header } from "@plane/blocks/layout";
import { useTranslation } from "@plane/i18n";
import type { TSearchEntityRequestPayload, TWebhookConnectionQueryParams } from "@plane/types";
import { EFileAssetType } from "@plane/types";
import { getPageName } from "@plane/utils";
import { BreadcrumbLink } from "@/components/common/breadcrumb-link";
import { LogoSpinner } from "@/components/common/logo-spinner";
import { AppHeader } from "@/components/core/app-header";
import { PageHead } from "@/components/core/page-title";
import { IssuePeekOverview } from "@/components/issues/peek-overview";
import type { TPageRootConfig, TPageRootHandlers } from "@/components/pages/editor/page-root";
import { PageRoot } from "@/components/pages/editor/page-root";
import { PageHeaderActions } from "@/components/pages/header/actions";
import { PageSyncingBadge } from "@/components/pages/header/syncing-badge";
import { useEditorConfig } from "@/hooks/editor";
import { EPageStoreType, usePage, usePageStore } from "@/hooks/store";
import { useEditorAsset } from "@/hooks/store/use-editor-asset";
import { useWorkspace } from "@/hooks/store/use-workspace";
import { useAppRouter } from "@/hooks/use-app-router";
import { ProjectPageService, ProjectPageVersionService } from "@/services/page";
import { WorkspaceService } from "@/services/workspace.service";
import { workspaceWikiService } from "@/services/wiki/workspace-wiki.service";
import type { Route } from "./+types/page";

const workspaceService = new WorkspaceService();
const projectPageService = new ProjectPageService();
const projectPageVersionService = new ProjectPageVersionService();
const storeType = EPageStoreType.PROJECT;

function WorkspaceWikiDetailPage({ params: { workspaceSlug, pageId } }: Pick<Route.ComponentProps, "params">) {
  const { t } = useTranslation();
  const router = useAppRouter();
  const { createPage, fetchPageDetails } = usePageStore(storeType);
  const page = usePage({
    pageId,
    storeType,
  });
  const { getWorkspaceBySlug } = useWorkspace();
  const { uploadEditorAsset, duplicateEditorAsset } = useEditorAsset();
  const { getEditorFileHandlers } = useEditorConfig();

  const workspaceId = workspaceSlug ? (getWorkspaceBySlug(workspaceSlug)?.id ?? "") : "";

  const {
    data: wikiDetail,
    error: wikiDetailError,
    isLoading: isWikiDetailLoading,
  } = useSWR(
    workspaceSlug && pageId ? ["WORKSPACE_WIKI_PAGE_DETAIL", workspaceSlug, pageId] : null,
    () => workspaceWikiService.fetchPageDetail(workspaceSlug, pageId),
    {
      revalidateIfStale: true,
      revalidateOnFocus: true,
      revalidateOnReconnect: true,
    }
  );

  const projectId = wikiDetail?.project_id || page?.project_ids?.[0] || "";

  const { error: pageDetailsError } = useSWR(
    workspaceSlug && projectId && pageId ? ["PAGE_DETAILS_WIKI", workspaceSlug, projectId, pageId] : null,
    () => fetchPageDetails(workspaceSlug, projectId, pageId),
    {
      revalidateIfStale: true,
      revalidateOnFocus: true,
      revalidateOnReconnect: true,
    }
  );

  // Sync authoritative Workspace Wiki detail metadata (capabilities, sharing_mode, wiki_label_ids, etc.) into store
  useEffect(() => {
    if (!wikiDetail || !page) return;
    page.mutateProperties({
      access: wikiDetail.access,
      archived_at: wikiDetail.archived_at,
      collection_id: wikiDetail.collection_id ?? null,
      parent_id: wikiDetail.parent_id ?? null,
      sharing_mode: wikiDetail.sharing_mode,
      content_revision: wikiDetail.content_revision,
      capabilities: wikiDetail.capabilities,
      wiki_label_ids: wikiDetail.wiki_label_ids ?? wikiDetail.label_ids ?? [],
      is_locked: wikiDetail.is_locked,
    });
  }, [wikiDetail, page]);

  const id = page?.id;
  const name = page?.name ?? wikiDetail?.name;
  const canCurrentUserAccessPage = page?.canCurrentUserAccessPage ?? wikiDetail?.capabilities?.can_read ?? false;
  const updateDescription = page?.updateDescription;

  const fetchEntityCallback = useCallback(
    async (payload: TSearchEntityRequestPayload) =>
      await workspaceService.searchEntity(workspaceSlug, {
        ...payload,
        project_id: projectId || undefined,
      }),
    [projectId, workspaceSlug]
  );

  const pageRootHandlers: TPageRootHandlers = useMemo(
    () => ({
      create: createPage,
      fetchAllVersions: async (targetPageId) => {
        const res = await workspaceWikiService.listPageVersions(workspaceSlug, targetPageId);
        return res.results;
      },
      fetchDescriptionBinary: async () => {
        if (!id || !projectId) return new ArrayBuffer(0);
        return await projectPageService.fetchDescriptionBinary(workspaceSlug, projectId, id);
      },
      fetchEntity: fetchEntityCallback,
      fetchVersionDetails: async (targetPageId, versionId) =>
        await workspaceWikiService.fetchPageVersionDetail(workspaceSlug, targetPageId, versionId),
      restoreVersion: async (targetPageId, versionId) =>
        await projectPageVersionService.restoreVersion(workspaceSlug, projectId, targetPageId, versionId),
      getRedirectionLink: (targetPageId) => {
        if (targetPageId) {
          return `/${workspaceSlug}/wiki/${targetPageId}`;
        }
        return `/${workspaceSlug}/wiki`;
      },
      updateDescription: updateDescription ?? (async () => {}),
    }),
    [createPage, fetchEntityCallback, id, projectId, updateDescription, workspaceSlug]
  );

  const pageRootConfig: TPageRootConfig = useMemo(
    () => ({
      fileHandler: getEditorFileHandlers({
        projectId,
        uploadFile: async (blockId, file) => {
          const { asset_id } = await uploadEditorAsset({
            blockId,
            data: {
              entity_identifier: id ?? "",
              entity_type: EFileAssetType.PAGE_DESCRIPTION,
            },
            file,
            projectId,
            workspaceSlug,
          });
          return asset_id;
        },
        duplicateFile: async (assetId: string) => {
          const { asset_id } = await duplicateEditorAsset({
            assetId,
            entityId: id,
            entityType: EFileAssetType.PAGE_DESCRIPTION,
            projectId,
            workspaceSlug,
          });
          return asset_id;
        },
        workspaceId,
        workspaceSlug,
      }),
    }),
    [duplicateEditorAsset, getEditorFileHandlers, id, projectId, uploadEditorAsset, workspaceId, workspaceSlug]
  );

  const webhookConnectionParams: TWebhookConnectionQueryParams = useMemo(
    () => ({
      documentType: "project_page",
      projectId,
      workspaceSlug,
    }),
    [projectId, workspaceSlug]
  );

  useEffect(() => {
    if (page?.deleted_at && page?.id) {
      router.push(pageRootHandlers.getRedirectionLink());
    }
  }, [page?.deleted_at, page?.id, router, pageRootHandlers]);

  const isLoading = (isWikiDetailLoading || !page || !id) && !wikiDetailError && !pageDetailsError;

  if (isLoading) {
    return (
      <div className="grid size-full place-items-center">
        <LogoSpinner />
      </div>
    );
  }

  if (wikiDetailError || pageDetailsError || !page || !canCurrentUserAccessPage) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center px-6 text-center">
        <h3 className="text-body-md-semibold text-primary">{t("wiki_acl.access_revoked_title")}</h3>
        <p className="mt-2 max-w-md text-body-xs-regular text-secondary">{t("wiki_acl.access_revoked_description")}</p>
        <Button
          variant="secondary"
          size="sm"
          stretch="auto"
          render={<Link href={`/${workspaceSlug}/wiki/`} className="mt-5" />}
        >
          {t("wiki_acl.back_to_wiki")}
        </Button>
      </div>
    );
  }

  return (
    <>
      <PageHead title={name} />
      <AppHeader
        header={
          <Header>
            <Header.LeftItem>
              <Breadcrumbs>
                <Breadcrumbs.Item
                  component={
                    <BreadcrumbLink
                      label={t("sidebar.wiki")}
                      href={`/${workspaceSlug}/wiki/`}
                      icon={<DocumentationOutline className="size-4 text-tertiary" />}
                    />
                  }
                />
                <Breadcrumbs.Item
                  component={
                    <BreadcrumbLink
                      label={getPageName(page.name)}
                      icon={<PagesOutline className="size-4 text-tertiary" />}
                    />
                  }
                  isLast
                />
              </Breadcrumbs>
            </Header.LeftItem>
            <Header.RightItem>
              <PageSyncingBadge syncStatus={page.isSyncingWithServer} />
              <PageHeaderActions page={page} storeType={storeType} />
            </Header.RightItem>
          </Header>
        }
      />
      <div className="flex min-h-0 flex-1 flex-col justify-between">
        <div className="relative flex h-full w-full flex-shrink-0 flex-col overflow-hidden">
          <PageRoot
            config={pageRootConfig}
            handlers={pageRootHandlers}
            storeType={storeType}
            page={page}
            webhookConnectionParams={webhookConnectionParams}
            workspaceSlug={workspaceSlug}
            projectId={projectId}
          />
          <IssuePeekOverview />
        </div>
      </div>
    </>
  );
}

export default observer(WorkspaceWikiDetailPage);
